import { prisma } from "@/lib/db";
import { commissionFor, type CommissionContext } from "@/lib/money/commission";
import { loadRules } from "@/lib/money/commission-rules";
import { add, round, subtract, toMoney, zero, type Money } from "@/lib/money/decimal";
import { ACCOUNTS, buildTransaction, toStoredEntries, type EntryDraft } from "@/lib/money/ledger";
import { contextFor } from "@/lib/money/post-payment";
import { escalationRecipients, raiseNotification } from "@/lib/notify";
import { invoiceTotal } from "@/lib/packages/invoice";
import { isMissingSchema } from "@/lib/student/payments";

/** Money captured against an invoice that no longer takes it: the audit action and the staff notice. */
const ORPHANED = "invoice.payment_orphaned";

/** Refunds that still reserve money: `REFUND_HOLDS` in admin/_lib/payments, which is server-only. */
const REFUND_HOLDS = ["requested", "approved", "processing", "settled"];

/**
 * Which invoice a payment is matched to when more than one points at it: the
 * one it already paid, then the one it is paying, then a draft, then a void
 * one it was captured on. An orphan used to pay another invoice points at both,
 * and it is applied there, not orphaned.
 */
const PRIORITY = ["paid", "issued", "draft", "void"];

const INVOICE = { id: true, number: true, status: true, paymentId: true, amount: true, tax: true, currency: true } as const;

export type SettleOptions = {
  /** Staff settling money they recorded by hand (`markPaidAction`): the audit row's actor. */
  actorId?: string | null;
  /**
   * The invoice the gateway order was opened for (its `notes.invoice_id`), so a
   * capture is still matched once the invoice no longer points at it: marked
   * paid offline meanwhile, or moved to a newer order.
   */
  invoiceId?: string | null;
};

/**
 * Mark an issued invoice paid once the payment it points at is paid: the
 * Razorpay order opened for it (`startInvoicePayment`) captured, or that order
 * marked paid by staff.
 *
 * The link is `Invoice.paymentId`, set when the order was opened. Called from
 * `syncPayment` (so the webhook, both result pages, the admin sync, a replay
 * and the void all reach it), `markPaidAction`, and the dashboard's Pay now,
 * often together and retried for hours by Razorpay, so it is idempotent the
 * way `createPackage` is: an advisory lock on the invoice, then a conditional
 * `issued → paid` write. Only the call that flips the row writes the audit
 * entry, named for where the money came from: `invoice.paid_online` (a card
 * capture, the family as actor) or `invoice.paid_offline` (recorded by staff).
 * The cash is already in the ledger: `syncPayment` and `markPaidAction` post
 * it, and an invoice is paperwork, not a second movement of money. Its tax is
 * the exception: the same write moves it out of the payment's commission and
 * tutor's share into `tax` (`taxOut`), as Mark paid (offline) does.
 *
 * A capture the invoice can no longer take (voided while the checkout was
 * still open, since a Razorpay order cannot be cancelled, or settled another
 * way) is "orphaned": one audit row per payment however often this is
 * retried, an urgent notice to the leads, and no tutor payout from it until
 * staff resolve it (`payoutAmounts`). That includes an order Mark paid
 * (offline) took off its invoice, captured or marked paid by hand later: the
 * family has paid that invoice twice. Found from that action's audit row, on
 * every path, not only a sync that reads the order's notes.
 *
 * Most paid orders never belonged to an invoice (every checkout's webhook
 * comes here). They cost the payment's read and one invoice read: no
 * transaction, no audit read. So does a retry once the invoice is paid.
 *
 * Throws on a database failure so the webhook answers 500 and is retried.
 */
