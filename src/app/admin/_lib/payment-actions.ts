"use server";

import { revalidatePath } from "next/cache";

import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { prisma } from "@/lib/db";
import { commissionFor } from "@/lib/money/commission";
import { add, formatMoney, round, subtract, toMoney, toStored, zero, type Money } from "@/lib/money/decimal";
import { contextFor } from "@/lib/money/post-payment";
import {
  ACCOUNTS,
  buildTransaction,
  recordPayment,
  toStoredEntries,
  type Account,
  type EntryDraft,
} from "@/lib/money/ledger";
import { dispatchEvent } from "@/lib/notifications/event";
import { ORDER_ID_RE, razorpay, syncPayment } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { settleInvoicePayment } from "@/lib/student/invoice-payment";

import {
  AccessDeniedError,
  isMissingTableError,
  requireCapability,
  requireConfirmed,
  type StaffContext,
} from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import {
  commissionRules,
  isManualMethod,
  manualOrderId,
  REFUND_HOLDS,
  refundShares,
  refundSplit,
  remainingRefundable,
  toMinorUnits,
} from "./payments";
import { isPlaceholderStaffId } from "./work";

/**
 * Money writes: recording a payment the gateway never saw, and the refund
 * flow from request to settlement.
 *
 * Three rules hold everything here together.
 *
 *   1. **A payment row and its ledger entries are written in ONE transaction.**
 *      Split across two writes, a crash in between leaves money that exists in
 *      the payments table and not in the ledger — and the ledger is what every
 *      payout, reconciliation and tax figure is built from. So the entries go
 *      in `run()`, inside `mutateAs`, which is itself one Prisma transaction
 *      together with the audit row.
 *   2. **Nobody approves their own refund.** That is the only control standing
 *      between one compromised or careless account and money leaving the
 *      business, and it is enforced here — server-side — not by hiding a
 *      button.
 *   3. **Nothing is invented when the gateway is unreachable.** An unconfigured
 *      or failing Razorpay leaves the refund `approved` with the reason
 *      recorded. Writing a fake gateway id and stamping `settledAt` would make
 *      the ledger claim money left the account when it never did, and that lie
 *      is only discovered at reconciliation.
 *
 * Every action returns `{ok}` or `{error}` and never throws: a thrown server
 * action arrives in the browser as an opaque digest, so the operator who just
 * approved a refund would not know whether it ran.
 */

export type MoneyActionResult = { ok: true; message: string } | { ok: false; error: string };

const PAYMENTS_PATH = "/admin/payments";
const REFUNDS_PATH = "/admin/refunds";

class MoneyInputError extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof MoneyInputError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The Phase 5 money tables are not on this environment yet — the migration has not been run here.";
  }
  const code = typeof caught === "object" && caught !== null ? (caught as { code?: string }).code : undefined;
  if (code === "P2002") {
    return "That reference has already been recorded. Open the payment it created rather than recording it twice.";
  }
  if (code === "P2003") {
    return "That tutor or student no longer exists. Reload the page and try again.";
  }
  console.error("[payment-actions] unhandled failure", caught);
  return "That did not go through, and nothing was changed. The failure is in the server log — tell whoever is on call.";
}

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Caught here so a capability denial
 * becomes a sentence in the dialog rather than an unexplained crash; anything
 * else carrying a digest is a `redirect()` and has to keep travelling.
 */
async function run(work: () => Promise<string>): Promise<MoneyActionResult> {
  try {
    return { ok: true, message: await work() };
  } catch (caught) {
    const digest =
      typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
        ? ((caught as { digest: string }).digest)
        : null;
    if (digest) {
      if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
      return { ok: false, error: "You do not have access to do that." };
    }
    return { ok: false, error: describe(caught) };
  }
}

function text(value: unknown, label: string, max = 500): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new MoneyInputError(`${label} is needed.`);
  if (trimmed.length > max) throw new MoneyInputError(`${label} is too long.`);
  return trimmed;
}

function optionalText(value: unknown, max = 500): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * An amount typed by a human, as a Decimal.
 *
 * Validated as text before it becomes a Decimal, because `toMoney` accepts
 * anything Decimal.js parses — including `1e9` and `-5` — and a form that
 * silently accepts exponent notation for a rupee figure is a form that books
 * a billion rupees off a typo.
 */
function amountFrom(value: unknown, label = "The amount"): Money {
  const raw = typeof value === "string" ? value.trim().replace(/,/g, "") : String(value ?? "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw)) {
    throw new MoneyInputError(`${label} must be a plain figure in rupees, e.g. 12500 or 12500.50.`);
  }
  const amount = round(toMoney(raw));
  if (amount.isZero() || amount.isNegative()) throw new MoneyInputError(`${label} must be more than zero.`);
  return amount;
}

function currencyFrom(value: unknown): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(code)) throw new MoneyInputError("Choose a three-letter currency code, e.g. INR.");
  return code;
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Write a transaction's entries, unless this thing already has some.
 *
 * The guard is the point: ledger entries are the record of money moving, so
 * writing a second group for the same payment would claim the money arrived
 * twice. Cheap to check, and the alternative is a cash figure nobody can
 * explain.
 */
async function writeLedgerOnce(
  tx: Tx,
  refType: string,
  refId: string,
  entries: readonly EntryDraft[],
): Promise<boolean> {
  const existing = await tx.ledgerEntry.count({ where: { refType, refId } });
  if (existing > 0) return false;
  await tx.ledgerEntry.createMany({ data: toStoredEntries(entries) });
  return true;
}

/* -------------------------------------------------------------------------- */
/* Recording a payment the gateway never saw                                  */
/* -------------------------------------------------------------------------- */

export type RecordPaymentInput = {
  amount: string;
  currency: string;
  method: string;
  /** The bank/UPI/cheque reference. Also what makes the row unique. */
  reference: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  tutorId?: string | null;
  /** What was bought. */
  note?: string | null;
  reason: string;
};

/**
 * Somebody paid by bank transfer.
 *
 * The payment exists in the bank and nowhere else until this runs, which is
 * how off-platform money goes missing from every revenue figure. Recorded with
 * the reference it can be traced by, and with its ledger entries, so it reaches
 * reconciliation like any gateway payment.
 */
