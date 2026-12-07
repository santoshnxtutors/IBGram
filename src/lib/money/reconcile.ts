import { equals, round, toMoney, zero, type Money } from "./decimal";

/**
 * Razorpay's settlement report against our own ledger.
 *
 * Pure. Given what the gateway says it settled and what we think we took, this
 * returns the rows that disagree. The point is not to be clever — it is to be
 * exhaustive in BOTH directions, because the two interesting failures point
 * opposite ways:
 *
 *   - **missing_locally**: the gateway settled money we have no record of.
 *     Someone paid and our webhook never landed.
 *   - **missing_at_gateway**: we recorded a payment that never settled. Either
 *     it failed and we marked it paid, or it is genuinely in flight.
 *
 * A reconciler that only walks one list finds only one of these, and the one
 * it misses is usually the one that costs money.
 */

export type SettlementLine = {
  /** The gateway's settlement batch reference. */
  settlementRef: string;
  gatewayPaymentId: string | null;
  orderId: string | null;
  amount: Money | number | string;
  fee?: Money | number | string;
  tax?: Money | number | string;
  settledAt: Date;
  currency?: string;
};

export type LocalPayment = {
  id: string;
  orderId: string | null;
  gatewayPaymentId: string | null;
  amount: Money | number | string;
  status: string;
  currency?: string;
};

export type MatchStatus = "matched" | "missing_locally" | "amount_mismatch" | "missing_at_gateway";

export type ReconcileRow = {
  matchStatus: MatchStatus;
  settlementRef: string | null;
  gatewayPaymentId: string | null;
  orderId: string | null;
  /** What the gateway says. Zero when the gateway has no line. */
  gatewayAmount: Money;
  /** What we say. Zero when we have no row. */
  localAmount: Money;
  /** gateway minus local. Positive means they settled more than we recorded. */
  difference: Money;
  localPaymentId: string | null;
  settledAt: Date | null;
  note: string;
};

export type ReconcileResult = {
  rows: ReconcileRow[];
  matched: number;
  mismatches: ReconcileRow[];
  gatewayTotal: Money;
  localTotal: Money;
  /** True when nothing disagrees — the state the phase requires. */
  clean: boolean;
};

/**
 * Statuses that mean we believe we hold the money.
 *
 * Only these are expected to appear in a settlement. A `pending` payment that
 * never settles is not a discrepancy — it simply has not happened yet — and
 * flagging it would fill the mismatch queue with noise that teaches everybody
 * to ignore it.
 */
const SETTLED_LOCALLY = new Set(["paid"]);

/**
 * Every key a row can be matched by, most specific first.
 *
 * A single preferred key is not enough. Razorpay settlement lines sometimes
 * carry only an order id while our payment row has both — preferring the
 * gateway id on each side then produces `ord:...` for the settlement and
 * `pay:...` for the payment, two different keys for the same money, and the
 * line reports as missing on BOTH sides at once. One lost payment becomes two
 * mismatches pointing in opposite directions, which is worse than missing it.
 */
function keysOf(row: { gatewayPaymentId: string | null; orderId: string | null }): string[] {
  const keys: string[] = [];
  const gateway = row.gatewayPaymentId?.trim();
  if (gateway) keys.push(`pay:${gateway.toLowerCase()}`);
  const order = row.orderId?.trim();
  if (order) keys.push(`ord:${order.toLowerCase()}`);
  return keys;
}

/**
 * Compare a settlement report to our payments.
 *
 * `tolerance` exists because gateways round fees to the paisa and a one-paisa
 * disagreement on a ₹12,000 order is noise, not a problem. It defaults to
 * zero: a tolerance should be a decision somebody makes out loud, not a
 * default that quietly swallows real differences.
 */
