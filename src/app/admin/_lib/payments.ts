import "server-only";

import { orLegacy } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { commissionFor, type CommissionRuleInput } from "@/lib/money/commission";
import { add, round, subtract, toMoney, zero, type Money } from "@/lib/money/decimal";
import { minorUnitFactor } from "@/lib/payment-options";

import { isMissingTableError } from "./access";

/**
 * Reads and arithmetic shared by the payments ledger, the refunds desk and the
 * actions behind both.
 *
 * It lives here rather than in either page because the same two questions get
 * asked from three places, and an answer that differs between them is money
 * that exists in one screen and not the other:
 *
 *   1. **How much of this payment is still refundable?** The desk shows it, the
 *      request action enforces it. Two implementations of that sum is how a
 *      payment gets refunded twice.
 *   2. **Who paid?** `Payment` carries BOTH a real `studentId`/`tutorId` and
 *      the name/email strings typed at checkout. Historic rows have no link, so
 *      every surface has to say "unlinked" rather than render a blank cell.
 *
 * No arithmetic here uses a float. Amounts arrive from Prisma as Decimals,
 * stay Decimals, and become strings for storage or text for display.
 */

/** The methods a human can record an off-platform payment under. */
export const MANUAL_METHODS = [
  { value: "bank_transfer", label: "Bank transfer / NEFT" },
  { value: "upi", label: "UPI" },
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
  { value: "card_machine", label: "Card machine" },
] as const;

const MANUAL_METHOD_VALUES = new Set<string>(MANUAL_METHODS.map((method) => method.value));

export function isManualMethod(value: string): boolean {
  return MANUAL_METHOD_VALUES.has(value);
}

/**
 * Refund statuses that still reserve money against the payment.
 *
 * A refund in flight has not left the account yet, but the money is already
 * promised. Counting only `settled` would let an operator request the full
 * amount twice over while the first request sits in the approvals queue — and
 * both would be approvable, because each looks affordable on its own.
 *
 * `declined` and `failed` deliberately release it: a refund that was turned
 * down or that the gateway rejected must not sterilise the payment forever.
 */
export const REFUND_HOLDS = new Set(["requested", "approved", "processing", "settled"]);

export type RefundHold = { amount: unknown; status: string };

/** What is left of a payment after every refund that still holds against it. */
export function remainingRefundable(
  paymentAmount: unknown,
  refunds: readonly RefundHold[],
): Money {
  const held = add(
    ...refunds.filter((refund) => REFUND_HOLDS.has(refund.status)).map((refund) => toMoney(refund.amount)),
  );
  const left = round(subtract(toMoney(paymentAmount), held));
  // Clamped, not allowed to go negative: a historic over-refund is a thing to
  // report, never a negative ceiling that silently permits another one.
  return left.isNegative() ? zero() : left;
}

/**
 * The gateway wants the smallest unit as an integer, so one conversion out of
 * Decimal is unavoidable at the wire.
 *
 * It is done here, once, and it is a conversion rather than arithmetic: the
 * multiply is Decimal, `toFixed(0)` produces an exact integer string, and
 * `Number` on an integer string under 2^53 is lossless. The safe-integer check
 * is what stops a malformed amount reaching Razorpay as something it would
 * happily charge.
 */
export function toMinorUnits(amount: Money, currency: string): number {
  const minor = round(amount).times(minorUnitFactor(currency));
  const asInteger = Number(minor.toFixed(0));
  if (!Number.isSafeInteger(asInteger) || asInteger <= 0) {
    throw new Error(`That amount cannot be sent to the gateway: ${round(amount).toFixed(2)} ${currency}.`);
  }
  return asInteger;
}

/**
 * Commission rules in force, or none.
 *
 * Degrades to an empty list when the Phase 5 table is not there yet, which
 * makes `commissionFor` fall back to the documented global default rather than
 * taking down the one page an operator needs in order to record a payment.
 */
export async function commissionRules(): Promise<CommissionRuleInput[]> {
  try {
    const rows = await prisma.commissionRule.findMany({ where: { enabled: true } });
    return rows.map((row) => ({
      id: row.id,
      scope: row.scope,
      refId: row.refId,
      percentage: row.percentage,
      flatFee: row.flatFee,
      appliesTo: row.appliesTo,
      priority: row.priority,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      enabled: row.enabled,
    }));
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    return [];
  }
}

/**
 * Where a refund's money comes back from, for a payment whose booking is not in
 * the ledger (older than it, or not booked yet): priced again as the booking
 * would have been, at the rule in force WHEN THE PAYMENT WAS TAKEN, for the
 * tutor and their city. A payment that is booked gives back what it booked
 * instead (`refundShares`).
 *
 * Ceiling, stated rather than hidden: for a rule with a FLAT fee, a partial
 * refund re-applies the whole fee to the part, so the commission given back is
 * larger than the share that part of the payment actually carried.
 */