export async function recordManualPaymentAction(input: RecordPaymentInput): Promise<MoneyActionResult> {
  return run(async () => {
    const reason = typeof input?.reason === "string" ? input.reason : "";
    const ctx = await requireConfirmed("payments.record", reason);

    const amount = amountFrom(input?.amount);
    const currency = currencyFrom(input?.currency);
    const method = text(input?.method, "A payment method", 40);
    if (!isManualMethod(method)) throw new MoneyInputError("That is not one of the off-platform methods.");

    const reference = text(input?.reference, "A bank or transaction reference", 120);
    const customerName = text(input?.customerName, "The payer's name", 160);
    const customerEmail = text(input?.customerEmail, "The payer's email", 160).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail)) {
      throw new MoneyInputError("That email address does not look right.");
    }
    const customerPhone = text(input?.customerPhone, "The payer's phone", 40);
    const note = optionalText(input?.note);
    const tutorId = optionalText(input?.tutorId, 40);

    const orderId = manualOrderId(reference);
    const paidAt = new Date();

    /**
     * Linked by email where an account exists, left null where it does not.
     *
     * No account is created here. `ensureStudentAccount` would invent a login
     * and email credentials to somebody who only sent a bank transfer, which
     * is not something recording a payment should do. A null link is honest
     * and the desk says so; a wrong link is worse than no link.
     */
    const student = await prisma.user.findFirst({
      where: { email: customerEmail, deletedAt: null },
      select: { id: true },
    });

    const tutor = tutorId
      ? await prisma.tutor.findUnique({ where: { id: tutorId }, select: { id: true, displayName: true } })
      : null;
    if (tutorId && !tutor) throw new MoneyInputError("That tutor is not on the list. Reload and try again.");

    // The tutor's city too, as `postPaymentToLedger` and the payout run price it:
    // what is credited to the tutor here is what their statement pays.
    const rules = await commissionRules();
    const breakdown = commissionFor(amount, rules, await contextFor(tutor?.id ?? null, paidAt));

    const created = await mutateAs(ctx, {
      action: "payment.record_manual",
      entityType: "Payment",
      reason,
      metadata: {
        orderId,
        method,
        reference,
        amount: toStored(amount),
        currency,
        commission: toStored(breakdown.commission),
        commissionSource: breakdown.source,
        studentLinked: Boolean(student),
        tutorId: tutor?.id ?? null,
      },
      run: async (tx) => {
        const payment = await tx.payment.create({
          data: {
            orderId,
            status: "paid",
            // A string, never a float: Prisma's Decimal column takes the exact
            // digits `toStored` produced.
            amount: toStored(amount),
            currency,
            customerName,
            customerEmail,
            customerPhone,
            studentId: student?.id ?? null,
            tutorId: tutor?.id ?? null,
            tutorName: tutor?.displayName ?? null,
            note,
            paymentMethod: method,
            bankReference: reference,
            paidAt,
          },
        });

        await writeLedgerOnce(
          tx,
          "Payment",
          payment.id,
          recordPayment({
            txnId: `payment:${payment.id}`,
            paymentId: payment.id,
            gross: amount,
            commission: breakdown.commission,
            currency,
            entryDate: paidAt,
            note: `Off-platform ${method} — ${reference}`,
          }),
        );

        return payment;
      },
    });

    revalidatePath(PAYMENTS_PATH);
    return `Recorded ${formatMoney(amount, currency)} as ${created.orderId}. ${formatMoney(
      breakdown.commission,
      currency,
    )} commission, ${formatMoney(breakdown.net, currency)} owed to the tutor.`;
  });
}

/**
 * A payment the gateway never confirmed, marked paid by hand.
 *
 * Reason-gated because it is an assertion about the real world that the
 * console cannot verify: whoever does this is saying they have seen the money.
 * The ledger entries are written in the same transaction, so a payment can
 * never be "paid" in the table and absent from the accounts.
 */
export async function markPaidAction(input: {
  paymentId: string;
  reference?: string | null;
  reason: string;
}): Promise<MoneyActionResult> {
  return run(async () => {
    const reason = typeof input?.reason === "string" ? input.reason : "";
    const ctx = await requireConfirmed("payments.record", reason);

    const paymentId = text(input?.paymentId, "A payment");
    const reference = optionalText(input?.reference, 120);

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, orderId: true, status: true, amount: true, currency: true, tutorId: true, paidAt: true },
    });
    if (!payment) throw new MoneyInputError("That payment no longer exists.");
    if (payment.status === "paid") return "Already paid — nothing was changed.";

    const amount = round(toMoney(payment.amount));
    const paidAt = new Date();
    // Priced as `recordManualPaymentAction` prices it: city included.
    const rules = await commissionRules();
    const breakdown = commissionFor(amount, rules, await contextFor(payment.tutorId, paidAt));

    await mutateAs(ctx, {
      action: "payment.mark_paid",
      entityType: "Payment",
      entityId: payment.id,
      reason,
      before: { status: payment.status, paidAt: payment.paidAt },
      metadata: {
        orderId: payment.orderId,
        amount: toStored(amount),
        currency: payment.currency,
        commission: toStored(breakdown.commission),
        reference,
      },
      run: async (tx) => {
        /**
         * Guarded, not a plain update: a webhook landing in the same second
         * would otherwise be overwritten, and the second writer's ledger
         * entries would double the cash. Zero rows means somebody got here
         * first, so the whole transaction — entries and audit row — rolls back.
         */
        const { count } = await tx.payment.updateMany({
          where: { id: payment.id, status: { not: "paid" } },
          data: {
            status: "paid",
            paidAt,
            ...(reference ? { bankReference: reference } : {}),
          },
        });
        if (count === 0) {
          throw new MoneyInputError("That payment was marked paid by somebody else a moment ago.");
        }

        await writeLedgerOnce(
          tx,
          "Payment",
          payment.id,
          recordPayment({
            txnId: `payment:${payment.id}`,
            paymentId: payment.id,
            gross: amount,
            commission: breakdown.commission,
            currency: payment.currency,
            entryDate: paidAt,
            note: reference ? `Marked paid — ${reference}` : "Marked paid in the console",
          }),
        );

        return { status: "paid", paidAt };
      },
    });

    // The invoice this order was opened for, if any: paid now, in this staff
    // member's name (an `env:` id has no User row). After the commit, and never
    // able to undo the mark: any later sync of the order settles it again.
    await settleInvoicePayment(payment.orderId, { actorId: ctx.userId.startsWith("env:") ? null : ctx.userId }).catch(
      (error: unknown) => console.error(`[money] the invoice for ${payment.orderId} was not settled:`, error),
    );

    revalidatePath(PAYMENTS_PATH);
    return `${payment.orderId} is marked paid. ${formatMoney(amount, payment.currency)} is now in the ledger.`;
  });
}

/* -------------------------------------------------------------------------- */
/* Refunds: request -> approve -> gateway -> settle                           */
/* -------------------------------------------------------------------------- */

/**
 * Ask for a refund.
 *
 * The ceiling is checked against every refund that still HOLDS against the
 * payment, not just the settled ones — see `REFUND_HOLDS`. Checking only
 * settled refunds lets two requests for the full amount both sit in the queue,
 * each affordable on its own, and the second approval pays out money that is
 * no longer there.
 */
