import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_COMMISSION_PERCENTAGE,
  commissionFor,
  orderRules,
  resolveCommission,
  ruleApplies,
  splitEarning,
  type CommissionRuleInput,
} from "../commission";

/**
 * The commission ladder.
 *
 * The spec asks for four properties, and each one is a dispute waiting to
 * happen if it is wrong: the ladder resolves correctly, dated effectiveness is
 * honoured, overlapping rules pick one winner, and no rule falls back to the
 * global default.
 *
 * A fifth matters as much and is not in the spec: **resolution is
 * deterministic**. Two equally-ranked rules must not resolve differently on
 * two runs, because that is a tutor billed two ways for identical work with no
 * way to explain the difference.
 *
 * Every expected figure below is worked out by hand in the comment beside it.
 * Recomputing the implementation inside the test would pass whatever the code
 * happened to do.
 */

const JAN = new Date("2026-01-15T10:00:00Z");

function rule(overrides: Partial<CommissionRuleInput> & { id: string }): CommissionRuleInput {
  return {
    scope: "global",
    refId: null,
    percentage: 20,
    flatFee: null,
    appliesTo: "tuition",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
    effectiveTo: null,
    enabled: true,
    ...overrides,
  };
}

describe("the priority ladder", () => {
  it("takes the lowest priority number first", () => {
    const resolved = resolveCommission(
      [
        rule({ id: "loose", priority: 500, percentage: 30 }),
        rule({ id: "tight", priority: 10, percentage: 15 }),
      ],
      { on: JAN },
    );
    expect(resolved.ruleId).toBe("tight");
    expect(resolved.percentage.toString()).toBe("15");
  });

  it("breaks a priority tie on the narrowest scope", () => {
    // A rule written about THIS tutor beats one written about their city.
    const resolved = resolveCommission(
      [
        rule({ id: "city", scope: "city", refId: "gurgaon", priority: 50, percentage: 25 }),
        rule({ id: "tutor", scope: "tutor", refId: "t-1", priority: 50, percentage: 12 }),
      ],
      { tutorId: "t-1", citySlug: "gurgaon", on: JAN },
    );
    expect(resolved.ruleId).toBe("tutor");
  });

  it("orders subject above city and city above global at equal priority", () => {
    const ordered = orderRules([
      rule({ id: "g", scope: "global" }),
      rule({ id: "c", scope: "city", refId: "gurgaon" }),
      rule({ id: "s", scope: "subject", refId: "Physics" }),
      rule({ id: "t", scope: "tutor", refId: "t-1" }),
    ]);
    expect(ordered.map((r) => r.id)).toEqual(["t", "s", "c", "g"]);
  });

  it("resolves identically on repeated runs", () => {
    // Two rules alike in every rankable way. Without the id tie-break this
    // follows whatever order the database returned.
    const rules = [
      rule({ id: "zzz", scope: "city", refId: "gurgaon", priority: 50, percentage: 30 }),
      rule({ id: "aaa", scope: "city", refId: "gurgaon", priority: 50, percentage: 10 }),
    ];
    const first = resolveCommission(rules, { citySlug: "gurgaon", on: JAN }).ruleId;
    const again = resolveCommission([...rules].reverse(), { citySlug: "gurgaon", on: JAN }).ruleId;
    expect(first).toBe("aaa");
    expect(again).toBe("aaa");
  });
});

describe("dated effectiveness", () => {
  it("ignores a rule that has not started", () => {
    const future = rule({ id: "future", effectiveFrom: new Date("2027-01-01T00:00:00Z"), percentage: 5 });
    expect(ruleApplies(future, { on: JAN })).toBe(false);
    expect(resolveCommission([future], { on: JAN }).ruleId).toBeNull();
  });

  it("ignores a rule that has ended", () => {
    const past = rule({ id: "past", effectiveTo: new Date("2025-12-31T00:00:00Z"), percentage: 5 });
    expect(ruleApplies(past, { on: JAN })).toBe(false);
  });

  it("includes the start instant and excludes the end instant", () => {
    // Back-to-back rules must not both claim the same moment — that is the
    // boundary where a month's commission gets charged twice.
    const boundary = new Date("2026-02-01T00:00:00Z");
    const ending = rule({ id: "ending", effectiveTo: boundary });
    const starting = rule({ id: "starting", effectiveFrom: boundary });

    expect(ruleApplies(ending, { on: boundary })).toBe(false);
    expect(ruleApplies(starting, { on: boundary })).toBe(true);
  });

  it("resolves as of the earning date, not today", () => {
    // A rate change on the 15th must not re-price the first half of the month.
    const rules = [
      rule({ id: "old", priority: 10, percentage: 30, effectiveTo: new Date("2026-01-15T00:00:00Z") }),
      rule({ id: "new", priority: 10, percentage: 10, effectiveFrom: new Date("2026-01-15T00:00:00Z") }),
    ];
    expect(resolveCommission(rules, { on: new Date("2026-01-10T00:00:00Z") }).ruleId).toBe("old");
    expect(resolveCommission(rules, { on: new Date("2026-01-20T00:00:00Z") }).ruleId).toBe("new");
  });

  it("ignores a disabled rule however well it ranks", () => {
    const disabled = rule({ id: "off", priority: 1, percentage: 1, enabled: false });
    expect(resolveCommission([disabled], { on: JAN }).ruleId).toBeNull();
  });
});

