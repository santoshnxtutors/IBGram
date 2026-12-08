import { add, round, zero } from "@/lib/money/decimal";
import type { LedgerRow, LedgerTotals } from "@/lib/tutor/earnings-ledger";
import { daysPastDue } from "@/lib/money/insights";
import { DEFAULT_TIMEZONE, inZone } from "@/lib/sessions/timezone";

/**
 * "Month over month, by student and by subject" — teacherplan.md Phase T4.
 *
 * Pure: no Prisma, no clock, no `server-only`, so the roll-ups a tutor reads
 * can be tested against a hand-written fixture rather than a database.
 *
 * Every total here is `add(...)` over `LedgerRow` Decimals. There is no second
 * arithmetic path: a roll-up is the same rows grouped, so the sum of any
 * grouping equals the ledger total by construction rather than by luck. That
 * is the only way "by student" and "by month" can be shown on one page without
 * one of them eventually disagreeing with the other.
 */

export type RollUp = {
  /** Stable grouping key — a month as `2026-03`, else a student or subject id. */
  key: string;
  /** What the row is called on screen. */
  label: string;
  totals: LedgerTotals;
};

/**
 * The month a row belongs to, in the tutor's own zone.
 *
 * NOT `getUTCMonth()`. A class taught at 02:00 IST on 1 March is 20:30 UTC on
 * 28 February, and a tutor whose March earnings are a class short on the 1st
 * is a tutor filing a dispute about a figure that was never wrong. `inZone`
 * is the tested formatter from `src/lib/sessions/timezone.ts`; this takes its
 * `YYYY-MM-DD` and keeps the first seven characters.
 */
export function monthKey(at: Date, zone: string = DEFAULT_TIMEZONE): string {
  return inZone(at, zone).date.slice(0, 7);
}

/** "March 2026" from "2026-03". Returns the key unchanged if it is not one. */
export function monthLabel(key: string): string {
  const at = new Date(`${key}-01T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return key;
  return at.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
}

function sum(rows: readonly LedgerRow[]): LedgerTotals {
  return {
    sessions: rows.length,
    gross: round(add(...rows.map((row) => row.gross))),
    commission: round(add(...rows.map((row) => row.commission))),
    net: round(add(...rows.map((row) => row.net))),
  };
}

/** Zero totals, so an empty grouping renders a row of dashes rather than nothing. */
export function emptyTotals(): LedgerTotals {
  return { sessions: 0, gross: zero(), commission: zero(), net: zero() };
}

/**
 * Group rows and total each group.
 *
 * `by` returns the key and the label together because the label is a property
 * of the row, not of the key: a student id tells you nothing, and looking the
 * name up afterwards means carrying a second map around. The first row of a
 * group supplies the label, so a student who changed their display name
 * mid-period reads as whatever they are called now rather than twice.
 */
export function rollUp(
  rows: readonly LedgerRow[],
  by: (row: LedgerRow) => { key: string; label: string },
  sortBy: "key-desc" | "net-desc" = "net-desc",
): RollUp[] {
  const groups = new Map<string, { label: string; rows: LedgerRow[] }>();

  for (const row of rows) {
    const { key, label } = by(row);
    const group = groups.get(key) ?? { label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const out = [...groups].map(([key, group]) => ({ key, label: group.label, totals: sum(group.rows) }));

  // Deterministic in both modes: ties break on the key, so two renders of the
  // same data cannot put the same two students in a different order.
  return sortBy === "key-desc"
    ? out.sort((a, b) => b.key.localeCompare(a.key))
    : out.sort((a, b) => b.totals.net.comparedTo(a.totals.net) || a.key.localeCompare(b.key));
}

/** The three groupings Phase T4 names, from one pass each. */
export function earningsHistory(rows: readonly LedgerRow[], zone: string = DEFAULT_TIMEZONE) {
  return {
    byMonth: rollUp(rows, (row) => ({ key: monthKey(row.earnedAt, zone), label: monthLabel(monthKey(row.earnedAt, zone)) }), "key-desc"),
    byStudent: rollUp(rows, (row) => ({ key: row.studentId || row.studentName, label: row.studentName })),
    // A row with no subject is its own group and says so, rather than being
    // dropped: the money is real whether or not we recorded what was taught.
    bySubject: rollUp(rows, (row) => ({ key: row.subject ?? "—", label: row.subject ?? "Not recorded" })),
  };
}

/** One bill a student was sent: an invoice, with the date it fell due and the date it was paid. */
export type Billed = { studentId: string | null; studentName: string; dueAt: Date | null; paidAt: Date | null };

export type Reliability = { key: string; label: string; onTime: number; counted: number; percent: number };

/**
 * The collection-reliability track: of what was billed, how much was paid by
 * the day it fell due — overall, and per student.
 *
 * Counted: every paid bill, and every unpaid one a full day past its due date
 * (the same rule as the console's ageing, so a bill is never "late" here and
 * "current" there). Not counted: a bill not yet due, or an unpaid one with no
 * due date — nothing can be late against no deadline. A bill paid with no due
 * date was paid as it was raised (checkout), which is on time.
 */
export function collectionReliability(
  bills: readonly Billed[],
  now: Date,
): { overall: Reliability | null; byStudent: Reliability[] } {
  const overall = { key: "all", label: "All students", onTime: 0, counted: 0 };
  const groups = new Map<string, typeof overall>();

  for (const bill of bills) {
    const late = bill.dueAt !== null && daysPastDue(bill.dueAt, bill.paidAt ?? now) >= 1;
    if (!bill.paidAt && !late) continue;
    const key = bill.studentId ?? "—";
    const group = groups.get(key) ?? { key, label: bill.studentId ? bill.studentName : "Student not recorded", onTime: 0, counted: 0 };
    for (const row of [group, overall]) {
      row.counted += 1;
      if (!late) row.onTime += 1;
    }
    groups.set(key, group);
  }

  // A whole-number percent of a count, rounded half up in integers: this file
  // keeps every rounding call out, so nothing near money can drift to a float.
  const scored = (row: typeof overall): Reliability => ({
    ...row,
    percent: Math.floor((row.onTime * 200 + row.counted) / (row.counted * 2)),
  });
  return {
    overall: overall.counted ? scored(overall) : null,
    // Least reliable first: that is the student worth a word.
    byStudent: [...groups.values()]
      .map(scored)
      .sort((a, b) => a.percent - b.percent || b.counted - a.counted || a.key.localeCompare(b.key)),
  };
}
