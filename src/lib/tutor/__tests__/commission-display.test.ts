import { describe, expect, it } from "vitest";

import {
  commissionFor,
  type CommissionContext,
  type CommissionRuleInput,
} from "@/lib/money/commission";
import { toMoney } from "@/lib/money/decimal";
import { commissionDisplayFor, displayCommission, rateChange, rateChangeBetween } from "../commission-display";

/**
 * The rate shown to the tutor is the rate the engine applied.
 *
 * Every case below asserts the display against `commissionFor` — the same
 * function the payout and the session ledger go through — rather than against
 * a number typed into the test. A test that hardcoded "20%" would still pass if
 * the display resolved a different rule from the one that priced the row, which
 * is the exact failure this file exists to prevent.
 */

function rule(overrides: Partial<CommissionRuleInput> & { id: string }): CommissionRuleInput {
  return {
    scope: "global",
    refId: null,
    percentage: 20,
    flatFee: null,
    appliesTo: "tuition",
    priority: 10,
    effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    ...overrides,
  };
}

const ON = new Date("2026-01-15T00:00:00.000Z");

const context = (overrides: Partial<CommissionContext> = {}): CommissionContext => ({
  tutorId: "tutor-1",
  citySlug: "gurgaon",
  subject: "physics",
  on: ON,
  ...overrides,
});