describe("scope matching", () => {
  it("matches a city rule only for that city", () => {
    const city = rule({ id: "c", scope: "city", refId: "gurgaon" });
    expect(ruleApplies(city, { citySlug: "gurgaon", on: JAN })).toBe(true);
    expect(ruleApplies(city, { citySlug: "mumbai", on: JAN })).toBe(false);
    expect(ruleApplies(city, { on: JAN })).toBe(false);
  });

  it("ignores case and whitespace, because refIds come from forms", () => {
    const city = rule({ id: "c", scope: "city", refId: "Gurgaon" });
    expect(ruleApplies(city, { citySlug: "  gurgaon ", on: JAN })).toBe(true);
  });

  it("never matches an unknown scope", () => {
    // A typo in a migration must not silently become a global rule taking
    // commission off every tutor in the country.
    const broken = rule({ id: "typo", scope: "citys", refId: "gurgaon" });
    expect(ruleApplies(broken, { citySlug: "gurgaon", on: JAN })).toBe(false);
  });

  it("separates tuition from package earnings", () => {
    const packageRule = rule({ id: "p", appliesTo: "package" });
    expect(ruleApplies(packageRule, { appliesTo: "package", on: JAN })).toBe(true);
    expect(ruleApplies(packageRule, { appliesTo: "tuition", on: JAN })).toBe(false);
    // An absent appliesTo on either side means tuition.
    expect(ruleApplies(rule({ id: "t" }), { on: JAN })).toBe(true);
  });
});

describe("the global default", () => {
  it("applies when nothing matches", () => {
    const resolved = resolveCommission([rule({ id: "dubai", scope: "city", refId: "dubai" })], {
      citySlug: "gurgaon",
      on: JAN,
    });
    expect(resolved.ruleId).toBeNull();
    expect(resolved.percentage.toString()).toBe(String(DEFAULT_COMMISSION_PERCENTAGE));
    expect(resolved.source).toMatch(/no rule matched/);
  });

  it("applies when there are no rules at all", () => {
    expect(resolveCommission([], { on: JAN }).percentage.toString()).toBe(
      String(DEFAULT_COMMISSION_PERCENTAGE),
    );
  });
});

describe("splitting an earning", () => {
  it("takes a percentage, hand-checked", () => {
    // 20% of 1,500.00 = 300.00; net 1,200.00.
    const split = commissionFor(1500, [], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("300.00");
    expect(split.net.toFixed(2)).toBe("1200.00");
    expect(split.gross.toFixed(2)).toBe("1500.00");
  });

  it("adds a flat fee on top of the percentage", () => {
    // 15% of 2,000 = 300.00, plus a 50.00 fee = 350.00; net 1,650.00.
    const split = commissionFor(2000, [rule({ id: "r", percentage: 15, flatFee: 50 })], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("350.00");
    expect(split.net.toFixed(2)).toBe("1650.00");
  });

  it("rounds once, at the end", () => {
    // 17.5% of 1,333.33 = 233.33275 -> 233.33, NOT 233.34 from rounding twice.
    const split = commissionFor("1333.33", [rule({ id: "r", percentage: "17.5" })], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("233.33");
    expect(split.net.toFixed(2)).toBe("1100.00");
  });

  it("never lets a flat fee make the net negative", () => {
    // A 500 fee on a 300 session would otherwise produce -200: a statement
    // saying the tutor owes us money for having taught a class.
    const split = commissionFor(300, [rule({ id: "r", percentage: 10, flatFee: 500 })], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("300.00");
    expect(split.net.toFixed(2)).toBe("0.00");
    expect(split.net.isNegative()).toBe(false);
  });

  it("handles a zero earning without dividing by anything", () => {
    const split = commissionFor(0, [], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("0.00");
    expect(split.net.toFixed(2)).toBe("0.00");
  });

  it("handles 100% commission", () => {
    const split = commissionFor(1000, [rule({ id: "r", percentage: 100 })], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("1000.00");
    expect(split.net.toFixed(2)).toBe("0.00");
  });

  it("reports which rule decided, so a statement can explain itself", () => {
    const split = commissionFor(1000, [rule({ id: "tutor-1", scope: "tutor", refId: "t-1", percentage: 12 })], {
      tutorId: "t-1",
      on: JAN,
    });
    expect(split.ruleId).toBe("tutor-1");
    expect(split.source).toBe("tutor rule");
  });
});

describe("no float arithmetic anywhere", () => {
  it("returns Decimals, not numbers", () => {
    const split = commissionFor(1500, [], { on: JAN });
    expect(split.gross).toBeInstanceOf(Prisma.Decimal);
    expect(split.commission).toBeInstanceOf(Prisma.Decimal);
    expect(split.net).toBeInstanceOf(Prisma.Decimal);
  });

  it("is exact where a float would drift", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in IEEE-754. Three sessions at 0.10
    // must total exactly 0.30, and 10% of 0.30 must be exactly 0.03.
    const split = splitEarning("0.30", {
      ruleId: null,
      percentage: new Prisma.Decimal(10),
      flatFee: new Prisma.Decimal(0),
      source: "test",
    });
    expect(split.commission.toFixed(2)).toBe("0.03");
    expect(split.net.toFixed(2)).toBe("0.27");
  });

  it("is exact on a repeating-decimal rate", () => {
    // 33.33% of 999.99 = 333.296667 -> 333.30.
    const split = commissionFor("999.99", [rule({ id: "r", percentage: "33.33" })], { on: JAN });
    expect(split.commission.toFixed(2)).toBe("333.30");
    expect(split.net.toFixed(2)).toBe("666.69");
    // And the two halves still add back to the whole.
    expect(split.commission.plus(split.net).toFixed(2)).toBe("999.99");
  });
});