export async function requestRefundAction(input: {
  paymentId: string;
  amount: string;
  reason: string;
}): Promise<MoneyActionResult> {
  return run(async () => {
    const reason = typeof input?.reason === "string" ? input.reason : "";
    const ctx = await requireConfirmed("leads.refund", reason);

    if (isPlaceholderStaffId(ctx.staffId)) {
      // `Refund.requestedById` is a real foreign key to StaffMember, so the
      // cutover owner's synthetic `env:` id cannot be stored. Refused in words
      // rather than as a driver error.
      throw new MoneyInputError(
        "That sign-in has no staff record yet, so a refund cannot be attributed to it. Ask an owner to add you to the staff list.",
      );
    }

    const paymentId = text(input?.paymentId, "A payment");
    const amount = amountFrom(input?.amount, "The refund amount");

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        orderId: true,
        status: true,
        amount: true,
        currency: true,
        refunds: { select: { id: true, amount: true, status: true } },
      },
    });
    if (!payment) throw new MoneyInputError("That payment no longer exists.");
    if (payment.status !== "paid") {
      throw new MoneyInputError("Only a paid payment can be refunded. Mark it paid first if the money did arrive.");
    }

    const remaining = remainingRefundable(payment.amount, payment.refunds);
    if (remaining.isZero()) {
      throw new MoneyInputError("Nothing is left to refund on this payment — earlier refunds already cover it.");
    }
    if (amount.greaterThan(remaining)) {
      throw new MoneyInputError(
        `That is more than is left. ${formatMoney(remaining, payment.currency)} of ${formatMoney(
          payment.amount,
          payment.currency,
        )} can still be refunded.`,
      );
    }

    // A package's money comes back only out of the lessons not yet taught, and
    // refunds still on their way take their part of those first.
    const left = (await untaught(payment))?.left;
    if (left) {
      const ahead = add(
        ...payment.refunds
          .filter((other) => other.status !== "settled" && REFUND_HOLDS.has(other.status))
          .map((other) => toMoney(other.amount)),
      );
      const free = subtract(left, ahead);
      const available = free.isNegative() ? zero() : free;
      if (amount.greaterThan(available)) {
        throw new MoneyInputError(
          `Only ${formatMoney(available, payment.currency)} of ${payment.orderId} is still held for lessons not yet taught${
            ahead.isZero() ? "" : `, after the ${formatMoney(ahead, payment.currency)} already being refunded`
          }, so ${formatMoney(amount, payment.currency)} cannot come back: a lesson already taught stays the tutor's. Request no more than ${formatMoney(available, payment.currency)}.`,
        );
      }
    }

    await mutateAs(ctx, {
      action: "refund.request",
      entityType: "Refund",
      entityId: (created: { id: string }) => created.id,
      reason,
      metadata: {
        paymentId: payment.id,
        orderId: payment.orderId,
        amount: toStored(amount),
        remainingBefore: toStored(remaining),
        currency: payment.currency,
      },
      run: (tx) =>
        tx.refund.create({
          data: {
            paymentId: payment.id,
            amount: toStored(amount),
            currency: payment.currency,
            reason,
            requestedById: ctx.staffId,
            status: "requested",
          },
          // Named: a bare create RETURNs every column, and the phase14 ones
          // may not exist yet on a database the migration has not reached.
          select: { id: true },
        }),
    });

    revalidatePath(REFUNDS_PATH);
    revalidatePath(PAYMENTS_PATH);
    return `Requested ${formatMoney(amount, payment.currency)} back on ${payment.orderId}. Somebody else has to approve it.`;
  });
}

/**
 * Approve a refund, then try to put the money back.
 *
 * Two steps, logged separately, because they fail separately: the approval is a
 * decision a person made and must survive a gateway outage, while the
 * settlement is mechanical and retryable.
 */
export async function approveRefundAction(input: {
  refundId: string;
  reason: string;
}): Promise<MoneyActionResult> {
  return run(async () => {
    const reason = typeof input?.reason === "string" ? input.reason : "";
    const ctx = await requireConfirmed("money.approve", reason);

    if (isPlaceholderStaffId(ctx.staffId)) {
      throw new MoneyInputError(
        "That sign-in has no staff record yet, so an approval cannot be attributed to it. Ask an owner to add you to the staff list.",
      );
    }

    const refundId = text(input?.refundId, "A refund");
    const refund = await prisma.refund.findUnique({
      where: { id: refundId },
      select: { id: true, status: true, amount: true, currency: true, requestedById: true },
    });
    if (!refund) throw new MoneyInputError("That refund no longer exists.");
    if (refund.status !== "requested") {
      throw new MoneyInputError(`That refund is already ${refund.status}, so it cannot be approved again.`);
    }

    /**
     * THE control this whole flow exists for.
     *
     * Request and approval are two people on purpose: one person who can do
     * both is one compromised account away from moving money out of the
     * business with a plausible reason attached to each half. Enforced here
     * rather than by hiding the button, because a hidden button is a courtesy.
     */
    if (refund.requestedById === ctx.staffId) {
      throw new MoneyInputError(
        "You asked for this refund, so somebody else has to approve it. That separation is the control.",
      );
    }

    const approvedAt = new Date();
    await mutateAs(ctx, {
      action: "refund.approve",
      entityType: "Refund",
      entityId: refund.id,
      reason,
      before: { status: refund.status, approvedById: null },
      metadata: {
        amount: toStored(round(toMoney(refund.amount))),
        currency: refund.currency,
        requestedById: refund.requestedById,
      },
      run: async (tx) => {
        const { count } = await tx.refund.updateMany({
          where: { id: refund.id, status: "requested" },
          data: { status: "approved", approvedById: ctx.staffId, approvedAt, declineReason: null },
        });
        if (count === 0) throw new MoneyInputError("Somebody else decided this refund a moment ago.");
        return { status: "approved", approvedById: ctx.staffId };
      },
    });

    revalidatePath(REFUNDS_PATH);

    const settled = await settleApproved(refund.id);
    // A refusal that marked it failed already says what to do instead; retrying it cannot help.
    if (settled.ok) return `Approved and settled. ${settled.message}`;
    return settled.final
      ? `Approved, but not settled: ${settled.error}`
      : `Approved, but not settled yet: ${settled.error} Retry the settlement from the row once that is sorted.`;
  });
}

/** Turn a refund down. Needs a reason of its own — a decline is a decision too. */
export async function declineRefundAction(input: {
  refundId: string;
  reason: string;
}): Promise<MoneyActionResult> {
  return run(async () => {
    const reason = typeof input?.reason === "string" ? input.reason : "";
    const ctx = await requireConfirmed("money.approve", reason);

    const refundId = text(input?.refundId, "A refund");
    const refund = await prisma.refund.findUnique({
      where: { id: refundId },
      select: { id: true, status: true, amount: true, currency: true },
    });
    if (!refund) throw new MoneyInputError("That refund no longer exists.");
    if (refund.status !== "requested") {
      throw new MoneyInputError(`That refund is already ${refund.status}, so it cannot be declined.`);
    }

    /**
     * Declining your own request is allowed, unlike approving it: withdrawing
     * something you asked for releases money back to the payment and takes
     * nothing out of the business, and blocking it would strand a mistaken
     * request until somebody senior happened to look.
     */
    await mutateAs(ctx, {
      action: "refund.decline",
      entityType: "Refund",
      entityId: refund.id,
      reason,
      before: { status: refund.status },
      metadata: { amount: toStored(round(toMoney(refund.amount))), currency: refund.currency },
      run: async (tx) => {
        const { count } = await tx.refund.updateMany({
          where: { id: refund.id, status: "requested" },
          data: { status: "declined", declineReason: reason, approvedById: null },
        });
        if (count === 0) throw new MoneyInputError("Somebody else decided this refund a moment ago.");
        return { status: "declined" };
      },
    });

    revalidatePath(REFUNDS_PATH);
    revalidatePath(PAYMENTS_PATH);
    return "Declined, with your reason on the record. The amount is available to refund again.";
  });
}

/**
 * Retry the gateway call and settlement for a refund that is already approved.
 *
 * No new reason: the decision has already been made and recorded, and this is
 * the mechanical half of it. Demanding a second sentence to retry a failed API
 * call teaches people to type "retry" eight times, which empties the reason
 * field of meaning everywhere else.
 */
export async function settleRefundAction(input: {
  refundId: string;
  reference?: string | null;
  reason?: string | null;
}): Promise<MoneyActionResult> {
  return run(async () => {
    /**
     * `money.approve` and an audit row, deliberately NOT a second typed reason.
     *
     * The spec puts the reason on the decision: "request -> approve (reason +
     * confirm) -> gateway call -> settle, every step logged." Settle is the
     * mechanical execution of a decision already made and already reasoned,
     * and it is retried after a gateway failure. Asking for a fresh sentence
     * on every retry is friction that teaches operators to paste "x", which
     * degrades the control on approve rather than adding one here.
     *
     * What settle does owe is a trace, and it writes one.
     */
    await requireCapability("money.approve");
    const refundId = text(input?.refundId, "A refund");
    const result = await settleApproved(refundId, optionalText(input?.reference, 120));
    if (!result.ok) throw new MoneyInputError(result.error);
    return result.message;
  });
}