/** One per way the ladder can resolve. The display must agree with all of them. */
const CASES: Array<{ name: string; rules: CommissionRuleInput[]; context: CommissionContext; expectRule: string | null }> = [
  {
    name: "nothing matches — the global default",
    rules: [],
    context: context(),
    expectRule: null,
  },
  {
    name: "a global rule",
    rules: [rule({ id: "g" })],
    context: context(),
    expectRule: "g",
  },
  {
    name: "lower priority number wins over a narrower scope",
    rules: [rule({ id: "cheap-global", priority: 1, percentage: 10 }), rule({ id: "tutor-rule", scope: "tutor", refId: "tutor-1", priority: 5, percentage: 30 })],
    context: context(),
    expectRule: "cheap-global",
  },
  {
    name: "at equal priority the narrowest scope wins: tutor over subject",
    rules: [
      rule({ id: "subject-rule", scope: "subject", refId: "physics", percentage: 15 }),
      rule({ id: "tutor-rule", scope: "tutor", refId: "tutor-1", percentage: 12 }),
    ],
    context: context(),
    expectRule: "tutor-rule",
  },
  {
    name: "subject over city",
    rules: [
      rule({ id: "city-rule", scope: "city", refId: "gurgaon", percentage: 25 }),
      rule({ id: "subject-rule", scope: "subject", refId: "physics", percentage: 15 }),
    ],
    context: context(),
    expectRule: "subject-rule",
  },
  {
    name: "city over global",
    rules: [rule({ id: "g" }), rule({ id: "city-rule", scope: "city", refId: "gurgaon", percentage: 25 })],
    context: context(),
    expectRule: "city-rule",
  },
  {
    name: "at equal priority and scope, the most recently effective wins",
    rules: [
      rule({ id: "old", percentage: 20, effectiveFrom: new Date("2025-01-01T00:00:00.000Z") }),
      rule({ id: "new", percentage: 18, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
    ],
    context: context(),
    expectRule: "new",
  },
  {
    name: "a rule that has not started yet is skipped",
    rules: [rule({ id: "future", percentage: 5, effectiveFrom: new Date("2026-06-01T00:00:00.000Z") }), rule({ id: "g" })],
    context: context(),
    expectRule: "g",
  },
  {
    name: "a rule that has expired is skipped",
    rules: [rule({ id: "expired", percentage: 5, effectiveTo: new Date("2026-01-01T00:00:00.000Z") }), rule({ id: "g" })],
    context: context(),
    expectRule: "g",
  },
  {
    name: "a disabled rule is skipped",
    rules: [rule({ id: "off", percentage: 5, priority: 1, enabled: false }), rule({ id: "g" })],
    context: context(),
    expectRule: "g",
  },
  {
    name: "a package rule does not price a tuition session",
    rules: [rule({ id: "pkg", appliesTo: "package", priority: 1, percentage: 5 }), rule({ id: "g" })],
    context: context({ appliesTo: "tuition" }),
    expectRule: "g",
  },
  {
    name: "another tutor's rule does not apply",
    rules: [rule({ id: "someone-else", scope: "tutor", refId: "tutor-9", priority: 1, percentage: 5 }), rule({ id: "g" })],
    context: context(),
    expectRule: "g",
  },
  {
    name: "a flat fee on top of a percentage",
    rules: [rule({ id: "flat", percentage: 10, flatFee: "50.00" })],
    context: context(),
    expectRule: "flat",
  },
];

describe("the rate shown is the rate applied", () => {
  it.each(CASES)("$name", ({ rules, context: ctx, expectRule }) => {
    const engine = commissionFor("2000.00", rules, ctx);
    const shown = commissionDisplayFor("2000.00", rules, ctx);

    expect(shown.ruleId).toBe(expectRule);
    expect(shown.ruleId).toBe(engine.ruleId);
    expect(shown.percentage.equals(engine.percentage)).toBe(true);
    expect(shown.flatFee.equals(engine.flatFee)).toBe(true);
    expect(shown.commission.equals(engine.commission)).toBe(true);
    // `net`, as the engine names it — not a second field called tutorEarning
    // that could be computed differently.
    expect(shown.net.equals(engine.net)).toBe(true);
    expect(shown.source).toBe(engine.source);
  });

  it("renders the percentage the engine resolved, not a rounded-off one", () => {
    const rules = [rule({ id: "odd", percentage: "17.5" })];
    const shown = commissionDisplayFor("2000.00", rules, context());

    expect(shown.rate).toBe("17.5%");
    expect(shown.commission.toFixed(2)).toBe("350.00");
  });

  it("writes a flat fee into the rate rather than hiding it in the total", () => {
    const rules = [rule({ id: "flat", percentage: 10, flatFee: "50.00" })];
    const shown = commissionDisplayFor("2000.00", rules, context());

    expect(shown.rate).toMatch(/^10% \+ .*50\.00$/);
    // 10% of 2000 is 200, plus the 50 fee.
    expect(shown.commission.toFixed(2)).toBe("250.00");
    expect(shown.net.toFixed(2)).toBe("1750.00");
  });

  it("shows 0% as 0%, not as a blank cell", () => {
    const rules = [rule({ id: "free", percentage: 0 })];
    const shown = commissionDisplayFor("2000.00", rules, context());

    expect(shown.rate).toBe("0%");
    expect(shown.net.toFixed(2)).toBe("2000.00");
  });

  it("falls back to the stated global default when nothing matches", () => {
    const shown = commissionDisplayFor("2000.00", [], context());
    expect(shown.rate).toBe("20%");
    expect(shown.source).toContain("no rule matched");
  });
});

describe("displayCommission only renders", () => {
  it("shows the breakdown's own percentage rather than recomputing one", () => {
    // A breakdown the engine could never produce: the percentage and the
    // commission disagree. If the display re-derived the rate from gross and
    // commission it would print 40%, and the day a rule changes mid-period the
    // tutor would be shown a rate that never priced anything.
    const shown = displayCommission({
      gross: toMoney("1000.00"),
      commission: toMoney("400.00"),
      net: toMoney("600.00"),
      percentage: toMoney("22"),
      flatFee: toMoney("0"),
      ruleId: "r1",
      source: "tutor rule",
    });

    expect(shown.rate).toBe("22%");
    expect(shown.explanation).toContain("tutor rule");
  });

  it("explains itself in one sentence a tutor can read", () => {
    const shown = commissionDisplayFor("2000.00", [rule({ id: "g" })], context());
    expect(shown.explanation).toMatch(/^IB Gram keeps 20% of .*You keep .*Rate from the global rule\.$/);
  });
});

describe("rateChange", () => {
  const at = (percentage: number | string, flatFee: string | null = null) =>
    commissionDisplayFor("1000.00", [rule({ id: "r", percentage, flatFee })], context());

  it("says nothing when the rate did not move", () => {
    expect(rateChange(at(20), at(20))).toBeNull();
  });

  it("names the direction and both rates", () => {
    const change = rateChange(at(20), at(25));
    expect(change).not.toBeNull();
    expect(change!.direction).toBe("up");
    expect(change!.from).toBe("20%");
    expect(change!.to).toBe("25%");
    expect(change!.sentence).toContain("went up");
  });

  it("notices a flat fee appearing at the same percentage", () => {
    // The version a tutor notices three months later: the headline rate is
    // unchanged and the deduction is bigger.
    const change = rateChange(at(20), at(20, "50.00"));
    expect(change!.direction).toBe("up");
  });

  it("reports a cut as a cut", () => {
    expect(rateChange(at(25), at(20))!.direction).toBe("down");
  });
});

describe("rateChangeBetween — two months of rows, not two figures", () => {
  const priced = (percentage: number, flatFee: string | null = null) =>
    commissionFor("1000.00", [rule({ id: `r-${percentage}-${flatFee}`, percentage, flatFee })], context());

  it("compares the rate the engine applied to each month", () => {
    const change = rateChangeBetween([priced(20), priced(20)], [priced(25), priced(25), priced(25)]);
    expect(change!.from).toBe("20%");
    expect(change!.to).toBe("25%");
    expect(change!.direction).toBe("up");
  });

  it("says nothing when both months were priced the same way", () => {
    expect(rateChangeBetween([priced(20)], [priced(20), priced(20)])).toBeNull();
  });

  it("refuses a month that disagrees with itself", () => {
    // A rule that changed on the 15th: March holds 20% and 25%. There is no
    // single rate to name, and naming either one is wrong about the other
    // half of the lines — so the surface is told nothing rather than told
    // something it would have to retract.
    expect(rateChangeBetween([priced(20)], [priced(20), priced(25)])).toBeNull();
    expect(rateChangeBetween([priced(20), priced(25)], [priced(25)])).toBeNull();
  });

  it("says nothing when there is only one month of rows", () => {
    // The first month a tutor teaches has nothing to be compared against, and
    // a note reading "went up from nothing" is worse than no note.
    expect(rateChangeBetween([], [priced(25)])).toBeNull();
    expect(rateChangeBetween([priced(25)], [])).toBeNull();
  });

  it("catches a flat fee appearing while the headline rate holds", () => {
    // Unanimous within each month, so it is reportable — and the percentage
    // alone would have called this no change at all.
    const change = rateChangeBetween([priced(20)], [priced(20, "50.00"), priced(20, "50.00")]);
    expect(change!.direction).toBe("up");
    expect(change!.to).toContain("50.00");
  });
});
