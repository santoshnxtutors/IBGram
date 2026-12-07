import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import type { CommissionRuleInput } from "../commission";
import {
  buildPayout,
  emptyPayout,
  inPeriod,
  isPayable,
  toStoredPayout,
  totalNet,
  verifyPayout,
} from "../payout";

/**
 * A tutor's statement.
 *
 * The spec asks for one thing: "a payout equals the sum of its sessions at the
 * resolved rate, checked against a hand-computed fixture." So the central
 * fixture below is worked out longhand in its comment, and the test asserts
 * the exact rupee figures — not a recomputation of the same arithmetic the
 * implementation does, which would agree with any bug.
 *
 * Two boundaries carry as much risk as the arithmetic:
 *
 *   1. **Period edges.** Start inclusive, end exclusive. If both sides were
 *      inclusive, a session earned at midnight on the 1st appears in two
 *      consecutive statements and the tutor is paid for it twice.
 *   2. **Commission resolved per line, as of the date it was earned.** A rate
 *      change mid-month must not re-price the first half.
 */

const NOV = new Date("2026-11-01T00:00:00Z");
const DEC = new Date("2026-12-01T00:00:00Z");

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

describe("the hand-computed statement", () => {
  /**
   * Four sessions in November for tutor t-1, global rate 20%:
   *
   *   1,500.00 -> commission 300.00, net 1,200.00
   *   1,500.00 -> commission 300.00, net 1,200.00
   *   2,000.00 -> commission 400.00, net 1,600.00
   *     999.99 -> commission 200.00 (19.9998 -> 200.00 at 20%), net 799.99
   *
   * Longhand: 20% of 999.99 = 199.998, which rounds half-up to 200.00.
   *
   *   gross      = 1500 + 1500 + 2000 + 999.99 = 5,999.99
   *   commission =  300 +  300 +  400 +  200.00 = 1,200.00
   *   net        = 1200 + 1200 + 1600 +  799.99 = 4,799.99
   */
  const statement = buildPayout({
    tutorId: "t-1",
    periodStart: NOV,
    periodEnd: DEC,
    rules: [],
    earnings: [
      { id: "s1", earnedAt: new Date("2026-11-03T10:00:00Z"), gross: "1500.00" },
      { id: "s2", earnedAt: new Date("2026-11-10T10:00:00Z"), gross: "1500.00" },
      { id: "s3", earnedAt: new Date("2026-11-17T10:00:00Z"), gross: "2000.00" },
      { id: "s4", earnedAt: new Date("2026-11-24T10:00:00Z"), gross: "999.99" },
    ],
  });

  it("matches the hand calculation to the paisa", () => {
    expect(statement.grossAmount.toFixed(2)).toBe("5999.99");
    expect(statement.commission.toFixed(2)).toBe("1200.00");
    expect(statement.netAmount.toFixed(2)).toBe("4799.99");
    expect(statement.sessionCount).toBe(4);
  });

  it("prices the awkward line exactly as worked out longhand", () => {
    const line = statement.lines.find((l) => l.id === "s4")!;
    expect(line.commission.toFixed(2)).toBe("200.00");
    expect(line.net.toFixed(2)).toBe("799.99");
  });

  it("totals equal the sum of the lines, not a separate calculation", () => {
    // If totals were computed independently, a statement could show lines
    // that do not add up to its own total — the first thing a tutor checks.
    const lineNet = statement.lines.reduce((sum, l) => sum.plus(l.net), new Prisma.Decimal(0));
    expect(lineNet.toFixed(2)).toBe(statement.netAmount.toFixed(2));
    expect(verifyPayout(statement)).toEqual([]);
  });

  it("lists sessions oldest first, like a bank statement", () => {
    expect(statement.lines.map((l) => l.id)).toEqual(["s1", "s2", "s3", "s4"]);
  });
});

describe("period boundaries", () => {
  it("includes the first instant and excludes the last", () => {
    expect(inPeriod(NOV, NOV, DEC)).toBe(true);
    expect(inPeriod(DEC, NOV, DEC)).toBe(false);
    expect(inPeriod(new Date("2026-10-31T23:59:59Z"), NOV, DEC)).toBe(false);
  });

  it("never pays for the same session in two consecutive periods", () => {
    const edge = { id: "edge", earnedAt: DEC, gross: "1000.00" };
    const november = buildPayout({ tutorId: "t-1", periodStart: NOV, periodEnd: DEC, rules: [], earnings: [edge] });
    const december = buildPayout({
      tutorId: "t-1",
      periodStart: DEC,
      periodEnd: new Date("2027-01-01T00:00:00Z"),
      rules: [],
      earnings: [edge],
    });

    expect(november.sessionCount).toBe(0);
    expect(december.sessionCount).toBe(1);
  });

  it("drops earnings outside the period entirely", () => {
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [
        { id: "before", earnedAt: new Date("2026-10-15T10:00:00Z"), gross: 1000 },
        { id: "inside", earnedAt: new Date("2026-11-15T10:00:00Z"), gross: 1000 },
        { id: "after", earnedAt: new Date("2026-12-15T10:00:00Z"), gross: 1000 },
      ],
    });
    expect(statement.lines.map((l) => l.id)).toEqual(["inside"]);
    expect(statement.grossAmount.toFixed(2)).toBe("1000.00");
  });
});