/** A settle's answer. `final` when a refusal marked the refund failed, so retrying it cannot help. */
type Settled = { ok: true; message: string } | { ok: false; error: string; final?: true };

/** A refusal from inside a settle's transaction, so it rolled back. `final` marks the refund failed. */
class SettleRefused extends Error {
  constructor(
    message: string,
    readonly final: boolean,
  ) {
    super(message);
  }
}

/**
 * How long a send to Razorpay may run before a retry treats it as stopped part
 * way (a restart mid-call).
 *
 * A retry first asks Razorpay for the payment's refunds, so a send that got
 * there is recorded, not sent again.
 *
 * ponytail: `razorpay()` sets no timeout of its own, so a call still hung past
 * this is not in that list yet and can be sent again, with Razorpay's
 * refundable balance as the net. Give the fetch a timeout shorter than this if
 * that ever matters.
 */
const SEND_STALE_MS = 15 * 60_000;

/**
 * Call the gateway and write the refund's ledger entries, or say why not.
 *
 * Shared by the approve action and the retry so the two can never drift: a
 * settlement that behaved differently depending on which button started it is
 * a settlement nobody can reason about.
 *
 * A package refund also takes the lessons it pays back off its package
 * (`takeLessons`): in the same transaction as its ledger entries, or, when
 * Razorpay sends it, before the call, so no lesson can be taught on money on
 * its way back to the payer:
 *
 *   approved | failed  -- claim, lessons held -->  processing  -- sent -->  settled
 *                                                       \-- refused, lessons back -->  failed
 *
 * `processing` is only ever that window, and no second settle can take it. A
 * send that stopped part way stays there with its lessons held, and is retried
 * after SEND_STALE_MS as a failed one is.
 */