export async function settleInvoicePayment(
  orderId: string,
  options: SettleOptions = {},
): Promise<"settled" | "already" | "orphaned" | "none"> {
  try {
    const payment = await prisma.payment.findUnique({
      where: { orderId },
      select: {
        id: true,
        status: true,
        paidAt: true,
        payerUserId: true,
        studentId: true,
        gatewayPaymentId: true,
        paymentMethod: true,
        tutorId: true,
        createdAt: true,
        note: true,
      },
    });
    if (!payment || payment.status !== "paid") return "none";

    const invoice =
      (await pointingAt(payment.id)) ??
      (options.invoiceId ? await prisma.invoice.findUnique({ where: { id: options.invoiceId }, select: INVOICE }) : null) ??
      // Only a Pay now order can have been taken off its invoice, and Pay now
      // is the one writer of this note.
      (payment.note?.startsWith("Invoice ") ? await replacedOn(orderId, payment.createdAt) : null);
    if (!invoice) return "none";
    // Paid by this payment already, and paid is final: nothing to lock.
    if (invoice.status === "paid" && invoice.paymentId === payment.id) return "already";

    // A captured card payment carries Razorpay's payment id; money staff marked
    // paid by hand has none, and the family did not pay it online.
    const online = payment.gatewayPaymentId !== null;
    const actorId = online ? (payment.payerUserId ?? payment.studentId) : (options.actorId ?? null);
    const source = online ? "online capture" : "staff-recorded";
    // Priced out here (the rules are a read of their own), posted below only by
    // the write that turns the invoice paid. A draft too, in case it is issued
    // before the lock.
    const taxEntries =
      ["draft", "issued"].includes(invoice.status) && !round(toMoney(invoice.tax)).isZero()
        ? await taxOut(invoice.id, invoice, payment)
        : [];

    const outcome = await prisma.$transaction(async (tx): Promise<"settled" | "already" | "orphaned"> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${invoice.id}`}))`;
      const applied = await tx.invoice.updateMany({
        // `paymentId` in the WHERE as well: an invoice re-pointed at a newer
        // order is settled by that order, not by a stale one.
        where: { id: invoice.id, paymentId: payment.id, status: "issued" },
        data: {
          status: "paid",
          paidAt: payment.paidAt ?? new Date(),
          ...(payment.payerUserId ? { payerUserId: payment.payerUserId } : {}),
        },
      });
      if (applied.count === 0) {
        const held = await tx.invoice.findUnique({ where: { id: invoice.id }, select: { status: true, paymentId: true } });
        if (held?.status === "paid" && held.paymentId === payment.id) return "already";
        // One row per payment: it is what holds this payment out of payouts.
        const flagged = await tx.auditLog.findFirst({
          where: {
            action: ORPHANED,
            entityType: "Invoice",
            entityId: invoice.id,
            metadata: { path: ["paymentId"], equals: payment.id },
          },
          select: { id: true },
        });
        if (!flagged) {
          await tx.auditLog.create({
            data: {
              actorId,
              action: ORPHANED,
              entityType: "Invoice",
              entityId: invoice.id,
              metadata: {
                invoiceStatus: held?.status ?? null,
                invoicePaymentId: held?.paymentId ?? null,
                paymentId: payment.id,
                orderId,
                source,
              },
            },
          });
        }
        return "orphaned";
      }
      // Once per invoice: only the write that turned it paid gets here.
      if (taxEntries.length > 0) await tx.ledgerEntry.createMany({ data: toStoredEntries(taxEntries) });
      await tx.auditLog.create({
        data: {
          actorId,
          action: online ? "invoice.paid_online" : "invoice.paid_offline",
          entityType: "Invoice",
          entityId: invoice.id,
          beforeJson: { status: "issued" },
          afterJson: { status: "paid", paymentId: payment.id, orderId },
          metadata: { source, method: payment.paymentMethod },
        },
      });
      return "settled";
    });

    if (outcome === "orphaned") {
      // After the commit, and never thrown: the money is taken either way.
      // Raised on every retry; raiseNotification skips anyone already told.
      const raised = await raiseNotification(
        {
          kind: ORPHANED,
          title: `Money taken on invoice ${invoice.number} after it closed`,
          body: `Order ${orderId} was paid after the invoice was voided or settled another way (another payment, or its package sale). It is kept out of tutor payouts until you refund it, or use it to mark another of the family's invoices paid (Mark paid (offline) on that invoice).`,
          href: `/admin/invoices/${invoice.id}`,
          priority: "urgent",
          subjectType: "Invoice",
          subjectId: invoice.id,
        },
        await escalationRecipients(null),
      );
      if (raised.error) console.error(`[invoices] nobody was told about order ${orderId} on ${invoice.number}: ${raised.error}`);
    }
    return outcome;
  } catch (error) {
    if (isMissingSchema(error)) return "none";
    throw error;
  }
}

