/**
 * The three figures at the top of /tutor: earned this month, pending, next payout.
 *
 * Pure. Rows in, strings out — no Prisma, no `server-only`, no clock of its own.
 *
 * It does **no commission arithmetic of its own**: every figure here is
 * `buildPayout(...)` over a window, which is the same function the admin payout
 * desk runs. A second implementation of "what does the tutor keep" is how a
 * dashboard and a statement come to disagree by ₹40 and nobody can say which is
 * right. Totals are the sum of the lines, because buildPayout's are.
 *
 * Commission is resolved per line AS OF the date that line was earned, so a rate
 * change on the 15th does not retro-price the first half of the month. That is
 * buildPayout's property; this module inherits it by not reimplementing it.
 */
import { buildPayout, type EarningLine } from "@/lib/money/payout";
import type { CommissionRuleInput } from "@/lib/money/commission";
import { formatMoney, toMoney } from "@/lib/money/decimal";

/**
 * Which day of the following month a period's payout actually transfers.
 *
 * ponytail: a constant, not a column. `Payout` records the period and the paid
 * date but nothing anywhere states the schedule, and "when do I get paid" is
 * half of why a tutor opens this page. Move it to a settings row the day the
 * business wants two cycles; until then one named, tunable number beats a
 * sentence in an onboarding email nobody kept.
 */
export const PAYOUT_DAY_OF_MONTH = 7;

/** A statement as the tutor's own row carries it. Amounts are fixed-scale STRINGS. */
export type StatementRow = {
  periodStart: Date;
  periodEnd: Date;
  netAmount: string;
  currency: string;
  /** draft | approved | paid | failed | cancelled */
  status: string;
  sessionCount: number;
  paidAt: Date | null;
};

export type PayStripView = {
  currency: string;
  /** Net of commission for the calendar month `now` falls in. */
  earned: string;
  earnedDetail: string;
  /** Net of everything earned since the last PAID statement closed. */
  pending: string;
  pendingDetail: string;
  /** The headline on the third cell — a date, or why there is no date. */
  next: string;
  nextDetail: string;
  /** Where the last paid statement closed. Null means nothing has ever been paid. */
  settledThrough: Date | null;
};

/** Midnight-to-midnight of the month `now` is in, end exclusive. */
export function monthWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { start, end };
}

/**
 * The next transfer date on or after `now`.
 *
 * On the 7th itself the answer is today, not next month: a tutor checking on
 * payout morning must not be told to wait four more weeks.
 */
export function nextPayoutDate(now: Date, day: number = PAYOUT_DAY_OF_MONTH): Date {
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), day);
  if (thisMonth.getTime() >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
    return thisMonth;
  }
  return new Date(now.getFullYear(), now.getMonth() + 1, day);
}

/**
 * How far the tutor has actually been paid.
 *
 * The latest PAID statement's period end. Approved-but-unpaid does not count:
 * the money has not moved, so what it covers is still pending. Treating an
 * approved draft as settled is how a figure silently disappears from the strip
 * a fortnight before it arrives in the bank.
 */
export function settledThrough(statements: readonly StatementRow[]): Date | null {
  let latest: Date | null = null;
  for (const row of statements) {
    if (row.status !== "paid") continue;
    if (latest === null || row.periodEnd.getTime() > latest.getTime()) latest = row.periodEnd;
  }
  return latest;
}

export function buildPayStrip(input: {
  tutorId: string;
  /** What students actually paid, attributed to this tutor. Gross, not net. */
  earnings: readonly EarningLine[];
  rules: readonly CommissionRuleInput[];
  statements: readonly StatementRow[];
  now: Date;
  currency?: string;
}): PayStripView {
  const currency = input.currency ?? "INR";
  const { start, end } = monthWindow(input.now);

  const month = buildPayout({
    tutorId: input.tutorId,
    periodStart: start,
    periodEnd: end,
    earnings: input.earnings,
    rules: input.rules,
    currency,
  });

  // Pending = everything earned since the last paid statement closed. A window,
  // not a subtraction of two independently derived totals: subtracting would let
  // the two drift and produce a pending figure that matches no set of sessions.
  const since = settledThrough(input.statements);
  const pendingStatement = buildPayout({
    tutorId: input.tutorId,
    periodStart: since ?? new Date(0),
    periodEnd: input.now,
    earnings: input.earnings,
    rules: input.rules,
    currency,
  });

  // Not one with nothing to pay: Mark paid refuses it, so nothing is on its
  // way, and as the oldest it would hide a real one behind it.
  const approved = input.statements
    .filter((row) => row.status === "approved" && toMoney(row.netAmount).greaterThan(0))
    .sort((a, b) => a.periodEnd.getTime() - b.periodEnd.getTime())[0];

  const next = approved
    ? {
        label: `${currency} ${approved.netAmount}`,
        detail: `Approved for ${approved.sessionCount} session${approved.sessionCount === 1 ? "" : "s"} — on its way to your bank.`,
      }
    : pendingStatement.sessionCount > 0
      ? {
          label: nextPayoutDate(input.now).toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
          detail: `Statements run on the ${PAYOUT_DAY_OF_MONTH}${ordinal(PAYOUT_DAY_OF_MONTH)} for the month before.`,
        }
      : {
          label: "Nothing due",
          detail: "A date appears here as soon as you have earned something unpaid.",
        };

  return {
    currency,
    earned: formatMoney(month.netAmount, currency),
    earnedDetail: sessionsSentence(month.sessionCount, "this month"),
    pending: formatMoney(pendingStatement.netAmount, currency),
    pendingDetail: since
      ? `Since your last payout closed on ${since.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}.`
      : sessionsSentence(pendingStatement.sessionCount, "not yet paid out"),
    next: next.label,
    nextDetail: next.detail,
    settledThrough: since,
  };
}

function sessionsSentence(count: number, tail: string): string {
  if (count === 0) return `Nothing ${tail} yet.`;
  return `${count} payment${count === 1 ? "" : "s"} ${tail}, after commission.`;
}

function ordinal(day: number): string {
  if (day % 100 >= 11 && day % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][day % 10] ?? "th";
}
