import { commissionFor, type CommissionBreakdown, type CommissionRuleInput } from "@/lib/money/commission";
import { add, round, type Money } from "@/lib/money/decimal";
import { inPeriod, type PayoutStatement } from "@/lib/money/payout";

/**
 * The tutor's own view of their own money.
 *
 * Pure. No Prisma, no `server-only`, no clock.
 *
 * ## Why this is not just the payout statement again
 *
 * `src/lib/money/payout.ts` answers the ADMIN question — what does this tutor
 * get paid for this period. A tutor asks a different one: *why is this row
 * ₹X*, and *where in the pipeline is it*. So a ledger row carries the things a
 * payout line has no reason to carry — the student, the subject, how long the
 * class ran, and which of the four states the money is in — and spans whatever
 * window the tutor is looking at rather than one payout period.
 *
 * ## The one rule everything else serves
 *
 * **The ledger must sum exactly to the payout statement.** Not approximately,
 * not after rounding: exactly. A tutor who adds up their own rows and gets a
 * different number from the statement we sent them has caught us being wrong,
 * and there is no good answer to that conversation.
 *
 * It holds because this file does not do its own commission arithmetic. Each
 * row is `commissionFor(...)` — the same function, with the same context, that
 * `buildPayout` calls — and every total is the sum of the rows rather than a
 * second calculation over the raw amounts. Two independent calculations of one
 * figure is the bug, and the only reliable fix is to have one calculation.
 *
 * ## Decimal only
 *
 * Every amount in and out is a `Prisma.Decimal` via `src/lib/money/decimal.ts`.
 * No `Number()`, no `parseFloat`, no `+`, no `toFixed()` arithmetic. In
 * IEEE-754 `0.1 + 0.2` is `0.30000000000000004`; a ledger built on that drifts
 * by fractions of a paisa per row, and the first person to notice is whoever
 * reconciles against a bank statement months later. `__tests__/earnings-ledger.test.ts`
 * scans this file for the patterns that would reintroduce it.
 */

/** Where a row's money has got to. In order: a row only ever moves rightwards. */
export const LEDGER_STATES = ["pending", "approved", "in-payout", "paid"] as const;

export type LedgerState = (typeof LEDGER_STATES)[number];

export const LEDGER_STATE_LABELS: Record<LedgerState, string> = {
  pending: "Pending",
  approved: "Approved",
  "in-payout": "In payout",
  paid: "Paid",
};

export function isLedgerState(value: unknown): value is LedgerState {
  return typeof value === "string" && (LEDGER_STATES as readonly string[]).includes(value);
}

/**
 * The state of one earning, from the facts around it.
 *
 * A row attached to a payout takes the PAYOUT'S state, because once a
 * statement exists the statement is the truth about that money. A failed or
 * cancelled payout drops back — the work is still owed, and leaving it reading
 * "in payout" after the transfer bounced is how a tutor stops chasing a
 * payment that is never coming.
 */
export function earningState(input: {
  approved?: boolean | null;
  /** `Payout.status`: draft | approved | paid | failed | cancelled. */
  payoutStatus?: string | null;
}): LedgerState {
  const payout = (input.payoutStatus ?? "").trim().toLowerCase();
  if (payout === "paid") return "paid";
  if (payout === "draft" || payout === "approved") return "in-payout";
  return input.approved === true ? "approved" : "pending";
}