async function settleApproved(refundId: string, reference?: string | null): Promise<Settled> {
  const ctx = await requireCapability("money.approve");

  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    select: {
      id: true,
      status: true,
      amount: true,
      currency: true,
      reason: true,
      source: true,
      gatewayRefundId: true,
      updatedAt: true,
      payment: {
        select: {
          id: true,
          orderId: true,
          amount: true,
          currency: true,
          gatewayPaymentId: true,
          tutorId: true,
          paidAt: true,
          createdAt: true,
          studentId: true,
          payerUserId: true,
          refunds: { select: { id: true, amount: true, status: true } },
        },
      },
    },
  });
  if (!refund) return { ok: false, error: "That refund no longer exists." };
  if (refund.status === "settled") return { ok: true, message: "Already settled." };
  // Its lessons are already held: a claim got this far (see above).
  const sending = refund.status === "processing";
  if (!sending && refund.status !== "approved" && refund.status !== "failed") {
    return { ok: false, error: `A ${refund.status} refund cannot be settled.` };
  }
  // Before any check below, because their notes touch the row and would take the claim's mark from the send.
  if (
    sending &&
    !refund.gatewayRefundId &&
    refund.payment.gatewayPaymentId &&
    Date.now() - refund.updatedAt.getTime() < SEND_STALE_MS
  ) {
    return {
      ok: false,
      error: "This refund is being sent to Razorpay right now. Reload in a few minutes to see how it went.",
    };
  }

  const amount = round(toMoney(refund.amount));
  const payment = refund.payment;

  /**
   * The ceiling again, HERE, where the money actually leaves.
   *
   * Enforcing it only in `requestRefundAction` is a check in a surrounding
   * `if`, and two ordinary sequences walk straight past it:
   *
   *   - A gateway failure sets `failed`, which deliberately STOPS holding
   *     against the payment, so a second full-amount refund can be requested
   *     and settled — while the failed one is still retryable from this
   *     function, which accepts `failed`.
   *   - Two requests submitted at the same instant both read the same free
   *     balance before either row exists, and `approveRefundAction` re-checks
   *     nothing.
   *
   * The status guard below does not catch either: it only stops the SAME
   * refund settling twice. For a Razorpay payment the gateway's own refundable
   * balance is a second net; for an off-platform refund there is none at all,
   * and the ledger would record the money leaving the bank twice.
   */
  const headroom = remainingRefundable(
    payment.amount,
    payment.refunds.filter((other) => other.id !== refund.id),
  );
  if (amount.greaterThan(headroom)) {
    const message = `Only ${formatMoney(headroom, payment.currency)} of ${formatMoney(
      payment.amount,
      payment.currency,
    )} is still refundable on ${payment.orderId}, so this ${formatMoney(
      amount,
      refund.currency,
    )} was not sent. Decline this refund, or request the amount that is actually left.`;
    await noteFailure(ctx, refund.id, message, false);
    return { ok: false, error: message };
  }

  // Where it comes back from, worked out before any money moves: a booking
  // that cannot be given back exactly is refused here, before the gateway call.
  const from = await refundSources(payment, refund.id, amount);
  if (typeof from === "string") {
    await noteFailure(ctx, refund.id, from, false);
    return { ok: false, error: from };
  }
  const part = (account: Account) => from.get(account) ?? zero();
  /** What each account gives back: as booked, less a sent refund's part for lessons already taught (`takeLessons`). */
  const debits = (goodwill: Money) =>
    new Map<Account, Money>([
      ...from,
      [ACCOUNTS.deferredRevenue, subtract(part(ACCOUNTS.deferredRevenue), goodwill)],
      [ACCOUNTS.refunds, goodwill],
    ]);
  // A package's money comes back only with the lessons it paid for; a
  // student's own request gives the package up.
  const lessons = { refundId: refund.id, deferred: part(ACCOUNTS.deferredRevenue), all: refund.source === "student" };

  /**
   * Said, not thrown: a refusal from inside a transaction below rolled it all
   * back, so the refund is noted on its own, and marked failed when retrying
   * it cannot help.
   */
  const refused = async (caught: unknown): Promise<Settled> => {
    if (caught instanceof MoneyInputError) return { ok: false, error: caught.message };
    if (!(caught instanceof SettleRefused)) throw caught;
    await noteFailure(ctx, refund.id, caught.message, caught.final);
    return caught.final ? { ok: false, error: caught.message, final: true } : { ok: false, error: caught.message };
  };

  let gatewayRefundId = refund.gatewayRefundId;
  // Whether its lessons are already off the package, and which, when this attempt took them.
  let held = sending;
  let claim: Held | null = null;
  let note: string;

  if (payment.gatewayPaymentId) {
    if (!gatewayRefundId && sending) {
      /**
       * A send that stopped part way may have reached Razorpay, and its id may
       * never have been written down (`rememberGatewaySent` is best-effort).
       * Asked first, by the refund id the send puts in its notes, so taking it
       * over never sends the money a second time.
       */
      try {
        const sent = await razorpay<{ items?: { id?: string; status?: string; notes?: { refundId?: string } }[] }>(
          // Razorpay lists 10 by default; 100 is its most, far past any one payment's refunds.
          `/payments/${payment.gatewayPaymentId}/refunds?count=100`,
        );
        // One Razorpay failed paid nobody, so it is sent again.
        gatewayRefundId =
          sent?.items?.find((item) => item.notes?.refundId === refund.id && item.status !== "failed")?.id ?? null;
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "no answer";
        return {
          ok: false,
          error: `Could not check with Razorpay whether this refund was already sent (${message}), so nothing was sent. Try again in a few minutes.`,
        };
      }
      if (gatewayRefundId) await rememberGatewaySent(ctx, refund.id, gatewayRefundId);
    }
    if (!gatewayRefundId) {
      if (!sending && (await razorpayKeys()) === null) {
        /**
         * Degrade, do not pretend.
         *
         * Stamping `settledAt` and a made-up gateway id here would put a refund
         * in the ledger that Razorpay has never heard of, and the mismatch would
         * surface weeks later in a settlement report with nobody able to say
         * which refunds were real. The refund stays `approved` and says why.
         */
        const message =
          "Razorpay is not configured on this environment (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET), so no refund was sent. The refund stays approved.";
        await noteFailure(ctx, refund.id, message, false);
        return { ok: false, error: message };
      }

      /**
       * The claim, before any money moves: `processing`, with this refund's
       * lessons off the package, so none of them can be taught while Razorpay
       * has the money on its way back. A retry of a send that stopped part way
       * takes it over with the lessons the first attempt took. `updatedAt` is
       * the claim's own mark: only the attempt holding it may give it back.
       */
      const claimedAt = new Date();
      try {
        claim = await mutateAs(ctx, {
          action: "refund.send",
          entityType: "Refund",
          entityId: refund.id,
          before: { status: refund.status },
          run: async (tx) => {
            // The lessons first, so a refusal writes nothing; the lock order is a booking's too.
            const taken = sending
              ? await heldFor(tx, refund.id)
              : lessons.deferred.isZero()
                ? null
                : (await takeLessons(tx, payment, lessons, false)).held;
            const { count } = await tx.refund.updateMany({
              where: sending
                ? { id: refund.id, status: "processing", updatedAt: refund.updatedAt }
                : { id: refund.id, status: { in: ["approved", "failed"] } },
              data: { status: "processing", updatedAt: claimedAt },
            });
            if (count === 0) {
              throw new MoneyInputError("Somebody else is settling this refund right now. Reload in a minute to see how it went.");
            }
            return { status: "processing", held: taken };
          },
        }).then((claimed) => claimed.held);
      } catch (caught) {
        return refused(caught);
      }
      held = true;

      try {
        const response = await razorpay<{ id?: string; status?: string }>(
          `/payments/${payment.gatewayPaymentId}/refund`,
          {
            amount: toMinorUnits(amount, refund.currency),
            speed: "normal",
            notes: { refundId: refund.id, orderId: payment.orderId, reason: refund.reason.slice(0, 250) },
          },
        );
        if (!response?.id) {
          const message = "Razorpay accepted the call but returned no refund id, so nothing has been recorded.";
          await release(ctx, payment, refund.id, claimedAt, claim, message);
          return { ok: false, error: message };
        }
        gatewayRefundId = response.id;
        // Written down before the bookkeeping, because the money has gone.
        await rememberGatewaySent(ctx, refund.id, response.id);
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "The gateway call failed.";
        // Recorded on the row so a retry is informed, and the lessons go back.
        await release(ctx, payment, refund.id, claimedAt, claim, message);
        return { ok: false, error: `Razorpay refused the refund: ${message}` };
      }
    }
    /**
     * Razorpay has issued it, now or on an earlier attempt, so only the
     * bookkeeping is outstanding, and it is always written: asking again
     * would refund the customer a second time, and refusing would leave money
     * gone with nothing recording it.
     */
    note = `Razorpay refund ${gatewayRefundId}`;
  } else {
    /**
     * An off-platform payment has no gateway payment to reverse, so the money
     * goes back the way it came and a human has to have sent it. The reference
     * is what proves that: without it this would be a ledger entry claiming
     * money left the bank on somebody's intention alone.
     */
    if (!reference) {
      const message =
        "This payment never went through Razorpay, so the refund has to be sent by hand. Settle it with the bank reference once the transfer is out.";
      await noteFailure(ctx, refund.id, message, false);
      return { ok: false, error: message };
    }
    note = `Returned off-platform — ${reference}`;
  }

  const settledAt = new Date();

  let booked: { held: Held | null; goodwill: string };
  try {
    booked = await mutateAs(ctx, {
      action: "refund.settle",
      entityType: "Refund",
      entityId: refund.id,
      before: { status: refund.status, gatewayRefundId: null },
      metadata: {
        paymentId: payment.id,
        orderId: payment.orderId,
        amount: toStored(amount),
        currency: refund.currency,
        gatewayRefundId,
        fromTutorPayable: toStored(part(ACCOUNTS.tutorPayable)),
        fromCommission: toStored(part(ACCOUNTS.commission)),
        ...(part(ACCOUNTS.tax).isZero() ? {} : { fromTax: toStored(part(ACCOUNTS.tax)) }),
        ...(part(ACCOUNTS.deferredRevenue).isZero()
          ? {}
          : { fromPackageBalance: toStored(part(ACCOUNTS.deferredRevenue)) }),
        ...(reference ? { reference } : {}),
      },
      run: async (tx) => {
        // Its lessons off the package in this same transaction, unless its claim
        // already took them. First, so a refusal writes nothing.
        const taken =
          held || lessons.deferred.isZero()
            ? { held: claim, goodwill: zero() }
            : await takeLessons(tx, payment, lessons, gatewayRefundId !== null);

        const { count } = await tx.refund.updateMany({
          where: { id: refund.id, status: { in: ["approved", "failed", "processing"] } },
          data: { status: "settled", settledAt, gatewayRefundId, failureReason: null },
        });
        // Zero rows means another settlement already ran; rolling back here is
        // what stops a second set of ledger entries for the same refund.
        if (count === 0) throw new MoneyInputError("This refund was settled by somebody else a moment ago.");

        // Each account the money was left in gives back its part; cash goes out once.
        await writeLedgerOnce(
          tx,
          "Refund",
          refund.id,
          buildTransaction({
            txnId: `refund:${refund.id}`,
            refType: "Refund",
            refId: refund.id,
            currency: refund.currency,
            entryDate: settledAt,
            note,
            lines: [
              ...[...debits(taken.goodwill)]
                .filter(([, value]) => !value.isZero())
                .map(([account, debit]) => ({ account, debit })),
              { account: ACCOUNTS.cash, credit: amount },
            ],
          }),
        );

        return { status: "settled", gatewayRefundId, settledAt, held: taken.held, goodwill: toStored(taken.goodwill) };
      },
    });
  } catch (caught) {
    if (gatewayRefundId && !(caught instanceof MoneyInputError) && !(caught instanceof SettleRefused)) {
      // The money has gone, so "nothing was changed" would be false.
      console.error("[payment-actions] a refund Razorpay sent could not be booked", caught);
      // Its id again, in case the first note failed too; without it a retry waits out the send window, then asks Razorpay.
      const kept = await rememberGatewaySent(ctx, refund.id, gatewayRefundId);
      const message = `Razorpay sent this refund (${gatewayRefundId}), but recording it failed, so the ledger does not show it yet. ${
        kept ? "Press Retry settlement" : "Press Retry settlement in 15 minutes"
      } to record it; Razorpay is not asked to send it again.`;
      await noteFailure(ctx, refund.id, message, false);
      return { ok: false, error: message };
    }
    return refused(caught);
  }

  /**
   * `payment.refunded`, after the commit. `dispatchEvent` never throws, so a
   * broken notification rule cannot unsettle a refund. Raised only when the
   * payment names an account: with no ids a `student` rule would resolve to
   * every student on the platform.
   */
  const refundedFor = [...new Set([payment.studentId, payment.payerUserId])].filter(
    (id): id is string => Boolean(id),
  );
  if (refundedFor.length > 0) {
    await dispatchEvent({
      type: "payment.refunded",
      subjectType: "Payment",
      subjectId: payment.id,
      payload: { userIds: refundedFor, orderId: payment.orderId, amount: toStored(amount), currency: refund.currency },
    });
  }

  revalidatePath(REFUNDS_PATH);
  revalidatePath(PAYMENTS_PATH);
  const goodwill = toMoney(booked.goodwill);
  const back = debits(goodwill);
  const said: [Account, string][] = [
    [ACCOUNTS.tutorPayable, "off the tutor's payable"],
    [ACCOUNTS.commission, "off commission"],
    [ACCOUNTS.tax, "out of the tax held for the authority"],
    [ACCOUNTS.deferredRevenue, "out of the package's lessons not yet taught"],
  ];
  const sources = said
    .filter(([account]) => !(back.get(account) ?? zero()).isZero())
    .map(([account, words]) => `${formatMoney(back.get(account)!, refund.currency)} ${words}`)
    .join(", ");
  const taken = booked.held;
  return {
    ok: true,
    message: `${formatMoney(amount, refund.currency)} returned${sources ? ` — ${sources}` : ""}.${
      taken
        ? ` ${taken.lessons} lesson${taken.lessons === 1 ? "" : "s"} came off the package${
            taken.keep === 0 ? ", which is now closed" : `; ${taken.keep} still to teach`
          }.`
        : ""
    }${
      goodwill.isZero()
        ? ""
        : ` ${formatMoney(goodwill, refund.currency)} of it paid for lessons already taught, which stay the tutor's, so it is booked to refunds as money the business gave back. If the family was not meant to have it, recover it from them; nothing else needs doing here.`
    }`,
  };
}

/** Where a payment's booking can leave its money, so where a refund gives it back from: the tutor's share last. */
const BOOKED_IN: Account[] = [ACCOUNTS.tax, ACCOUNTS.commission, ACCOUNTS.deferredRevenue, ACCOUNTS.tutorPayable];

/**
 * What a refund takes back from each account: what its payment booked there.
 *
 * Read from the ledger: the payment's own group, plus what later groups moved
 * out of it, an invoice's tax into `tax` (`taxOut`) and a checkout package's
 * lessons into `deferred_revenue` (`pkgsale_<payment>`). Each account gives
 * back its share of everything refunded so far (`refundShares`), so refunds in
 * parts come to exactly what was booked, whatever the rule, the city or a flat
 * fee, and nothing of the payment is left in commission or the tutor's share
 * once all of it has gone back.
 *
 * A payment with no group of its own (older than the ledger, or not booked
 * yet) is priced again as its booking would be: its invoice's tax booked into
 * `tax`, in proportion, then the rest at the rule in force when it was taken,
 * for the tutor and their city (`refundSplit`). A booking that does not add up
 * to the payment is refused in a sentence.
 */
async function refundSources(
  payment: {
    id: string;
    orderId: string;
    amount: unknown;
    currency: string;
    tutorId: string | null;
    paidAt: Date | null;
    createdAt: Date;
    refunds: readonly { id: string; amount: unknown; status: string }[];
  },
  refundId: string,
  amount: Money,
): Promise<Map<Account, Money> | string> {
  const invoice = await prisma.invoice.findFirst({
    where: { paymentId: payment.id, status: "paid", tax: { gt: 0 } },
    select: { id: true },
  });
  const rows = await prisma.ledgerEntry.findMany({
    where: {
      OR: [
        { refType: "Payment", refId: payment.id },
        { txnId: `pkgsale_${payment.id}` },
        ...(invoice ? [{ refType: "Invoice", refId: invoice.id }] : []),
      ],
    },
    select: { refType: true, account: true, debit: true, credit: true },
  });
  const held = (account: Account) =>
    add(...rows.filter((row) => row.account === account).map((row) => subtract(toMoney(row.credit), toMoney(row.debit))));
  const paid = round(toMoney(payment.amount));
  const before = add(
    ...payment.refunds
      .filter((other) => other.id !== refundId && other.status === "settled")
      .map((other) => toMoney(other.amount)),
  );

  if (!rows.some((row) => row.refType === "Payment")) {
    const tax = held(ACCOUNTS.tax);
    const share = (refunded: Money) => (paid.isZero() ? zero() : round(tax.times(refunded).dividedBy(paid)));
    const fromTax = subtract(share(add(before, amount)), share(before));
    const split = refundSplit(
      subtract(amount, fromTax),
      await commissionRules(),
      await contextFor(payment.tutorId, payment.paidAt ?? payment.createdAt),
    );
    return new Map<Account, Money>([
      [ACCOUNTS.tax, fromTax],
      [ACCOUNTS.commission, split.fromCommission],
      [ACCOUNTS.tutorPayable, split.fromTutorPayable],
    ]);
  }

  return (
    refundShares(new Map(BOOKED_IN.map((account): [Account, Money] => [account, held(account)])), paid, before, amount) ??
    `The ledger's entries for ${payment.orderId} do not add up to the ${formatMoney(paid, payment.currency)} it took, so this refund cannot be taken back out of them exactly. Ask finance to correct the payment's entries, then settle it again.`
  );
}

/**
 * What a package payment still holds for lessons not yet taught, and its
 * packages, or null when it bought no package: the `deferred_revenue` it and
 * its packages' sales put in, less what their lessons took out as they were
 * taught (a correction gives one back) or forfeited by a late cancellation,
 * and what its settled refunds gave back. A package that replaced one in a
 * transfer keeps the payment, so its lessons count too.
 *
 * ponytail: a top-up sold onto the package counts as held for this payment
 * too; split top-ups out if one is ever refunded on its own.
 */
async function untaught(
  payment: {
    id: string;
    refunds: readonly { id: string; status: string }[];
  },
  db: Tx = prisma,
) {
  const packages = await db.tuitionPackage.findMany({
    where: { paymentId: payment.id },
    select: {
      id: true,
      status: true,
      sessionsTotal: true,
      sessionsUsed: true,
      ratePerSession: true,
      teachingSessions: { select: { id: true } },
    },
  });
  if (packages.length === 0) return null;
  const rows = await db.ledgerEntry.findMany({
    where: {
      account: ACCOUNTS.deferredRevenue,
      OR: [
        { refType: "Payment", refId: payment.id },
        { refType: "TuitionPackage", refId: { in: packages.map((pkg) => pkg.id) } },
        {
          refType: "TeachingSession",
          refId: { in: packages.flatMap((pkg) => pkg.teachingSessions.map((session) => session.id)) },
        },
        {
          refType: "Refund",
          refId: { in: payment.refunds.filter((other) => other.status === "settled").map((other) => other.id) },
        },
      ],
    },
    select: { credit: true, debit: true },
  });
  return { left: round(add(...rows.map((row) => subtract(toMoney(row.credit), toMoney(row.debit))))), packages };
}

/** Lessons a refund took off its package: how many, how many are left to teach, and its status before. */
type Held = { packageId: string; lessons: number; keep: number; before: string };

/**
 * Take the lessons a package refund pays back off its package, or refuse.
 *
 * Under a row lock on the payment's packages. A lesson taught at the same
 * moment needs that row too (its guarded update), so it either lands first and
 * is counted in what is left, or waits and finds these lessons gone. They go
 * by lowering `sessionsTotal`, never below `sessionsUsed`; a package with no
 * lesson left to teach is `cancelled`, which no delivery, extension or
 * transfer draws on.
 *
 * Only a package with lessons still to teach counts: a transfer's original
 * keeps its total but moved what was left to its replacement, which keeps the
 * payment. A top-up sits on the same package, in its total and its money.
 * Another refund of the payment already holding lessons (`processing`) takes
 * its whole amount out of what is left first.
 *
 * Money Razorpay has already sent (`sent`) is booked whatever is left: past
 * what the lessons not yet taught hold, it paid for lessons already taught, so
 * that part goes to `refunds` (`goodwill`) and every untaught lesson goes too.
 * Only a refund sent before this check existed gets there: a claim takes its
 * lessons before the gateway call.
 */
async function takeLessons(
  tx: Tx,
  payment: { id: string; orderId: string; currency: string },
  refund: { refundId: string; deferred: Money; all: boolean },
  sent: boolean,
): Promise<{ held: Held | null; goodwill: Money }> {
  await tx.$queryRaw`SELECT id FROM "TuitionPackage" WHERE "paymentId" = ${payment.id} ORDER BY id FOR UPDATE`;
  // Read again under the lock: a refund of the same payment may have settled since.
  const refunds = await tx.refund.findMany({
    where: { paymentId: payment.id },
    select: { id: true, status: true, amount: true },
  });
  const found = await untaught({ id: payment.id, refunds }, tx);
  const stop = sent ? "Razorpay has already sent it, so it is not booked yet" : "Nothing was sent";
  if (!found) {
    // Nothing can be taught on money no package holds, so money already sent is booked as it is.
    if (sent) return { held: null, goodwill: zero() };
    throw new SettleRefused(
      `This refund takes ${formatMoney(refund.deferred, payment.currency)} out of what ${payment.orderId} holds for lessons, but no package carries that payment, so it is not clear which lessons it pays back. ${stop}. Ask an engineer to link the package to the payment, then settle it again.`,
      false,
    );
  }
  const open = found.packages.filter((pkg) => pkg.status !== "transferred" && pkg.sessionsTotal > pkg.sessionsUsed);
  if (open.length > 1) {
    throw new SettleRefused(
      `${payment.orderId} pays for ${open.length} packages that still have lessons to teach (${open
        .map((pkg) => pkg.id)
        .join(", ")}), so it is not clear which of them this refund pays back. ${stop}. Ask an engineer to look at them, then settle it again.`,
      false,
    );
  }

  const ahead = add(
    ...refunds
      .filter((other) => other.id !== refund.refundId && other.status === "processing")
      .map((other) => toMoney(other.amount)),
  );
  const free = subtract(found.left, ahead);
  const left = free.isNegative() ? zero() : free;
  let deferred = refund.deferred;
  let goodwill = zero();
  if (deferred.greaterThan(left)) {
    const short = `Only ${formatMoney(left, payment.currency)} of ${payment.orderId} is still held for lessons not yet taught, and this refund would take ${formatMoney(deferred, payment.currency)} out of it`;
    if (!sent) {
      throw new SettleRefused(
        `${short}, so nothing was sent and it is marked failed. A lesson already taught stays the tutor's: request a new refund of no more than ${formatMoney(left, payment.currency)}.`,
        true,
      );
    }
    goodwill = subtract(deferred, left);
    deferred = left;
  }

  const pkg = open[0];
  if (!pkg) return { held: null, goodwill };
  const untaughtLessons = pkg.sessionsTotal - pkg.sessionsUsed;
  const rate = toMoney(pkg.ratePerSession);
  /**
   * ponytail: an owner decision. The lessons paid back are the refund's part
   * for lessons divided by the package's rate per lesson, ROUNDED UP, and a
   * lesson stays only while what is left still pays for it whole, so no lesson
   * is ever taught on refunded money: 4,500.00 back on 1,000.00 lessons takes 5
   * of them, and the 500.00 over stays in deferred revenue, as an expired
   * package's unused value does, until somebody decides. A student's own
   * request gives the package up (its quote is every unused lesson, less the
   * terms' charge and the lessons they hold back), so it takes them all. Round
   * to the nearest lesson, or pay part of one back, if the business decides so.
   */
  const keep =
    refund.all || !rate.greaterThan(0)
      ? 0
      : Math.max(
          0,
          Math.min(
            untaughtLessons - deferred.dividedBy(rate).ceil().toNumber(),
            subtract(left, deferred).dividedBy(rate).floor().toNumber(),
          ),
        );
  const lessons = untaughtLessons - keep;
  if (lessons === 0) return { held: null, goodwill };

  // Guarded on the row as read under the lock, so it never drops below what was taught.
  const { count } = await tx.tuitionPackage.updateMany({
    where: { id: pkg.id, sessionsTotal: pkg.sessionsTotal, sessionsUsed: pkg.sessionsUsed, status: pkg.status },
    data: { sessionsTotal: pkg.sessionsTotal - lessons, ...(keep === 0 ? { status: "cancelled" } : {}) },
  });
  if (count === 0) throw new MoneyInputError("The package changed while this refund was settling. Settle it again.");
  return { held: { packageId: pkg.id, lessons, keep, before: pkg.status }, goodwill };
}