/**
 * The invoice pointing at this payment, by `PRIORITY` when more than one does.
 * One read for the usual none or one; all of them only when the first found is
 * not already paid by it.
 *
 * ponytail: `Invoice.paymentId` has no index, so each read scans invoices;
 * index it if invoices ever run to hundreds of thousands.
 */
async function pointingAt(paymentId: string) {
  const first = await prisma.invoice.findFirst({ where: { paymentId }, select: INVOICE });
  if (!first || PRIORITY.indexOf(first.status) <= 0) return first;
  const all = await prisma.invoice.findMany({ where: { paymentId }, select: INVOICE });
  const rank = (status: string) => PRIORITY.indexOf(status);
  return all.sort((a, b) => rank(a.status) - rank(b.status) || a.id.localeCompare(b.id))[0] ?? first;
}

/**
 * The invoice Mark paid (offline) took this order off (its audit row names it
 * `replacedOrderId`), so a capture or a hand mark on the order later is matched
 * to the invoice it was opened for. Only rows written since the order was:
 * Mark paid (offline) came after it, and `createdAt` is indexed.
 *
 * ponytail: still a JSON read over the audit rows since then (no index on
 * `action`), asked only for a Pay now order no invoice points at; store the
 * replaced payment id on a column if it ever shows up as slow.
 */
async function replacedOn(orderId: string, since: Date) {
  const replaced = await prisma.auditLog.findFirst({
    where: {
      action: "invoice.paid_offline",
      entityType: "Invoice",
      createdAt: { gte: since },
      metadata: { path: ["replacedOrderId"], equals: orderId },
    },
    select: { entityId: true },
  });
  return replaced?.entityId ? prisma.invoice.findUnique({ where: { id: replaced.entityId }, select: INVOICE }) : null;
}

/**
 * The ledger group that takes an invoice's tax out of the payment that paid it.
 *
 * That payment was booked as commission and the tutor's share on its whole
 * amount, tax included. The tax moves to `tax`, held for the authority:
 * commission gives up what the rule took on the tax (commission on the total
 * less commission on the net, so a flat fee is not taken back twice) and the
 * tutor's share the rest. The payout counts the payment without the tax too
 * (`payoutAmounts`), so the statement and the tutor's payable agree.
 *
 * Posted by whichever write turns the invoice paid, Mark paid (offline) or
 * `settleInvoicePayment`, inside that write's transaction and only once it
 * has: at most once per invoice. A refund reads it back by its
 * `refType`/`refId` (`refundSources` in payment-actions.ts).
 *
 * The rule is resolved exactly as the payment's own group was split, on that
 * group's date, so commission and the tutor's share are left holding the split
 * of the amount without the tax, to the paisa. Which pricing that was is read
 * off the booking: with the tutor's city (`postPaymentToLedger`, and the
 * payments desk since it was given one) or without (the desk's older
 * bookings), whichever gives the booked gross the commission it credited. The
 * city when both or neither do, or when nothing is booked yet: the payout run
 * prices with it.
 *
 * ponytail: the tutor's city is read now, not kept from the booking, so a
 * tutor whose first city changed in between is priced by the new one unless
 * no city reproduces the booking; keep the city on the payment's group if that
 * ever happens to a taxed payment.
 */
