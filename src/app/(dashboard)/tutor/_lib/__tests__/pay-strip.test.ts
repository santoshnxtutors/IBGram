import { describe, expect, it } from "vitest";

import {
  PAYOUT_DAY_OF_MONTH,
  buildPayStrip,
  monthWindow,
  nextPayoutDate,
  settledThrough,
  type StatementRow,
} from "../pay-strip";
import type { CommissionRuleInput } from "@/lib/money/commission";

/** A flat 20% global rule, in force since before any fixture date. */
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
];

const NOW = new Date(2026, 1, 20, 10, 0, 0); // 20 Feb 2026, local

const earning = (id: string, at: Date, gross: number) => ({ id, earnedAt: at, gross });

const paid = (periodStart: Date, periodEnd: Date, net: string): StatementRow => ({
  periodStart,
  periodEnd,
  netAmount: net,
  currency: "INR",
  status: "paid",
  sessionCount: 2,
  paidAt: periodEnd,
});

describe("monthWindow", () => {
  it("is midnight to midnight, end exclusive", () => {
    const { start, end } = monthWindow(NOW);
    expect(start).toEqual(new Date(2026, 1, 1));
    expect(end).toEqual(new Date(2026, 2, 1));
  });

  it("rolls the year over in December", () => {
    expect(monthWindow(new Date(2026, 11, 31)).end).toEqual(new Date(2027, 0, 1));
  });
});

describe("nextPayoutDate", () => {
  it("is this month's payout day when it has not passed", () => {
    expect(nextPayoutDate(new Date(2026, 1, 3))).toEqual(new Date(2026, 1, PAYOUT_DAY_OF_MONTH));
  });

  it("is TODAY on payout morning, not four weeks away", () => {
    // The regression that matters: a tutor checking on the 7th must not be told
    // to wait until March.
    expect(nextPayoutDate(new Date(2026, 1, PAYOUT_DAY_OF_MONTH, 9, 30))).toEqual(
      new Date(2026, 1, PAYOUT_DAY_OF_MONTH),
    );
  });

  it("rolls to next month once the day has passed", () => {
    expect(nextPayoutDate(new Date(2026, 1, 8))).toEqual(new Date(2026, 2, PAYOUT_DAY_OF_MONTH));
  });

  it("rolls the year over from December", () => {
    expect(nextPayoutDate(new Date(2026, 11, 20))).toEqual(new Date(2027, 0, PAYOUT_DAY_OF_MONTH));
  });
});

describe("settledThrough", () => {
  it("is the latest PAID statement's period end", () => {
    const rows = [
      paid(new Date(2025, 11, 1), new Date(2026, 0, 1), "8000.00"),
      paid(new Date(2026, 0, 1), new Date(2026, 1, 1), "9000.00"),
    ];
    expect(settledThrough(rows)).toEqual(new Date(2026, 1, 1));
  });

  it("ignores an approved statement — the money has not moved", () => {
    const rows: StatementRow[] = [
      { ...paid(new Date(2026, 0, 1), new Date(2026, 1, 1), "9000.00"), status: "approved", paidAt: null },
    ];
    expect(settledThrough(rows)).toBeNull();
  });

  it("is null when nothing has ever been paid", () => {
    expect(settledThrough([])).toBeNull();
  });
});