/** The lessons the last claim took for this refund, from its audit row: a send that stopped part way keeps them. */
async function heldFor(tx: Tx, refundId: string): Promise<Held | null> {
  const claimed = await tx.auditLog.findFirst({
    where: { action: "refund.send", entityType: "Refund", entityId: refundId },
    orderBy: { createdAt: "desc" },
    select: { afterJson: true },
  });
  return (claimed?.afterJson as { held?: Held | null } | null)?.held ?? null;
}

/**
 * Give a claim back when Razorpay did not take the refund: `failed` with why,
 * and its lessons back on the package, as many as the money still held pays
 * for.
 *
 * Only the attempt that made the claim may (`updatedAt` is its mark, and no
 * gateway id may be on the row): a retry that took over a stalled send owns
 * it from then on. Best-effort like `noteFailure`: if this fails, the refund
 * stays `processing` with its lessons held, and a retry after SEND_STALE_MS
 * picks it up. A package transferred meanwhile does not get them back; its
 * replacement already took only what was left.
 *
 * Another refund of the payment claimed or settled while this one was out
 * counted this one ahead of it, so it may have taken the lessons this one's
 * money would have left. So they come back under the package lock (taken
 * first, as a claim and a booking take it), only up to what the money held
 * less the other refunds in flight still pays for whole, and a package that
 * has nothing left to teach stays closed. None come back once a student's own
 * refund of the payment has settled: that gave the package up, and what this
 * one leaves held stays as an expired package's unused value does.
 */
