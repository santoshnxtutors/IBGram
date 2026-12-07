import {
  commissionFor,
  type CommissionRuleInput,
  type CommissionBreakdown,
} from "./commission";
import { add, round, toMoney, zero, type Money } from "./decimal";

/**
 * What a tutor is owed for a period.
 *
 * Pure. A payout statement has to be re-derivable from its inputs, because the
 * first thing a tutor does with a figure they disagree with is ask how it was
 * reached — and "the database says so" is not an answer. So this returns every
 * line with the rate and the rule that governed it, and the total is the sum
 * of those lines rather than a separately computed number that could drift.
 */

export type EarningLine = {
  /** Session, demo or package-delivery id — whatever was earned from. */
  id: string;
  /** The moment it was earned. Commission is resolved AS OF this date. */
  earnedAt: Date;
  /** What the student paid for it. */
  gross: Money | number | string;
  subject?: string | null;
  citySlug?: string | null;
  /** tuition | package */
  appliesTo?: string;
};

export type PayoutLine = CommissionBreakdown & {
  id: string;
  earnedAt: Date;
};

export type PayoutStatement = {
  tutorId: string;
  periodStart: Date;
  periodEnd: Date;
  lines: PayoutLine[];
  sessionCount: number;
  grossAmount: Money;
  commission: Money;
  netAmount: Money;
  currency: string;
};

/**
 * Is this earning inside the period?
 *
 * Start inclusive, end EXCLUSIVE. Two consecutive periods written as
 * [1 Nov, 1 Dec) and [1 Dec, 1 Jan) then cannot both claim a session earned at
 * midnight on 1 December — which would pay for it twice.
 */
export function inPeriod(earnedAt: Date, periodStart: Date, periodEnd: Date): boolean {
  const at = earnedAt.getTime();
  return at >= periodStart.getTime() && at < periodEnd.getTime();
}

/**
 * Build a tutor's statement for a period.
 *
 * Commission is resolved per line, as of the date that line was earned — not
 * as of today. A rate change on the 15th must not retroactively re-price the
 * first half of the month, and resolving once for the whole statement is
 * exactly that bug.
 */
export function buildPayout(input: {
  tutorId: string;
  periodStart: Date;
  periodEnd: Date;
  earnings: readonly EarningLine[];
  rules: readonly CommissionRuleInput[];
  currency?: string;
}): PayoutStatement {
  const lines: PayoutLine[] = [];

  for (const earning of input.earnings) {
    if (!inPeriod(earning.earnedAt, input.periodStart, input.periodEnd)) continue;

    const breakdown = commissionFor(earning.gross, input.rules, {
      tutorId: input.tutorId,
      citySlug: earning.citySlug,
      subject: earning.subject,
      appliesTo: earning.appliesTo,
      on: earning.earnedAt,
    });

    lines.push({ ...breakdown, id: earning.id, earnedAt: earning.earnedAt });
  }

  // Oldest first: a statement is read like a bank statement.
  lines.sort((a, b) => a.earnedAt.getTime() - b.earnedAt.getTime() || a.id.localeCompare(b.id));

  // Totals are the SUM OF THE LINES, never a separate calculation over the
  // raw earnings. If they were computed independently the statement could
  // show lines that do not add up to its own total.
  const grossAmount = round(add(...lines.map((line) => line.gross)));
  const commission = round(add(...lines.map((line) => line.commission)));
  const netAmount = round(add(...lines.map((line) => line.net)));

  return {
    tutorId: input.tutorId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    lines,
    sessionCount: lines.length,
    grossAmount,
    commission,
    netAmount,
    currency: input.currency ?? "INR",
  };
}

/**
 * Does this statement add up?
 *
 * The check a reviewer runs before approving: gross minus commission must
 * equal net, and each must equal the sum of its own column. Returned as a list
 * of problems rather than a boolean so an approvals screen can say what is
 * wrong rather than just refusing.
 */
export function verifyPayout(statement: PayoutStatement): string[] {
  const problems: string[] = [];

  const lineGross = round(add(...statement.lines.map((line) => line.gross)));
  const lineCommission = round(add(...statement.lines.map((line) => line.commission)));
  const lineNet = round(add(...statement.lines.map((line) => line.net)));

  if (!lineGross.equals(statement.grossAmount)) {
    problems.push(`Gross ${statement.grossAmount.toFixed(2)} does not match its lines (${lineGross.toFixed(2)}).`);
  }
  if (!lineCommission.equals(statement.commission)) {
    problems.push(
      `Commission ${statement.commission.toFixed(2)} does not match its lines (${lineCommission.toFixed(2)}).`,
    );
  }
  if (!lineNet.equals(statement.netAmount)) {
    problems.push(`Net ${statement.netAmount.toFixed(2)} does not match its lines (${lineNet.toFixed(2)}).`);
  }

  const derivedNet = round(statement.grossAmount.minus(statement.commission));
  if (!derivedNet.equals(statement.netAmount)) {
    problems.push(
      `Net ${statement.netAmount.toFixed(2)} is not gross minus commission (${derivedNet.toFixed(2)}).`,
    );
  }

  if (statement.netAmount.isNegative()) {
    problems.push("Net is negative — a tutor cannot owe money for having taught.");
  }

  if (statement.sessionCount !== statement.lines.length) {
    problems.push(`Session count ${statement.sessionCount} does not match ${statement.lines.length} lines.`);
  }

  return problems;
}

/**
 * A payout of nothing.
 *
 * Returned for a tutor with no earnings in the period rather than refusing:
 * "you earned nothing this month" is a legitimate statement, and the run that
 * generates them should not fall over on an inactive tutor.
 */
export function emptyPayout(tutorId: string, periodStart: Date, periodEnd: Date, currency = "INR"): PayoutStatement {
  return {
    tutorId,
    periodStart,
    periodEnd,
    lines: [],
    sessionCount: 0,
    grossAmount: zero(),
    commission: zero(),
    netAmount: zero(),
    currency,
  };
}

/** The values a Payout row wants, as fixed-scale strings. */
export function toStoredPayout(statement: PayoutStatement) {
  return {
    tutorId: statement.tutorId,
    periodStart: statement.periodStart,
    periodEnd: statement.periodEnd,
    grossAmount: statement.grossAmount.toFixed(2),
    commission: statement.commission.toFixed(2),
    netAmount: statement.netAmount.toFixed(2),
    currency: statement.currency,
    sessionCount: statement.sessionCount,
  };
}

/** Total net across many statements — for the run summary. */
export function totalNet(statements: readonly PayoutStatement[]): Money {
  return round(add(...statements.map((statement) => statement.netAmount)));
}

/** Narrowing helper so a caller can skip writing empty statements. */
export function isPayable(statement: PayoutStatement): boolean {
  return statement.sessionCount > 0 && statement.netAmount.greaterThan(toMoney(0));
}
