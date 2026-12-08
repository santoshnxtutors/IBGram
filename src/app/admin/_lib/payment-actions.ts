"use server";

import { revalidatePath } from "next/cache";

import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { prisma } from "@/lib/db";
import { commissionFor } from "@/lib/money/commission";
import { formatMoney, round, toMoney, toStored, type Money } from "@/lib/money/decimal";
import { recordPayment, recordRefund, toStoredEntries, type EntryDraft } from "@/lib/money/ledger";
import { dispatchEvent } from "@/lib/notifications/event";
import { ORDER_ID_RE, razorpay, syncPayment } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";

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

    const rules = await commissionRules();
    const breakdown = commissionFor(amount, rules, { tutorId: tutor?.id ?? null, appliesTo: "tuition", on: paidAt });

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
    const rules = await commissionRules();
    const breakdown = commissionFor(amount, rules, { tutorId: payment.tutorId, appliesTo: "tuition", on: paidAt });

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
        refunds: { select: { amount: true, status: true } },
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
    return settled.ok
      ? `Approved and settled. ${settled.message}`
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

/**
 * Call the gateway and write the refund's ledger entries, or say why not.
 *
 * Shared by the approve action and the retry so the two can never drift: a
 * settlement that behaved differently depending on which button started it is
 * a settlement nobody can reason about.
 */
async function settleApproved(refundId: string, reference?: string | null): Promise<MoneyActionResult> {
  const ctx = await requireCapability("money.approve");

  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    select: {
      id: true,
      status: true,
      amount: true,
      currency: true,
      reason: true,
      gatewayRefundId: true,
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
  if (refund.status !== "approved" && refund.status !== "failed") {
    return { ok: false, error: `A ${refund.status} refund cannot be settled.` };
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

  let gatewayRefundId: string | null = null;
  let note: string;

  if (payment.gatewayPaymentId) {
    if (refund.gatewayRefundId) {
      /**
       * Razorpay has already issued this one; only the bookkeeping is
       * outstanding. Asking again would refund the customer a second time.
       */
      gatewayRefundId = refund.gatewayRefundId;
      note = `Razorpay refund ${refund.gatewayRefundId}`;
    } else {
      const configured = (await razorpayKeys()) !== null;
      if (!configured) {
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
          await noteFailure(ctx, refund.id, message, true);
          return { ok: false, error: message };
        }
        gatewayRefundId = response.id;
        // Written down before the bookkeeping, because the money has gone.
        await rememberGatewaySent(ctx, refund.id, response.id);
        note = `Razorpay refund ${response.id}`;
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "The gateway call failed.";
        // Recorded on the row so a retry is informed rather than blind.
        await noteFailure(ctx, refund.id, message, true);
        return { ok: false, error: `Razorpay refused the refund: ${message}` };
      }
    }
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
  const rules = await commissionRules();
  /**
   * Split at the rate in force when the payment was TAKEN, so the clawback
   * matches what the tutor was actually credited.
   */
  const split = refundSplit(amount, rules, {
    tutorId: payment.tutorId,
    on: payment.paidAt ?? payment.createdAt,
  });

  await mutateAs(ctx, {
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
      fromTutorPayable: toStored(split.fromTutorPayable),
      fromCommission: toStored(split.fromCommission),
      ...(reference ? { reference } : {}),
    },
    run: async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: { id: refund.id, status: { in: ["approved", "failed"] } },
        data: { status: "settled", settledAt, gatewayRefundId, failureReason: null },
      });
      // Zero rows means another settlement already ran; rolling back here is
      // what stops a second set of ledger entries for the same refund.
      if (count === 0) throw new MoneyInputError("This refund was settled by somebody else a moment ago.");

      await writeLedgerOnce(
        tx,
        "Refund",
        refund.id,
        recordRefund({
          txnId: `refund:${refund.id}`,
          refundId: refund.id,
          amount,
          fromTutorPayable: split.fromTutorPayable,
          currency: refund.currency,
          entryDate: settledAt,
          note,
        }),
      );

      return { status: "settled", gatewayRefundId, settledAt };
    },
  });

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
  return {
    ok: true,
    message: `${formatMoney(amount, refund.currency)} returned — ${formatMoney(
      split.fromTutorPayable,
      refund.currency,
    )} off the tutor's payable, ${formatMoney(split.fromCommission, refund.currency)} off commission.`,
  };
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
 * while failing here would hide a refund that really was sent.
 */
async function rememberGatewaySent(
  ctx: StaffContext,
  refundId: string,
  gatewayRefundId: string,
): Promise<void> {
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
  } catch (caught) {
    console.error("[payment-actions] could not record the gateway refund id", caught);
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
          where: { id: refundId, status: { in: ["approved", "failed"] } },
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