async function release(
  ctx: StaffContext,
  payment: { id: string },
  refundId: string,
  claimedAt: Date,
  held: Held | null,
  failureReason: string,
): Promise<void> {
  try {
    await mutateAs(ctx, {
      action: "refund.settle_failed",
      entityType: "Refund",
      entityId: refundId,
      metadata: { failureReason, markedFailed: true, lessonsHeld: held?.lessons ?? 0 },
      run: async (tx) => {
        if (held) {
          await tx.$queryRaw`SELECT id FROM "TuitionPackage" WHERE "paymentId" = ${payment.id} ORDER BY id FOR UPDATE`;
        }
        const { count } = await tx.refund.updateMany({
          where: { id: refundId, status: "processing", updatedAt: claimedAt, gatewayRefundId: null },
          data: { status: "failed", failureReason },
        });
        if (count === 0 || !held) return { released: count > 0, lessonsBack: 0 };

        // Read under the lock, with this refund now failed and so out of `ahead`.
        const refunds = await tx.refund.findMany({
          where: { paymentId: payment.id },
          select: { id: true, status: true, amount: true, source: true },
        });
        // Settled, or on its way with every lesson already taken: either way the package is given up.
        if (refunds.some((other) => other.source === "student" && (other.status === "settled" || other.status === "processing"))) {
          return { released: true, lessonsBack: 0 };
        }
        const found = await untaught({ id: payment.id, refunds }, tx);
        const pkg = found?.packages.find((each) => each.id === held.packageId);
        if (!found || !pkg || pkg.status === "transferred") return { released: true, lessonsBack: 0 };
        const free = subtract(
          found.left,
          add(...refunds.filter((other) => other.status === "processing").map((other) => toMoney(other.amount))),
        );
        const rate = toMoney(pkg.ratePerSession);
        const paidFor = rate.greaterThan(0)
          ? pkg.sessionsUsed + Math.max(0, free.dividedBy(rate).floor().toNumber())
          : pkg.sessionsTotal + held.lessons;
        const total = Math.max(pkg.sessionsTotal, Math.min(pkg.sessionsTotal + held.lessons, paidFor));
        await tx.tuitionPackage.update({
          where: { id: pkg.id },
          data: {
            sessionsTotal: total,
            // Reopened when it has a lesson to teach again: this claim, another refund counting it ahead,
            // or lessons taught meanwhile closed it. One staff had cancelled stays cancelled.
            ...((pkg.status === "cancelled" || pkg.status === "exhausted") && total > pkg.sessionsUsed
              ? { status: held.before === "expired" || held.before === "cancelled" ? held.before : "active" }
              : {}),
          },
        });
        return { released: true, lessonsBack: total - pkg.sessionsTotal };
      },
    });
  } catch (caught) {
    console.error("[payment-actions] could not give a refund's claim back", caught);
  }
}