export type TutorEarning = {
  /**
   * The id the payout run gives the same line: a `Payment` id, or a package
   * delivery's ledger group id. `reconcileWithPayout` matches rows to statement
   * lines on it, and a dispute resolves it back to the class.
   */
  id: string;
  /** The moment it was earned. Commission is resolved AS OF this date. */
  earnedAt: Date;
  studentId: string;
  studentName: string;
  /**
   * A REAL subject, or nothing.
   *
   * The only field a `subject`-scoped commission rule resolves against, which
   * is why free text must not be put here — see `label`.
   */
  subject?: string | null;
  /**
   * Display-only text for a row that has no subject: a `Payment`'s note, say.
   *
   * Separate from `subject` because `ruleApplies` matches a subject-scoped
   * rule case-insensitively and whitespace-tolerantly, so a note reading
   * "Physics" used to price the tutor's own row off a rule the admin payout
   * run — which passes `subject: null` for that identical `Payment` — never
   * saw. The two surfaces then quoted different commission on the same money,
   * and the tutor's own page was the one that was wrong. Anything that is not
   * a subject goes here, where pricing cannot reach it.
   */
  label?: string | null;
  durationMinutes: number;
  /** What the student paid for it. */
  gross: Money | number | string;
  citySlug?: string | null;
  /** tuition | package */
  appliesTo?: string;
  /** Anything unrecognised reads as `pending` — see `normaliseState`. */
  state?: LedgerState | string | null;
  payoutId?: string | null;
  /** Display-only: what this money paid for ("Pays for Physics on 3 Dec"). */
  covers?: string | null;
  /** The class started this many minutes late (Studio join). Shown as "under review"; never re-prices. */
  lateStartMinutes?: number | null;
};

export type LedgerRow = CommissionBreakdown & {
  id: string;
  earnedAt: Date;
  studentId: string;
  studentName: string;
  /** What the row was for: its real `subject`, else its display-only `label`. */
  subject: string | null;
  durationMinutes: number;
  state: LedgerState;
  payoutId: string | null;
  covers?: string | null;
  lateStartMinutes?: number | null;
};

export type LedgerTotals = {
  sessions: number;
  gross: Money;
  commission: Money;
  net: Money;
};

export type EarningsLedger = {
  tutorId: string;
  currency: string;
  rows: LedgerRow[];
  totals: LedgerTotals;
  /** The same totals split by state — the four figures the pay strip shows. */
  byState: Record<LedgerState, LedgerTotals>;
};

/**
 * An unknown state reads as `pending`.
 *
 * The conservative direction, and deliberately so: telling a tutor money is
 * `paid` when we do not know is a promise we may not have kept, while telling
 * them it is `pending` when it has in fact been paid is a question they ask and
 * we answer. Being wrong in the recoverable direction is the whole choice here.
 */
function normaliseState(value: unknown): LedgerState {
  return isLedgerState(value) ? value : "pending";
}

function sumRows(rows: readonly LedgerRow[]): LedgerTotals {
  return {
    sessions: rows.length,
    // The sum of the ROWS, never a separate pass over the raw earnings. Two
    // calculations of one number is how a statement comes to disagree with its
    // own lines.
    gross: round(add(...rows.map((row) => row.gross))),
    commission: round(add(...rows.map((row) => row.commission))),
    net: round(add(...rows.map((row) => row.net))),
  };
}

/**
 * Build the tutor's ledger.
 *
 * Commission is resolved PER ROW, as of the date that row was earned — not as
 * of today. A rate change on the 15th must not retroactively re-price the first
 * half of the month, and resolving once for the whole ledger is exactly that
 * bug. `buildPayout` makes the same choice for the same reason, which is also
 * why the two agree.
 */
export function buildEarningsLedger(input: {
  tutorId: string;
  earnings: readonly TutorEarning[];
  rules: readonly CommissionRuleInput[];
  currency?: string;
}): EarningsLedger {
  const rows: LedgerRow[] = input.earnings.map((earning) => {
    const breakdown = commissionFor(earning.gross, input.rules, {
      tutorId: input.tutorId,
      citySlug: earning.citySlug,
      subject: earning.subject,
      appliesTo: earning.appliesTo,
      on: earning.earnedAt,
    });

    return {
      ...breakdown,
      id: earning.id,
      earnedAt: earning.earnedAt,
      studentId: earning.studentId,
      studentName: earning.studentName,
      // `label` lands in the same cell the subject does, so the earnings table
      // keeps reading one field — but it is merged HERE, after pricing, and
      // never above. The commission context gets `earning.subject` alone.
      subject: earning.subject ?? earning.label ?? null,
      durationMinutes: earning.durationMinutes,
      state: normaliseState(earning.state),
      payoutId: earning.payoutId ?? null,
      covers: earning.covers ?? null,
      lateStartMinutes: earning.lateStartMinutes ?? null,
    };
  });

  // Newest first: a tutor opens this to check the class they just taught, not
  // the one they taught in March. The payout statement sorts the other way, on
  // purpose — it is read like a bank statement.
  rows.sort((a, b) => b.earnedAt.getTime() - a.earnedAt.getTime() || a.id.localeCompare(b.id));

  const byState = {} as Record<LedgerState, LedgerTotals>;
  for (const state of LEDGER_STATES) {
    byState[state] = sumRows(rows.filter((row) => row.state === state));
  }

  return {
    tutorId: input.tutorId,
    currency: input.currency ?? "INR",
    rows,
    totals: sumRows(rows),
    byState,
  };
}

