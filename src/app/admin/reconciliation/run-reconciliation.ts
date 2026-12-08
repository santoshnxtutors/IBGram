import { prisma } from "@/lib/db";
import { formatMoney, toMoney, toStored, zero } from "@/lib/money/decimal";
import {
  describeResult,
  reconcile,
  type LocalPayment,
  type ReconcileRow,
  type SettlementLine,
} from "@/lib/money/reconcile";
import type { SettlementImportError } from "@/lib/money/settlement-import";

import type { StaffContext } from "../_lib/access";
import { mutateAs } from "../_lib/audit";

/**
 * Running a settlement report against our payments, and keeping the result.
 *
 * Shared by the admin screen and by the scheduler endpoint, because they are
 * the same job arriving two ways — one from a person with a CSV, one from a
 * cron with the gateway's API. Two copies of this would eventually disagree
 * about which payments are in scope, and the whole value of a mismatch queue
 * is that the answer does not change depending on who asked.
 *
 * The comparison itself is `reconcile()` in `src/lib/money`. Nothing here
 * compares amounts; this file decides WHICH payments to compare against, and
 * writes down what came back.
 */

/**
 * How far back a report is allowed to reach for payments.
 *
 * A settlement batch covers a few days, but a payment can be captured well
 * before it settles (disputes, holds, a weekend). Thirty days is generous
 * enough to catch a late settlement and bounded enough that the query stays a
 * query rather than a table scan of every payment we have ever taken.
 */
const LOOKBACK_DAYS = 30;

/**
 * How recently a payment may have been paid and still be expected to appear.
 *
 * Razorpay settles on a T+2/T+3 cycle, so a payment captured yesterday is
 * legitimately not in today's report. Without this gap every import would
 * report the last two days of perfectly healthy payments as
 * `missing_at_gateway`, which is dozens of rows a day of pure noise — and a
 * queue that is always full teaches everybody to ignore it.
 *
 * This is the knob to turn if the gateway's cycle changes. It is deliberately
 * a named constant and not a magic 3.
 */
export const SETTLEMENT_LAG_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export type ReconciliationRun = {
  /** Settlement lines compared. */
  lines: number;
  matched: number;
  mismatches: number;
  /** Queue rows actually written — zero on a re-import of the same report. */
  created: number;
  /** Rows the parser read but did not compare (refunds, adjustments). */
  ignored: number;
  errors: SettlementImportError[];
  gatewayTotal: string;
  localTotal: string;
  clean: boolean;
  summary: string;
};

export async function runReconciliation(input: {
  lines: readonly SettlementLine[];
  ctx: StaffContext;
  /** Rows the source could not read. Carried through, never swallowed. */
  errors?: SettlementImportError[];
  /** Rows the source read but skipped as not-a-payment. */
  ignored?: number;
  now?: Date;
  /**
   * The earliest payment date the report can answer for, when the caller knows
   * the report's real coverage (the scheduled pull does: whole months). Without
   * it the window reaches LOOKBACK_DAYS before the oldest line, which flags a
   * payment that settled before the report began as never settled.
   */
  paidFrom?: Date;
}): Promise<ReconciliationRun> {
  const errors = input.errors ?? [];
  const ignored = input.ignored ?? 0;
  const now = input.now ?? new Date();

  if (input.lines.length === 0) {
    return {
      lines: 0,
      matched: 0,
      mismatches: 0,
      created: 0,
      ignored,
      errors,
      gatewayTotal: formatMoney(zero()),
      localTotal: formatMoney(zero()),
      clean: errors.length === 0,
      summary:
        errors.length > 0
          ? `No settlement lines could be read — ${errors.length} row${errors.length === 1 ? "" : "s"} need fixing.`
          : "The report has no payment lines in it.",
    };
  }

  const settledTimes = input.lines.map((line) => line.settledAt.getTime());
  const newest = new Date(Math.max(...settledTimes));
  const oldest = new Date(Math.min(...settledTimes));

  const gatewayIds = input.lines
    .map((line) => line.gatewayPaymentId)
    .filter((id): id is string => Boolean(id));
  const orderIds = input.lines.map((line) => line.orderId).filter((id): id is string => Boolean(id));

  /**
   * The payments this report is answerable for.
   *
   * Three clauses, each for a reason:
   *   - anything the report names, whatever its date, so a matched or
   *     mis-stated line is always found;
   *   - every payment we believe we hold the money for in the window, so the
   *     other direction — paid here, never settled there — is found too;
   *   - nothing paid inside the settlement lag, which has not had time to
   *     settle yet.
   */
  const windowStart = input.paidFrom ?? new Date(oldest.getTime() - LOOKBACK_DAYS * DAY_MS);
  const windowEnd = new Date(newest.getTime() - SETTLEMENT_LAG_DAYS * DAY_MS);

  const payments = await prisma.payment.findMany({
    where: {
      OR: [
        ...(gatewayIds.length > 0 ? [{ gatewayPaymentId: { in: gatewayIds } }] : []),
        ...(orderIds.length > 0 ? [{ orderId: { in: orderIds } }] : []),
        { status: "paid" as const, paidAt: { gte: windowStart, lte: windowEnd } },
      ],
    },
    select: {
      id: true,
      orderId: true,
      gatewayPaymentId: true,
      amount: true,
      status: true,
      currency: true,
      paidAt: true,
    },
  });

  const local: LocalPayment[] = payments.map((payment) => ({
    id: payment.id,
    orderId: payment.orderId,
    gatewayPaymentId: payment.gatewayPaymentId,
    amount: payment.amount,
    status: payment.status,
    currency: payment.currency,
  }));

  const result = reconcile({ settlements: input.lines, payments: local });

  const created = await persist({
    rows: result.rows,
    lines: input.lines,
    payments,
    ctx: input.ctx,
    now,
    examinedOrderIds: payments.map((payment) => payment.orderId),
  });

  return {
    lines: input.lines.length,
    matched: result.matched,
    mismatches: result.mismatches.length,
    created,
    ignored,
    errors,
    gatewayTotal: formatMoney(result.gatewayTotal),
    localTotal: formatMoney(result.localTotal),
    clean: result.clean && errors.length === 0,
    summary: describeResult(result),
  };
}