/**
 * Write down the gateway's refund id the moment the call returns, before the
 * bookkeeping transaction.
 *
 * The customer's money has left Razorpay by this point. If the settle
 * transaction then fails — a slow query, a P2028 timeout — the row stays
 * `approved` with no id on it, and the Retry button this console offers would
 * ask Razorpay for a SECOND refund of the same amount. Razorpay honours that
 * while the payment still has refundable balance, so the customer is paid
 * twice and the ledger records it once.
 *
 * Best-effort, like `noteFailure`: losing this note leaves the old window,
 * while failing here would hide a refund that really was sent. Says whether
 * the row holds the id.
 */
async function rememberGatewaySent(
  ctx: StaffContext,
  refundId: string,
  gatewayRefundId: string,
): Promise<boolean> {
  try {
    await mutateAs(ctx, {
      action: "refund.gateway_sent",
      entityType: "Refund",
      entityId: refundId,
      metadata: { gatewayRefundId },
      run: (tx) =>
        tx.refund.updateMany({
          where: { id: refundId, gatewayRefundId: null },
          data: { gatewayRefundId },
        }),
    });
    return true;
  } catch (caught) {
    console.error("[payment-actions] could not record the gateway refund id", caught);
    return false;
  }
}

/**
 * Keep why a settlement did not happen, without losing the approval.
 *
 * Through the audit spine like every other write, so "the gateway refused this
 * refund twice" is answerable from the log rather than only from whatever the
 * operator remembers seeing on screen.
 *
 * Best-effort on purpose: if even this fails, the caller's message still
 * reaches the operator. Losing the note is a smaller failure than replacing a
 * readable explanation with a database error.
 */
async function noteFailure(
  ctx: StaffContext,
  refundId: string,
  failureReason: string,
  markFailed: boolean,
): Promise<void> {
  try {
    await mutateAs(ctx, {
      action: "refund.settle_failed",
      entityType: "Refund",
      entityId: refundId,
      metadata: { failureReason, markedFailed: markFailed },
      run: (tx) =>
        tx.refund.updateMany({
          // A `processing` refund holds lessons, so only a claim's own release fails it.
          where: { id: refundId, status: { in: markFailed ? ["approved", "failed"] : ["approved", "failed", "processing"] } },
          data: { failureReason, ...(markFailed ? { status: "failed" } : {}) },
        }),
    });
  } catch (caught) {
    console.error("[payment-actions] could not record a settlement failure", caught);
  }
}

/**
 * Re-read a payment from the gateway, on purpose.
 *
 * `/admin/payments/[orderId]` used to call `syncPayment` inside its own
 * render, behind `money.view`. Three things were wrong with that:
 *
 *   1. **A GET that writes.** Rendering the page called Razorpay and then
 *      wrote the payment row — and, since Phase 5, posted its ledger group.
 *      Next prefetches a link on hover, so an operator who never clicked could
 *      set it off, and every refresh did it again.
 *   2. **A write behind a read capability.** `money.view` is held by anybody
 *      allowed to LOOK at money. The sync can flip a payment to paid.
 *   3. **No trace.** The payment changed with nothing recording who caused it,
 *      because nobody had decided anything — the page had.
 *
 * So it is a button now. `payments.record` and an audit row, but deliberately
 * no typed reason: this adopts the gateway's own answer rather than deciding
 * anything, and demanding a sentence to press refresh is the friction
 * described on `settleRefundAction` — it teaches people to paste "x" and
 * degrades the reasons that do matter.
 */
export async function syncPaymentAction(input: { orderId: string }): Promise<MoneyActionResult> {
  return run(async () => {
    const ctx = await requireCapability("payments.record");

    const orderId = text(input?.orderId, "An order");
    if (!ORDER_ID_RE.test(orderId)) throw new MoneyInputError("That is not a gateway order id.");

    const before = await prisma.payment.findUnique({
      where: { orderId },
      select: { id: true, status: true, paidAt: true },
    });
    if (!before) throw new MoneyInputError("That payment is not on record.");

    /**
     * The gateway call happens HERE, outside the transaction below.
     *
     * A network round trip inside `prisma.$transaction` holds a connection for
     * its whole duration, and Postgres has 100 slots — a slow gateway would
     * starve the pool, which is how a deploy died once already.
     */
    const synced = await syncPayment(orderId).catch(() => null);
    if (!synced) {
      throw new MoneyInputError("The gateway did not answer, so nothing was changed. Try again.");
    }

    const after = await mutateAs(ctx, {
      action: "payment.gateway_sync",
      entityType: "Payment",
      entityId: before.id,
      before: { status: before.status, paidAt: before.paidAt },
      metadata: { orderId },
      run: async (tx) => {
        // Reads the result back rather than writing: `syncPayment` has already
        // written whatever the gateway reported. This is what makes the audit
        // row state what the sync actually changed.
        const row = await tx.payment.findUnique({
          where: { id: before.id },
          select: { status: true, paidAt: true },
        });
        return row ?? { status: before.status, paidAt: before.paidAt };
      },
    });

    // Then what was bought. An operator syncs by hand because the webhook and
    // the result page did not get that far, so this is the retry they missed.
    // Idempotent; a failure here must not read as a failed sync.
    if (after.status === "paid") {
      await fulfilPackage(orderId).catch((error: unknown) => {
        console.error(`[money] package for ${orderId} not written on sync:`, error);
      });
    }

    revalidatePath(PAYMENTS_PATH);
    revalidatePath(`${PAYMENTS_PATH}/${orderId}`);

    return after.status === before.status
      ? `The gateway still reports this payment as ${after.status}. Nothing changed.`
      : `The gateway reports this payment as ${after.status} — was ${before.status}.`;
  });
}