describe("buildPayStrip", () => {
  it("shows what the tutor KEEPS this month, not what the student paid", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("p1", new Date(2026, 1, 5), 10_000), earning("p2", new Date(2026, 1, 12), 5_000)],
      rules: RULES,
      statements: [],
      now: NOW,
      currency: "INR",
    });
    // 15,000 gross at 20% = 12,000 net. Gross would read ₹15,000.
    expect(strip.earned).toContain("12,000");
    expect(strip.earned).not.toContain("15,000");
  });

  it("leaves last month's payment out of this month's figure", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("jan", new Date(2026, 0, 28), 10_000), earning("feb", new Date(2026, 1, 2), 1_000)],
      rules: RULES,
      statements: [],
      now: NOW,
    });
    expect(strip.earned).toContain("800"); // 1,000 at 20%
    expect(strip.earned).not.toContain("8,800");
  });

  it("does not count an earning that a PAID statement already covered", () => {
    // The double-pay bug: January was paid out on 1 Feb. Its ₹10,000 must not
    // still sit in "pending" waiting to be paid a second time.
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("jan", new Date(2026, 0, 15), 10_000), earning("feb", new Date(2026, 1, 15), 2_000)],
      rules: RULES,
      statements: [paid(new Date(2026, 0, 1), new Date(2026, 1, 1), "8000.00")],
      now: NOW,
    });
    expect(strip.pending).toContain("1,600"); // only February's 2,000 at 20%
    expect(strip.pending).not.toContain("9,600");
    expect(strip.settledThrough).toEqual(new Date(2026, 1, 1));
  });

  it("counts everything as pending when nothing has ever been paid", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("a", new Date(2025, 10, 1), 10_000), earning("b", new Date(2026, 1, 1), 10_000)],
      rules: RULES,
      statements: [],
      now: NOW,
    });
    expect(strip.pending).toContain("16,000");
    expect(strip.settledThrough).toBeNull();
  });

  it("leads with the approved statement's amount rather than a date", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("feb", new Date(2026, 1, 2), 5_000)],
      rules: RULES,
      statements: [
        { ...paid(new Date(2026, 0, 1), new Date(2026, 1, 1), "4000.00"), status: "approved", paidAt: null },
      ],
      now: NOW,
    });
    expect(strip.next).toBe("INR 4000.00");
    expect(strip.nextDetail).toMatch(/on its way to your bank/i);
  });

  /** Approved, and worth nothing: Mark paid refuses it, so nothing is on its way. */
  const nothing = (periodStart: Date, periodEnd: Date): StatementRow => ({
    ...paid(periodStart, periodEnd, "0.00"),
    status: "approved",
    sessionCount: 0,
    paidAt: null,
  });

  it("skips an approved statement with nothing to pay, so a later real one shows", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [],
      rules: RULES,
      statements: [
        nothing(new Date(2025, 11, 1), new Date(2026, 0, 1)),
        { ...paid(new Date(2026, 0, 1), new Date(2026, 1, 1), "4000.00"), status: "approved", paidAt: null },
      ],
      now: NOW,
    });
    expect(strip.next).toBe("INR 4000.00");
  });

  it("never shows a statement with nothing to pay as money on its way", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [],
      rules: RULES,
      statements: [nothing(new Date(2026, 0, 1), new Date(2026, 1, 1))],
      now: NOW,
    });
    expect(strip.next).toBe("Nothing due");
    expect(strip.nextDetail).not.toMatch(/on its way/i);
  });

  it("says plainly that nothing is due rather than printing a date nobody is owed on", () => {
    const strip = buildPayStrip({ tutorId: "t1", earnings: [], rules: RULES, statements: [], now: NOW });
    expect(strip.next).toBe("Nothing due");
    expect(strip.pendingDetail).toMatch(/nothing .* yet/i);
    expect(strip.earnedDetail).toMatch(/nothing .* yet/i);
  });

  it("falls back to the 20% global default when the rule table is empty", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("p", new Date(2026, 1, 5), 1_000)],
      rules: [],
      statements: [],
      now: NOW,
    });
    expect(strip.earned).toContain("800");
  });

  it("applies a tutor-specific rule over the global one", () => {
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("p", new Date(2026, 1, 5), 1_000)],
      rules: [
        ...RULES,
        { ...RULES[0]!, id: "rule_tutor", scope: "tutor", refId: "t1", percentage: 10 },
      ],
      statements: [],
      now: NOW,
    });
    expect(strip.earned).toContain("900");
  });

  it("does no float arithmetic — a third of a rupee stays exact", () => {
    // 33.33% of 100.00 is 33.33, net 66.67. A Number() round-trip gives 66.67000000000001.
    const strip = buildPayStrip({
      tutorId: "t1",
      earnings: [earning("p", new Date(2026, 1, 5), "100.00")],
      rules: [{ ...RULES[0]!, percentage: "33.33" }],
      statements: [],
      now: NOW,
    });
    expect(strip.earned).toBe("₹66.67");
  });
});

describe("the money rule is structural, not a habit", () => {
  it("never reaches for a float helper", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile("src/app/(dashboard)/tutor/_lib/pay-strip.ts", "utf8"),
    );
    for (const banned of ["parseFloat", "parseInt", "Number(", "Math.round(", ".valueOf()"]) {
      expect(source, `pay-strip.ts must not use ${banned}`).not.toContain(banned);
    }
  });
});