export async function taxOut(
  invoiceId: string,
  invoice: { number: string; amount: Money; tax: Money; currency: string },
  payment: { id: string; tutorId: string | null; paidAt: Date | null; createdAt: Date },
): Promise<EntryDraft[]> {
  const [rules, group] = await Promise.all([
    loadRules({ enabledOnly: true }),
    prisma.ledgerEntry.findMany({
      where: { refType: "Payment", refId: payment.id },
      select: { account: true, debit: true, credit: true, entryDate: true },
    }),
  ]);
  const on = group.at(0)?.entryDate ?? payment.paidAt ?? payment.createdAt;
  const plain: CommissionContext = { tutorId: payment.tutorId, appliesTo: "tuition", on };
  // A city matters only to a city rule, so with none the tutor's is not read.
  const city = rules.some((rule) => rule.scope === "city") ? await contextFor(payment.tutorId, on) : plain;
  const sum = (account: string, side: "debit" | "credit") =>
    add(...group.filter((row) => row.account === account).map((row) => toMoney(row[side])));
  const credited = subtract(sum(ACCOUNTS.commission, "credit"), sum(ACCOUNTS.commission, "debit"));
  const reproduces = (context: CommissionContext) =>
    group.length > 0 && commissionFor(sum(ACCOUNTS.cash, "debit"), rules, context).commission.equals(credited);
  const context = reproduces(plain) && !reproduces(city) ? plain : city;
  const tax = round(toMoney(invoice.tax));
  const fromCommission = subtract(
    commissionFor(invoiceTotal(invoice.amount, invoice.tax), rules, context).commission,
    commissionFor(toMoney(invoice.amount), rules, context).commission,
  );
  const fromTutor = subtract(tax, fromCommission);
  return buildTransaction({
    txnId: `invoice-tax:${invoiceId}`,
    refType: "Invoice",
    refId: invoiceId,
    currency: invoice.currency,
    entryDate: payment.paidAt ?? new Date(),
    note: `Tax on invoice ${invoice.number}, held for the authority`,
    lines: [
      ...(fromCommission.isZero() ? [] : [{ account: ACCOUNTS.commission, debit: fromCommission }]),
      ...(fromTutor.isZero() ? [] : [{ account: ACCOUNTS.tutorPayable, debit: fromTutor }]),
      { account: ACCOUNTS.tax, credit: tax },
    ],
  });
}

/**
 * What each of these payments may count for in a tutor payout, for those where
 * that is not its amount. Never below zero.
 *
 * - A payment that settled a taxed invoice counts without the tax. The tax is
 *   the authority's: the write that marked the invoice paid moved it out of the
 *   commission and the tutor's share into `tax` (`taxOut`), so it comes off the
 *   payout too.
 * - Money refunded, or on its way back (a refund requested, approved or
 *   processing), comes off, less any of it that was tax. A settled refund's tax
 *   is what its ledger group booked back to `tax` (`refundSources` in
 *   payment-actions.ts); one in flight, or settled before refunds booked tax,
 *   is taken as the same share of tax as the payment's. Refunding does not
 *   change `Payment.status`, so without this a refunded payment paid its tutor
 *   in full. A declined or failed refund does not count.
 * - Money captured after its invoice closed (orphaned) is held, zero, until
 *   staff resolve it either way the notice offers: it settles another of the
 *   family's invoices (Mark paid (offline)) and counts like any payment, or
 *   every refund on it has settled and what is left counts. A refund still
 *   requested, approved or processing keeps all of it held.
 *
 * Three reads however many payments there are, four once any refund on them
 * has settled, all index-served: this runs on every payout run and every tutor
 * earnings render.
 * Orphan flags are read from the earliest of these payments on (created or
 * paid, whichever is earlier): a payment is flagged only once it exists and is
 * paid, and `createdAt` is indexed.
 *
 * ponytail: the run prices commission on what is left, while the refund took
 * commission and the tutor's share back pro rata on what was booked; under a
 * flat-fee rule the two differ by the fee's share of the refund (on 1,000.00
 * at 10% + 50.00, refunding 500.00 leaves the run paying 400.00 against 425.00
 * left payable). Count the payment's `tutor_payable` instead if that matters.
 *
 * ponytail: still a JSON read over the Invoice audit rows written since then
 * (no index on `action`), on each payout run and each tutor earnings render;
 * store the hold on the payment if that ever shows up as slow.
 */
