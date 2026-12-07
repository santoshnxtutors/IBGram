import { describe, expect, it } from "vitest";

import { commissionFor, type CommissionRuleInput } from "@/lib/money/commission";
import { add, round, toMoney } from "@/lib/money/decimal";
import { buildEarningsLedger, type LedgerRow, type TutorEarning } from "@/lib/tutor/earnings-ledger";

import { earningsHistory, monthKey, monthLabel, rollUp } from "../t4-history";

/**
 * The roll-ups on the earnings page.
 *
 * The one property that matters: a grouping is the same rows added up a
 * different way, so EVERY grouping must total to the same figure as the ledger
 * it came from. A page that shows "by student" and "by month" side by side and
 * lets them disagree is a page that generates a support ticket the first time
 * somebody adds up a column.
 */

const RULES: CommissionRuleInput[] = [
  {
    id: "rule_global",
    scope: "global",
    refId: null,
    percentage: 20,
    flatFee: null,
    appliesTo: "tuition",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
    effectiveTo: null,
    enabled: true,
  },
  {
    id: "rule_package",
    scope: "global",
    refId: null,
    // A different rung and a deliberately awkward rate: 17.5% of 1,333.33 is
    // 233.333…, which is where a float would start to drift.
    percentage: "17.5",
    flatFee: null,
    appliesTo: "package",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
    effectiveTo: null,
    enabled: true,
  },
];

function earning(over: Partial<TutorEarning> & Pick<TutorEarning, "id" | "earnedAt" | "gross">): TutorEarning {
  return {
    studentId: "stu_1",
    studentName: "Aarav",
    subject: "Physics HL",
    durationMinutes: 60,
    appliesTo: "tuition",
    ...over,
  };
}

const EARNINGS: TutorEarning[] = [
  earning({ id: "pay_1", earnedAt: new Date("2026-01-09T06:30:00Z"), gross: "1333.33" }),
  earning({ id: "pay_2", earnedAt: new Date("2026-01-20T06:30:00Z"), gross: "2500.00", studentId: "stu_2", studentName: "Meera", subject: "Chemistry SL" }),
  earning({
    id: "sess_a_d_1",
    earnedAt: new Date("2026-02-03T06:30:00Z"),
    gross: "1333.33",
    appliesTo: "package",
    subject: "Physics HL",
  }),
  earning({
    id: "sess_b_d_1",
    earnedAt: new Date("2026-02-28T20:30:00Z"),
    gross: "999.99",
    appliesTo: "package",
    studentId: "stu_2",
    studentName: "Meera",
    subject: null,
  }),
];

function ledgerRows(): LedgerRow[] {
  return buildEarningsLedger({ tutorId: "tut_1", earnings: EARNINGS, rules: RULES }).rows;
}

describe("monthKey", () => {
  it("groups by the tutor's own month, not by UTC", () => {
    // 20:30 UTC on 28 February is 02:00 IST on 1 March. A tutor in Delhi
    // taught that class in March and will look for it in March.
    expect(monthKey(new Date("2026-02-28T20:30:00Z"))).toBe("2026-03");
    expect(monthKey(new Date("2026-02-28T12:00:00Z"))).toBe("2026-02");
  });

  it("follows the zone it is given", () => {
    expect(monthKey(new Date("2026-02-28T20:30:00Z"), "Europe/London")).toBe("2026-02");
  });

  it("labels a key as a month a person would say out loud", () => {
    expect(monthLabel("2026-03")).toBe("March 2026");
    expect(monthLabel("not-a-month")).toBe("not-a-month");
  });
});

describe("rollUp", () => {
  it("totals every group to the same figure as the ledger it came from", () => {
    const rows = ledgerRows();
    const ledgerNet = round(add(...rows.map((row) => row.net)));

    for (const grouping of Object.values(earningsHistory(rows))) {
      const grouped = round(add(...grouping.map((group) => group.totals.net)));
      expect(grouped.toFixed(2)).toBe(ledgerNet.toFixed(2));
      expect(grouping.reduce((count, group) => count + group.totals.sessions, 0)).toBe(rows.length);
    }
  });

  it("matches the commission engine line for line, not just in total", () => {
    const rows = ledgerRows();
    for (const row of rows) {
      const source = EARNINGS.find((item) => item.id === row.id)!;
      const expected = commissionFor(source.gross, RULES, {
        tutorId: "tut_1",
        subject: source.subject,
        appliesTo: source.appliesTo,
        on: source.earnedAt,
      });
      expect(row.commission.toFixed(2)).toBe(expected.commission.toFixed(2));
      expect(row.net.toFixed(2)).toBe(expected.net.toFixed(2));
    }
  });

  it("puts the 28 February class in March, where the tutor taught it", () => {
    const { byMonth } = earningsHistory(ledgerRows());
    expect(byMonth.map((group) => group.key)).toEqual(["2026-03", "2026-02", "2026-01"]);
    expect(byMonth[0]!.totals.sessions).toBe(1);
  });

  it("sorts months newest first and everything else by what the tutor keeps", () => {
    const rows = ledgerRows();
    const { byMonth, byStudent } = earningsHistory(rows);
    expect(byMonth.map((group) => group.key)).toEqual([...byMonth.map((g) => g.key)].sort().reverse());
    for (let index = 1; index < byStudent.length; index += 1) {
      expect(byStudent[index - 1]!.totals.net.greaterThanOrEqualTo(byStudent[index]!.totals.net)).toBe(true);
    }
  });

  it("gives a row with no subject a group of its own rather than dropping it", () => {
    const { bySubject } = earningsHistory(ledgerRows());
    const unnamed = bySubject.find((group) => group.label === "Not recorded");
    expect(unnamed).toBeDefined();
    expect(unnamed!.totals.sessions).toBe(1);
    // And its money is still in the total.
    expect(unnamed!.totals.gross.toFixed(2)).toBe("999.99");
  });

  it("is deterministic when two groups hold the same amount", () => {
    const rows = ledgerRows();
    const flat = rollUp(rows, () => ({ key: "one", label: "One" }));
    expect(flat).toHaveLength(1);
    expect(flat[0]!.totals.sessions).toBe(rows.length);

    const perRow = rollUp(rows, (row) => ({ key: row.id, label: row.id }));
    expect(rollUp(rows, (row) => ({ key: row.id, label: row.id })).map((g) => g.key)).toEqual(
      perRow.map((g) => g.key),
    );
  });

  it("returns nothing for no rows rather than a group of zero", () => {
    expect(rollUp([], (row) => ({ key: row.id, label: row.id }))).toEqual([]);
    expect(earningsHistory([]).byMonth).toEqual([]);
  });

  it("keeps Decimal arithmetic: a third of a rupee does not drift across groups", () => {
    const thirds: TutorEarning[] = Array.from({ length: 3 }, (_, index) =>
      earning({ id: `pay_${index}`, earnedAt: new Date("2026-01-05T06:00:00Z"), gross: "0.01" }),
    );
    const rows = buildEarningsLedger({ tutorId: "tut_1", earnings: thirds, rules: RULES }).rows;
    const { byMonth } = earningsHistory(rows);
    expect(byMonth[0]!.totals.gross.toFixed(2)).toBe(round(toMoney("0.03")).toFixed(2));
  });
});