describe("commission resolved per line", () => {
  it("prices each session at the rate in force the day it was earned", () => {
    /**
     * 30% until 15 Nov, 10% after.
     *   10 Nov, 1,000 -> 300.00 commission, 700.00 net
     *   20 Nov, 1,000 -> 100.00 commission, 900.00 net
     * Total commission 400.00, net 1,600.00.
     */
    const rules = [
      rule({ id: "old", priority: 10, percentage: 30, effectiveTo: new Date("2026-11-15T00:00:00Z") }),
      rule({ id: "new", priority: 10, percentage: 10, effectiveFrom: new Date("2026-11-15T00:00:00Z") }),
    ];
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules,
      earnings: [
        { id: "a", earnedAt: new Date("2026-11-10T10:00:00Z"), gross: 1000 },
        { id: "b", earnedAt: new Date("2026-11-20T10:00:00Z"), gross: 1000 },
      ],
    });

    expect(statement.lines.find((l) => l.id === "a")!.commission.toFixed(2)).toBe("300.00");
    expect(statement.lines.find((l) => l.id === "b")!.commission.toFixed(2)).toBe("100.00");
    expect(statement.commission.toFixed(2)).toBe("400.00");
    expect(statement.netAmount.toFixed(2)).toBe("1600.00");
  });

  it("applies a tutor-specific rate over the global one", () => {
    // 12% of 5,000 = 600.00; net 4,400.00.
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [rule({ id: "mine", scope: "tutor", refId: "t-1", priority: 10, percentage: 12 })],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 5000 }],
    });
    expect(statement.commission.toFixed(2)).toBe("600.00");
    expect(statement.netAmount.toFixed(2)).toBe("4400.00");
    expect(statement.lines[0]!.ruleId).toBe("mine");
  });

  it("records which rule priced each line, so a dispute can be answered", () => {
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 1000 }],
    });
    expect(statement.lines[0]!.ruleId).toBeNull();
    expect(statement.lines[0]!.source).toMatch(/no rule matched/);
  });
});

describe("verifying a statement before approving it", () => {
  it("passes a sound statement", () => {
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 1000 }],
    });
    expect(verifyPayout(statement)).toEqual([]);
  });

  it("catches a total that disagrees with its own lines", () => {
    const sound = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 1000 }],
    });
    const tampered = { ...sound, netAmount: new Prisma.Decimal("9999.00") };
    const problems = verifyPayout(tampered);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toMatch(/does not match its lines|not gross minus commission/);
  });

  it("catches a negative net", () => {
    const statement = {
      ...emptyPayout("t-1", NOV, DEC),
      netAmount: new Prisma.Decimal("-5.00"),
    };
    expect(verifyPayout(statement).join(" ")).toMatch(/negative/);
  });

  it("catches a session count that disagrees with the lines", () => {
    const sound = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 1000 }],
    });
    expect(verifyPayout({ ...sound, sessionCount: 7 }).join(" ")).toMatch(/does not match 1 lines/);
  });
});

describe("a tutor with nothing to pay", () => {
  it("produces an empty statement rather than failing", () => {
    const statement = buildPayout({ tutorId: "t-2", periodStart: NOV, periodEnd: DEC, rules: [], earnings: [] });
    expect(statement.sessionCount).toBe(0);
    expect(statement.netAmount.toFixed(2)).toBe("0.00");
    expect(verifyPayout(statement)).toEqual([]);
    expect(isPayable(statement)).toBe(false);
  });

  it("is not payable when everything went to commission", () => {
    const statement = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [rule({ id: "all", percentage: 100 })],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: 1000 }],
    });
    expect(statement.netAmount.toFixed(2)).toBe("0.00");
    expect(isPayable(statement)).toBe(false);
  });
});

describe("storage and totals", () => {
  it("stores amounts as fixed-scale strings, never numbers", () => {
    const stored = toStoredPayout(
      buildPayout({
        tutorId: "t-1",
        periodStart: NOV,
        periodEnd: DEC,
        rules: [],
        earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: "999.99" }],
      }),
    );
    expect(stored.grossAmount).toBe("999.99");
    expect(stored.netAmount).toBe("799.99");
    expect(typeof stored.netAmount).toBe("string");
  });

  it("sums a run exactly", () => {
    // Three statements of 799.99 = 2,399.97. Floats would drift here.
    const one = buildPayout({
      tutorId: "t-1",
      periodStart: NOV,
      periodEnd: DEC,
      rules: [],
      earnings: [{ id: "a", earnedAt: new Date("2026-11-05T10:00:00Z"), gross: "999.99" }],
    });
    expect(totalNet([one, one, one]).toFixed(2)).toBe("2399.97");
  });
});