/**
 * A stable key for the `@@unique([settlementRef, gatewayPaymentId])` pair.
 *
 * The order id joins the key only when there is no payment id — the one case
 * Postgres cannot police, since two NULL `gatewayPaymentId`s do not collide in
 * a unique index and the pre-read in `persist` is therefore the whole guard for
 * those rows. Keyed on the batch alone, every order-id-only line in a batch
 * collapsed to ONE key: the first import wrote them all, and any later import
 * that added a line to the same batch matched the key already in the table and
 * dropped the new mismatch without a word.
 */
function uniqueKey(
  settlementRef: string,
  gatewayPaymentId: string | null,
  orderId?: string | null,
): string {
  return `${settlementRef}\u0000${gatewayPaymentId ?? `ord:${orderId ?? ""}`}`;
}

/** The synthetic batch reference for the direction the gateway has no line for. */
function unsettledRef(orderId: string | null, localPaymentId: string | null): string {
  return `unsettled:${orderId ?? localPaymentId ?? "unknown"}`;
}

async function persist(input: {
  rows: readonly ReconcileRow[];
  lines: readonly SettlementLine[];
  payments: Array<{ id: string; orderId: string; currency: string; paidAt: Date | null }>;
  ctx: StaffContext;
  now: Date;
  examinedOrderIds: string[];
}): Promise<number> {
  // Fee, tax and currency live on the settlement LINE; the comparison result
  // does not carry them. Keyed on the batch plus whichever id the line had,
  // which is the same pairing `reconcile` matched on.
  const detail = new Map<string, SettlementLine>();
  for (const line of input.lines) {
    detail.set(uniqueKey(line.settlementRef, line.gatewayPaymentId ?? line.orderId), line);
  }
  const paymentById = new Map(input.payments.map((payment) => [payment.id, payment]));

  type Row = {
    settlementRef: string;
    gatewayPaymentId: string | null;
    orderId: string | null;
    amount: string;
    fee: string;
    tax: string;
    currency: string;
    settledAt: Date;
    matchStatus: string;
  };

  const fromGateway: Row[] = [];
  const unsettled: Row[] = [];

  for (const row of input.rows) {
    if (row.matchStatus === "missing_at_gateway") {
      const payment = row.localPaymentId ? paymentById.get(row.localPaymentId) : undefined;
      unsettled.push({
        settlementRef: unsettledRef(row.orderId, row.localPaymentId),
        gatewayPaymentId: row.gatewayPaymentId,
        orderId: row.orderId,
        amount: toStored(row.localAmount),
        fee: "0.00",
        tax: "0.00",
        currency: payment?.currency ?? "INR",
        // Non-nullable in the schema, and there is no settlement date for a
        // line the gateway never produced. The date we believe we took the
        // money is the honest stand-in; `importedAt` says when we noticed.
        settledAt: payment?.paidAt ?? input.now,
        matchStatus: row.matchStatus,
      });
      continue;
    }

    const line = detail.get(
      uniqueKey(row.settlementRef ?? "", row.gatewayPaymentId ?? row.orderId),
    );
    fromGateway.push({
      settlementRef: row.settlementRef ?? "",
      gatewayPaymentId: row.gatewayPaymentId,
      orderId: row.orderId,
      amount: toStored(row.gatewayAmount),
      // Through `toMoney` because a SettlementLine's fee may legitimately be a
      // string or a number as well as a Decimal, and `toStored` on a string
      // would throw — losing the whole import over an informational column.
      fee: line?.fee !== undefined ? toStored(toMoney(line.fee)) : "0.00",
      tax: line?.tax !== undefined ? toStored(toMoney(line.tax)) : "0.00",
      currency: line?.currency ?? "INR",
      settledAt: row.settledAt ?? input.now,
      matchStatus: row.matchStatus,
    });
  }

  /**
   * Filled in by the rebuild below and read back by `mutateAs` once `run` has
   * resolved, so the audit row carries what the import removed as well as what
   * it wrote.
   */
  const removed: { count: number; orderIds: Array<string | null>; truncated: boolean } = {
    count: 0,
    orderIds: [],
    truncated: false,
  };

  return mutateAs(input.ctx, {
    action: "settlement.import",
    entityType: "SettlementRecord",
    metadata: {
      lines: input.lines.length,
      fromGateway: fromGateway.length,
      unsettled: unsettled.length,
      removedUnsettled: removed,
    },
    run: async (tx) => {
      /**
       * The unsettled direction is derived from OUR rows, not from a gateway
       * fact, so it is rebuilt every run: a payment that has since settled must
       * leave the queue by itself rather than sit there forever as a mismatch
       * that is no longer true. Resolved ones are kept — somebody wrote a
       * sentence against those and deleting them would delete the record of
       * the decision.
       */
      if (input.examinedOrderIds.length > 0) {
        const where = {
          matchStatus: "missing_at_gateway",
          resolvedAt: null,
          orderId: { in: input.examinedOrderIds },
        };
        /**
         * Read before deleting so the audit row says WHICH open mismatches this
         * import took out of the queue. Importing is gated on `money.view`, so
         * a pasted report can retire a mismatch without anybody holding
         * `money.approve` — the count and the ids are what makes that visible
         * afterwards instead of invisible.
         */
        const removing = await tx.settlementRecord.findMany({
          where,
          select: { id: true, orderId: true },
          take: 101,
        });
        const { count } = await tx.settlementRecord.deleteMany({ where });
        // `mutateAs` reads `metadata` after `run` resolves, so this lands on the
        // audit row.
        removed.count = count;
        removed.orderIds = removing.slice(0, 100).map((row) => row.orderId);
        removed.truncated = removing.length > 100;
      }

      const all = [...fromGateway, ...unsettled];
      const refs = [...new Set(all.map((row) => row.settlementRef))];
      const existing = await tx.settlementRecord.findMany({
        where: { settlementRef: { in: refs } },
        select: { settlementRef: true, gatewayPaymentId: true, orderId: true },
      });

      /**
       * `@@unique([settlementRef, gatewayPaymentId])` is what makes a re-import
       * a no-op, and `skipDuplicates` leans on it. The pre-read is here because
       * the column is nullable and in Postgres a unique index does not consider
       * two NULLs equal — so a settlement line carrying only an order id would
       * duplicate on every import, which is precisely the duplicated queue the
       * constraint exists to prevent.
       *
       * A row whose status has CHANGED since the last import is left alone on
       * purpose. Overwriting it would quietly erase a mismatch from the queue,
       * taking with it the record that it ever disagreed; a mismatch leaves the
       * queue by being resolved, with a name and a sentence against it.
       */
      const seen = new Set(
        existing.map((row) => uniqueKey(row.settlementRef, row.gatewayPaymentId, row.orderId)),
      );
      // Deduplicated against itself as well as against the table: a report that
      // repeats an order-id-only line would otherwise insert it twice, because
      // `skipDuplicates` leans on a unique index that does not see two NULLs as
      // equal.
      const byKey = new Map<string, Row>();
      for (const row of all) {
        const key = uniqueKey(row.settlementRef, row.gatewayPaymentId, row.orderId);
        if (!seen.has(key) && !byKey.has(key)) byKey.set(key, row);
      }
      const fresh = [...byKey.values()];
      if (fresh.length === 0) return 0;

      const { count } = await tx.settlementRecord.createMany({ data: fresh, skipDuplicates: true });
      return count;
    },
  });
}