export function reconcile(input: {
  settlements: readonly SettlementLine[];
  payments: readonly LocalPayment[];
  tolerance?: Money | number | string;
}): ReconcileResult {
  const tolerance = round(toMoney(input.tolerance ?? 0));

  const localByKey = new Map<string, LocalPayment>();
  for (const payment of input.payments) {
    // Indexed under EVERY id it carries, so a settlement line naming either
    // one finds it. A payment with neither id cannot be matched by anything;
    // it is counted in the local total and can only appear as
    // missing_at_gateway.
    for (const key of keysOf(payment)) localByKey.set(key, payment);
  }

  const rows: ReconcileRow[] = [];
  const seenLocal = new Set<string>();
  let gatewayTotal = zero();
  let localTotal = zero();

  // Pass one: everything the gateway settled.
  for (const line of input.settlements) {
    const gatewayAmount = round(toMoney(line.amount));
    gatewayTotal = round(gatewayTotal.plus(gatewayAmount));

    const lineKeys = keysOf(line);
    const local = lineKeys.map((key) => localByKey.get(key)).find(Boolean);

    if (!local) {
      rows.push({
        matchStatus: "missing_locally",
        settlementRef: line.settlementRef,
        gatewayPaymentId: line.gatewayPaymentId,
        orderId: line.orderId,
        gatewayAmount,
        localAmount: zero(),
        difference: gatewayAmount,
        localPaymentId: null,
        settledAt: line.settledAt,
        note: "The gateway settled money we have no payment row for.",
      });
      continue;
    }

    // Mark every key the matched payment owns, not just the one that hit, or
    // the second pass reports it as missing under its other id.
    for (const key of keysOf(local)) seenLocal.add(key);
    const localAmount = round(toMoney(local.amount));
    const difference = round(gatewayAmount.minus(localAmount));

    const withinTolerance = difference.abs().lessThanOrEqualTo(tolerance);
    if (!equals(gatewayAmount, localAmount) && !withinTolerance) {
      rows.push({
        matchStatus: "amount_mismatch",
        settlementRef: line.settlementRef,
        gatewayPaymentId: line.gatewayPaymentId,
        orderId: line.orderId,
        gatewayAmount,
        localAmount,
        difference,
        localPaymentId: local.id,
        settledAt: line.settledAt,
        note: `Gateway settled ${gatewayAmount.toFixed(2)} but we recorded ${localAmount.toFixed(2)}.`,
      });
      continue;
    }

    rows.push({
      matchStatus: "matched",
      settlementRef: line.settlementRef,
      gatewayPaymentId: line.gatewayPaymentId,
      orderId: line.orderId,
      gatewayAmount,
      localAmount,
      difference: zero(),
      localPaymentId: local.id,
      settledAt: line.settledAt,
      note: "",
    });
  }

  // Pass two: our side. The direction a one-sided reconciler misses.
  for (const payment of input.payments) {
    const amount = round(toMoney(payment.amount));
    if (SETTLED_LOCALLY.has(payment.status)) localTotal = round(localTotal.plus(amount));

    if (!SETTLED_LOCALLY.has(payment.status)) continue;
    const paymentKeys = keysOf(payment);
    if (paymentKeys.some((key) => seenLocal.has(key))) continue;

    rows.push({
      matchStatus: "missing_at_gateway",
      settlementRef: null,
      gatewayPaymentId: payment.gatewayPaymentId,
      orderId: payment.orderId,
      gatewayAmount: zero(),
      localAmount: amount,
      difference: round(zero().minus(amount)),
      localPaymentId: payment.id,
      settledAt: null,
      note: paymentKeys.length > 0
        ? "We recorded this as paid but the gateway has not settled it."
        : "Recorded as paid with no gateway or order reference, so it can never be matched.",
    });
  }

  const mismatches = rows.filter((row) => row.matchStatus !== "matched");

  return {
    rows,
    matched: rows.length - mismatches.length,
    mismatches,
    gatewayTotal,
    localTotal,
    clean: mismatches.length === 0,
  };
}

/** A one-line summary for the reconciliation screen. */
export function describeResult(result: ReconcileResult): string {
  if (result.clean) {
    return `${result.matched} settlement line${result.matched === 1 ? "" : "s"} reconciled with no mismatches.`;
  }
  const counts = new Map<MatchStatus, number>();
  for (const row of result.mismatches) {
    counts.set(row.matchStatus, (counts.get(row.matchStatus) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([status, count]) => `${count} ${status.replace(/_/g, " ")}`);
  return `${result.matched} matched, ${result.mismatches.length} to resolve — ${parts.join(", ")}.`;
}