export async function payoutAmounts(
  payments: readonly { id: string; amount: unknown; createdAt: Date; paidAt: Date | null }[],
): Promise<Map<string, Money>> {
  const amounts = new Map<string, Money>();
  if (payments.length === 0) return amounts;

  const ids = payments.map((payment) => payment.id);
  const since = payments.reduce(
    (earliest, payment) => Math.min(earliest, payment.createdAt.getTime(), (payment.paidAt ?? payment.createdAt).getTime()),
    Infinity,
  );
  const [invoices, flags, refunds] = await Promise.all([
    // Every paid invoice, taxed or not: an orphan applied to one counts.
    prisma.invoice.findMany({
      where: { paymentId: { in: ids }, status: "paid" },
      select: { paymentId: true, tax: true },
    }),
    prisma.auditLog.findMany({
      where: { action: ORPHANED, entityType: "Invoice", createdAt: { gte: new Date(since) } },
      select: { metadata: true },
    }),
    prisma.refund.findMany({
      where: { paymentId: { in: ids }, status: { in: REFUND_HOLDS } },
      select: { id: true, paymentId: true, amount: true, status: true },
    }),
  ]);
  const settledIds = refunds.filter((refund) => refund.status === "settled").map((refund) => refund.id);
  const taxBack = settledIds.length
    ? await prisma.ledgerEntry.findMany({
        where: { refType: "Refund", refId: { in: settledIds }, account: ACCOUNTS.tax, debit: { gt: 0 } },
        select: { refId: true, debit: true },
      })
    : [];

  const taxOf = new Map<string, Money>();
  for (const invoice of invoices) {
    if (invoice.paymentId && toMoney(invoice.tax).greaterThan(0)) taxOf.set(invoice.paymentId, toMoney(invoice.tax));
  }
  const applied = new Set(invoices.map((invoice) => invoice.paymentId));
  const held = new Set(
    flags
      .map((flag) => (flag.metadata as { paymentId?: unknown } | null)?.paymentId)
      .filter((id): id is string => typeof id === "string" && !applied.has(id)),
  );
  const bookedTax = new Map<string, Money>();
  for (const row of taxBack) bookedTax.set(row.refId, add(bookedTax.get(row.refId) ?? zero(), toMoney(row.debit)));

  for (const payment of payments) {
    const own = refunds.filter((refund) => refund.paymentId === payment.id);
    // Orphaned with nobody acting yet, or some of it still on its way back.
    if (held.has(payment.id) && !(own.length > 0 && own.every((refund) => refund.status === "settled"))) {
      amounts.set(payment.id, zero());
      continue;
    }
    const amount = round(toMoney(payment.amount));
    const tax = taxOf.get(payment.id) ?? zero();
    // Refunds whose tax is known from their group, and the rest, taxed pro rata.
    let known = zero();
    let rest = zero();
    for (const refund of own) {
      const back = bookedTax.get(refund.id);
      if (back) known = add(known, subtract(toMoney(refund.amount), back));
      else rest = add(rest, toMoney(refund.amount));
    }
    const restTax = amount.isZero() ? zero() : round(tax.times(rest).dividedBy(amount));
    const left = round(amount.minus(tax).minus(known).minus(rest).plus(restTax));
    const counted = left.isNegative() ? zero() : left;
    if (!counted.equals(amount)) amounts.set(payment.id, counted);
  }
  return amounts;
}

/**
 * Paid payments as a tutor payout counts them (`payoutAmounts`): a held one
 * or one refunded in full left out, a taxed or partly refunded one at what is
 * left of it once the tax and the refunds are off. The payout run and the
 * tutor's own earnings both read through this, so they cannot disagree.
 */
export async function countForPayout<T extends { id: string; amount: unknown; createdAt: Date; paidAt: Date | null }>(
  payments: readonly T[],
): Promise<T[]> {
  const counted = await payoutAmounts(payments);
  return payments.flatMap((payment) => {
    const amount = counted.get(payment.id);
    if (amount === undefined) return [payment];
    return amount.isZero() ? [] : [{ ...payment, amount }];
  });
}