export function refundSplit(
  amount: unknown,
  rules: readonly CommissionRuleInput[],
  context: { tutorId: string | null; citySlug?: string | null; on: Date },
): { fromTutorPayable: Money; fromCommission: Money } {
  const breakdown = commissionFor(toMoney(amount), rules, {
    tutorId: context.tutorId,
    citySlug: context.citySlug ?? null,
    appliesTo: "tuition",
    on: context.on,
  });
  return { fromTutorPayable: breakdown.net, fromCommission: breakdown.commission };
}

/**
 * What a refund takes back from each account its payment's booking left
 * holding the money, in `booked`'s order.
 *
 * Each account gives back its share, worked out on everything refunded so far
 * (`before`, then this `amount` on top) rather than on this refund alone, so
 * refunds in parts add up to exactly what was booked and a full refund leaves
 * nothing behind, whatever the rule, city or flat fee priced the booking. One
 * account at a time out of what the earlier ones left, the last taking the
 * rest: no part is ever negative, and the parts always add up to the refund.
 *
 * Null when the booking does not add up to what was paid: split anyway, the
 * accounts would not come back to zero.
 */
export function refundShares<Account extends string>(
  booked: ReadonlyMap<Account, Money>,
  paid: Money,
  before: Money,
  amount: Money,
): Map<Account, Money> | null {
  const held = [...booked].filter(([, value]) => !value.isZero());
  if (held.some(([, value]) => value.isNegative()) || !add(...held.map(([, value]) => value)).equals(round(paid))) {
    return null;
  }

  const parts = new Map<Account, Money>();
  let base = round(paid);
  let upTo = add(before, amount);
  let from = before;
  held.forEach(([account, value], index) => {
    if (index === held.length - 1) {
      parts.set(account, subtract(upTo, from));
      return;
    }
    const share = (refunded: Money) => round(value.times(refunded).dividedBy(base));
    const [now, then] = [share(upTo), share(from)];
    parts.set(account, subtract(now, then));
    upTo = subtract(upTo, now);
    from = subtract(from, then);
    base = subtract(base, value);
  });
  return parts;
}

/**
 * A deterministic order id for an off-platform payment, derived from the bank
 * reference.
 *
 * Deliberately not random. `Payment.orderId` is unique, so deriving it from
 * the reference makes recording the same bank transfer twice fail on the
 * constraint instead of booking the money twice — which is the mistake this
 * form exists to make easy, and double-counted revenue is only noticed at
 * reconciliation weeks later.
 */
export function manualOrderId(reference: string): string {
  const slug = reference
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  if (!slug) throw new Error("A bank reference is needed so the same transfer cannot be recorded twice.");
  return `manual-${slug}`;
}

/* -------------------------------------------------------------------------- */
/* Who paid                                                                   */
/* -------------------------------------------------------------------------- */

export type PersonSide = {
  /** Best available name. */
  name: string;
  /** Email or slug under the name, when there is one. */
  detail: string | null;
  /** Where to open the linked record, when the row is linked. */
  href: string | null;
  /** False for a historic row that was never matched to an account. */
  linked: boolean;
};

type LinkedStudent = { id: string; firstName: string | null; lastName: string | null; email: string } | null;
type LinkedTutor = { id: string; displayName: string; slug: string } | null;

/**
 * The payer, linked where Phase 5 could link them and stored-text where it
 * could not.
 *
 * Saying "not linked to an account" is the whole point: a blank cell reads as a
 * rendering bug, and a silent fallback to the checkout string hides the fact
 * that "what has this student paid?" cannot be answered for that row.
 */
export function studentSide(payment: {
  customerName: string;
  customerEmail: string;
  student?: LinkedStudent;
}): PersonSide {
  const student = payment.student;
  if (student) {
    const name = [student.firstName, student.lastName].filter(Boolean).join(" ").trim();
    return {
      name: name || student.email,
      detail: student.email,
      href: `/admin/accounts?q=${encodeURIComponent(student.email)}`,
      linked: true,
    };
  }
  return { name: payment.customerName, detail: payment.customerEmail, href: null, linked: false };
}