/** The rows inside a period — start inclusive, end exclusive, as `inPeriod` says. */
export function rowsInPeriod(
  ledger: EarningsLedger,
  periodStart: Date,
  periodEnd: Date,
): LedgerRow[] {
  return ledger.rows.filter((row) => inPeriod(row.earnedAt, periodStart, periodEnd));
}

/**
 * Does the ledger agree with the statement we sent?
 *
 * The check the plan's "sums exactly to the payout statement" asks for, in a
 * form a surface can act on: a list of problems rather than a boolean, so a
 * disputes screen can say WHICH session disagrees instead of refusing to
 * render.
 *
 * It compares row by row as well as in total. Two sets of rows can sum to the
 * same figure while disagreeing about every line in them, and a total that
 * matches by luck is worse than one that does not match at all, because nobody
 * goes looking.
 */
export function reconcileWithPayout(ledger: EarningsLedger, statement: PayoutStatement): string[] {
  const problems: string[] = [];

  if (ledger.tutorId !== statement.tutorId) {
    problems.push(`This statement belongs to ${statement.tutorId}, not ${ledger.tutorId}.`);
    return problems;
  }

  const mine = rowsInPeriod(ledger, statement.periodStart, statement.periodEnd);
  const byId = new Map(mine.map((row) => [row.id, row]));

  for (const line of statement.lines) {
    const row = byId.get(line.id);
    if (!row) {
      problems.push(`The statement pays for ${line.id}, which is not in the ledger.`);
      continue;
    }
    byId.delete(line.id);
    if (!row.gross.equals(line.gross)) {
      problems.push(`${line.id}: ledger gross ${row.gross.toFixed(2)} ≠ statement ${line.gross.toFixed(2)}.`);
    }
    if (!row.commission.equals(line.commission)) {
      problems.push(
        `${line.id}: ledger commission ${row.commission.toFixed(2)} ≠ statement ${line.commission.toFixed(2)}.`,
      );
    }
    if (!row.net.equals(line.net)) {
      problems.push(`${line.id}: ledger net ${row.net.toFixed(2)} ≠ statement ${line.net.toFixed(2)}.`);
    }
  }

  for (const row of byId.values()) {
    problems.push(`${row.id} is in the ledger for this period but not on the statement.`);
  }

  const totals = sumRows(mine);
  if (!totals.gross.equals(statement.grossAmount)) {
    problems.push(
      `Ledger gross ${totals.gross.toFixed(2)} does not sum to the statement's ${statement.grossAmount.toFixed(2)}.`,
    );
  }
  if (!totals.commission.equals(statement.commission)) {
    problems.push(
      `Ledger commission ${totals.commission.toFixed(2)} does not sum to the statement's ${statement.commission.toFixed(2)}.`,
    );
  }
  if (!totals.net.equals(statement.netAmount)) {
    problems.push(
      `Ledger net ${totals.net.toFixed(2)} does not sum to the statement's ${statement.netAmount.toFixed(2)}.`,
    );
  }
  if (totals.sessions !== statement.sessionCount) {
    problems.push(
      `Ledger has ${totals.sessions} session${totals.sessions === 1 ? "" : "s"} for this period; the statement says ${statement.sessionCount}.`,
    );
  }

  return problems;
}