export function tutorSide(payment: {
  tutorName: string | null;
  tutorRef?: LinkedTutor;
}): PersonSide | null {
  if (payment.tutorRef) {
    return {
      name: payment.tutorRef.displayName,
      detail: payment.tutorRef.slug,
      href: `/admin/tutors/${payment.tutorRef.id}`,
      linked: true,
    };
  }
  if (payment.tutorName) {
    return { name: payment.tutorName, detail: null, href: null, linked: false };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

const PAYMENT_INCLUDE = {
  // Never a blanket select on User — it carries passwordHash.
  student: { select: { id: true, firstName: true, lastName: true, email: true } },
  tutorRef: { select: { id: true, displayName: true, slug: true } },
  refunds: { select: { id: true, amount: true, status: true, createdAt: true } },
} as const;

/** Every order, newest first, with the person and the refunds that hold against it. */
/** What a payment bought: the package fulfilment wrote, and the single class it paid for. */
const BOUGHT_INCLUDE = {
  packages: { select: { id: true, subject: true, sessionsTotal: true } },
  session: { select: { id: true, subject: true, scheduledAt: true } },
} as const;

// `where`: a validated saved-view filter from the payments surface (toPrismaWhere).
export async function listPayments(take = 500, where?: Record<string, unknown>) {
  try {
    const rows = await orLegacy(
      () =>
        prisma.payment.findMany({
          where,
          orderBy: [{ createdAt: "desc" }],
          take,
          include: { ...PAYMENT_INCLUDE, ...BOUGHT_INCLUDE },
        }),
      // Before phase14: no `sessionId` column to read or join through.
      async () =>
        (
          await prisma.payment.findMany({
            where,
            orderBy: [{ createdAt: "desc" }],
            take,
            omit: { sessionId: true },
            include: { ...PAYMENT_INCLUDE, packages: BOUGHT_INCLUDE.packages },
          })
        ).map((row) => ({ ...row, sessionId: null, session: null })),
    );
    return { rows, error: null as string | null };
  } catch (error) {
    return { rows: [], error: describeReadFailure(error) };
  }
}

export type PaymentRow = Awaited<ReturnType<typeof listPayments>>["rows"][number];

const REFUND_INCLUDE = {
  payment: {
    select: {
      id: true,
      orderId: true,
      amount: true,
      currency: true,
      status: true,
      customerName: true,
      customerEmail: true,
      tutorId: true,
      tutorName: true,
      gatewayPaymentId: true,
      paidAt: true,
      student: { select: { id: true, firstName: true, lastName: true, email: true } },
      tutorRef: { select: { id: true, displayName: true, slug: true } },
      refunds: { select: { id: true, amount: true, status: true } },
    },
  },
  requestedBy: { select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } } },
  approvedBy: { select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } } },
} as const;

const REFUND_REQUESTER_INCLUDE = {
  requestedByUser: { select: { id: true, firstName: true, lastName: true, username: true } },
} as const;

export async function listRefunds(take = 300) {
  try {
    const rows = await orLegacy(
      () =>
        prisma.refund.findMany({
          orderBy: [{ createdAt: "desc" }],
          take,
          include: { ...REFUND_INCLUDE, ...REFUND_REQUESTER_INCLUDE },
        }),
      // Before phase14: every refund was raised by staff.
      async () =>
        (
          await prisma.refund.findMany({
            orderBy: [{ createdAt: "desc" }],
            take,
            omit: { source: true, requestedByUserId: true },
            include: REFUND_INCLUDE,
          })
        ).map((row) => ({ ...row, source: "staff", requestedByUserId: null as string | null, requestedByUser: null })),
    );
    return { rows, error: null as string | null };
  } catch (error) {
    return { rows: [], error: describeReadFailure(error) };
  }
}

export type RefundRow = Awaited<ReturnType<typeof listRefunds>>["rows"][number];

/**
 * The ledger and audit rows written against one payment — its event trail.
 *
 * `refundIds` is passed in rather than looked up because the caller already
 * holds them, and a refund's ledger group is part of this payment's story: a
 * trail that showed the money arriving but not going back is the trail that
 * makes a disputed refund unprovable.
 */
export async function paymentTrail(paymentId: string, orderId: string, refundIds: readonly string[] = []) {
  try {
    const [entries, audit] = await Promise.all([
      prisma.ledgerEntry.findMany({
        where: {
          OR: [
            { refType: "Payment", refId: paymentId },
            { refType: "Refund", refId: { in: [...refundIds] } },
          ],
        },
        orderBy: [{ entryDate: "asc" }],
        take: 100,
      }),
      prisma.auditLog.findMany({
        // The orderId is included because `syncPayment` and the webhook
        // identify a payment by its Razorpay order, not by our row id.
        where: { entityType: { in: ["Payment", "Refund"] }, entityId: { in: [paymentId, orderId, ...refundIds] } },
        orderBy: [{ createdAt: "desc" }],
        take: 50,
        select: { id: true, action: true, createdAt: true, metadata: true },
      }),
    ]);
    return { entries, audit, error: null as string | null };
  } catch (error) {
    return { entries: [], audit: [], error: describeReadFailure(error) };
  }
}

export function describeReadFailure(error: unknown): string {
  if (isMissingTableError(error)) {
    return "The Phase 5 money tables are not on this environment yet — the migration has not been run here.";
  }
  return error instanceof Error ? error.message : String(error);
}

/** Totals per currency, as Decimals. Never summed as numbers. */
export function totalsByCurrency(
  rows: readonly { amount: unknown; currency: string; status: string }[],
  status = "paid",
): Array<{ currency: string; total: Money }> {
  const byCurrency = new Map<string, Money>();
  for (const row of rows) {
    if (row.status !== status) continue;
    const running = byCurrency.get(row.currency) ?? zero();
    byCurrency.set(row.currency, add(running, toMoney(row.amount)));
  }
  return [...byCurrency.entries()]
    .map(([currency, total]) => ({ currency, total: round(total) }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
