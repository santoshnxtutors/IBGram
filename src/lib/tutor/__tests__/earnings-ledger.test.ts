import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { CommissionRuleInput } from "@/lib/money/commission";
import { add, round } from "@/lib/money/decimal";
import { buildPayout } from "@/lib/money/payout";
import {
  buildEarningsLedger,
  earningState,
  reconcileWithPayout,
  rowsInPeriod,
  type TutorEarning,
} from "../earnings-ledger";

/**
 * The tutor's ledger, and the one rule it exists to keep: **it sums exactly to
 * the payout statement.**
 *
 * The central fixture below is worked out longhand in its comment and asserted
 * as exact rupee strings. That is the point — recomputing the same arithmetic
 * the implementation does would agree with any bug in it, including the float
 * bug this whole module is built to prevent.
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

const RULES: CommissionRuleInput[] = [
  rule({ id: "global-20" }),
  // Same priority, narrower scope. Physics is cheaper to run, so it keeps less.
  rule({ id: "physics-15", scope: "subject", refId: "physics", percentage: 15 }),
];

const PERIOD_START = new Date("2026-01-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-02-01T00:00:00.000Z");

/**
 * Hand-computed, to the paisa:
 *
 *   s1  5 Jan  maths    2000.00  × 20%  =  400.00   net 1600.00
 *   s2 12 Jan  physics  1500.00  × 15%  =  225.00   net 1275.00
 *   s3 19 Jan  maths    1333.33  × 20%  =  266.666 → 266.67 (half-up)
 *                                                    net 1066.66
 *   s4  1 Feb  maths    1000.00                     OUTSIDE the period
 *
 *   gross       2000.00 + 1500.00 + 1333.33 = 4833.33
 *   commission   400.00 +  225.00 +  266.67 =  891.67
 *   net         1600.00 + 1275.00 + 1066.66 = 3941.66
 *   check       4833.33 - 891.67            = 3941.66 ✓
 *
 * s3 is in there to make the rounding real. In IEEE-754, 1333.33 × 0.2 is
 * 266.66600000000005 and the three commissions sum to 891.6660000000001 — so a
 * float implementation misses by a paisa on this exact fixture, which is the
 * whole reason it is this exact fixture.
 */
const EARNINGS: TutorEarning[] = [
  {
    id: "s1",
    earnedAt: new Date("2026-01-05T10:00:00.000Z"),
    studentId: "stu-a",
    studentName: "Aarav",
    subject: "maths",
    durationMinutes: 60,
    gross: "2000.00",
    state: "paid",
    payoutId: "pay-1",
  },
  {
    id: "s2",
    earnedAt: new Date("2026-01-12T10:00:00.000Z"),
    studentId: "stu-b",
    studentName: "Bhavna",
    subject: "physics",
    durationMinutes: 90,
    gross: "1500.00",
    state: "in-payout",
    payoutId: "pay-1",
  },
  {
    id: "s3",
    earnedAt: new Date("2026-01-19T10:00:00.000Z"),
    studentId: "stu-a",
    studentName: "Aarav",
    subject: "maths",
    durationMinutes: 60,
    gross: "1333.33",
    state: "approved",
  },
  {
    id: "s4",
    earnedAt: PERIOD_END,
    studentId: "stu-c",
    studentName: "Chirag",
    subject: "maths",
    durationMinutes: 60,
    gross: "1000.00",
    state: "pending",
  },
];

const ledger = () =>
  buildEarningsLedger({ tutorId: "tutor-1", earnings: EARNINGS, rules: RULES });

const statement = () =>
  buildPayout({
    tutorId: "tutor-1",
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    earnings: EARNINGS.map((e) => ({
      id: e.id,
      earnedAt: e.earnedAt,
      gross: e.gross,
      subject: e.subject,
      citySlug: e.citySlug,
      appliesTo: e.appliesTo,
    })),
    rules: RULES,
  });

describe("the hand-computed fixture", () => {
  it("prices each row exactly", () => {
    const rows = new Map(ledger().rows.map((row) => [row.id, row]));

    expect(rows.get("s1")!.commission.toFixed(2)).toBe("400.00");
    expect(rows.get("s1")!.net.toFixed(2)).toBe("1600.00");

    // The subject rule beat the global one at the same priority, so this row is
    // 15% and not 20%.
    expect(rows.get("s2")!.percentage.toFixed(2)).toBe("15.00");
    expect(rows.get("s2")!.commission.toFixed(2)).toBe("225.00");

    // Half-up, not banker's: 266.666 goes to 266.67, matching every invoice and
    // bank statement in the country.
    expect(rows.get("s3")!.commission.toFixed(2)).toBe("266.67");
    expect(rows.get("s3")!.net.toFixed(2)).toBe("1066.66");
  });

  it("carries the things a payout line has no reason to carry", () => {
    const row = ledger().rows.find((r) => r.id === "s2")!;

    expect(row.studentName).toBe("Bhavna");
    expect(row.subject).toBe("physics");
    expect(row.durationMinutes).toBe(90);
    expect(row.state).toBe("in-payout");
    expect(row.payoutId).toBe("pay-1");
  });

  it("totals the period to the paisa", () => {
    const rows = rowsInPeriod(ledger(), PERIOD_START, PERIOD_END);
    expect(rows).toHaveLength(3);

    expect(round(add(...rows.map((r) => r.gross))).toFixed(2)).toBe("4833.33");
  });

  it("sorts newest first — the class just taught, not the one from March", () => {
    expect(ledger().rows.map((r) => r.id)).toEqual(["s4", "s3", "s2", "s1"]);
  });
});

describe("the ledger sums exactly to the payout statement", () => {
  it("reconciles with no problems at all", () => {
    expect(reconcileWithPayout(ledger(), statement())).toEqual([]);
  });

  it("the statement's own totals are the hand-computed ones", () => {
    const payout = statement();
    expect(payout.grossAmount.toFixed(2)).toBe("4833.33");
    expect(payout.commission.toFixed(2)).toBe("891.67");
    expect(payout.netAmount.toFixed(2)).toBe("3941.66");
    expect(payout.sessionCount).toBe(3);
  });

  it("catches a one-paisa disagreement on a single row", () => {
    const payout = statement();
    const tampered = {
      ...payout,
      lines: payout.lines.map((line) =>
        line.id === "s3" ? { ...line, net: line.net.plus("0.01") } : line,
      ),
    };

    const problems = reconcileWithPayout(ledger(), tampered);
    expect(problems.some((p) => p.includes("s3") && p.includes("net"))).toBe(true);
  });

  it("catches a session the statement pays for that the ledger does not have", () => {
    const payout = statement();
    const tampered = {
      ...payout,
      lines: [...payout.lines, { ...payout.lines[0]!, id: "ghost" }],
    };

    expect(reconcileWithPayout(ledger(), tampered)).toContain(
      "The statement pays for ghost, which is not in the ledger.",
    );
  });

  it("catches a session in the ledger the statement skipped", () => {
    const payout = statement();
    const tampered = {
      ...payout,
      lines: payout.lines.filter((line) => line.id !== "s2"),
    };

    const problems = reconcileWithPayout(ledger(), tampered);
    expect(problems.some((p) => p.startsWith("s2 is in the ledger"))).toBe(true);
  });

  it("refuses to compare another tutor's statement", () => {
    const problems = reconcileWithPayout(ledger(), { ...statement(), tutorId: "tutor-2" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("belongs to tutor-2");
  });

  it("leaves the 1 February session out of January", () => {
    // Start inclusive, end EXCLUSIVE. Both inclusive and a session earned at
    // midnight on the 1st is paid for twice, in two consecutive statements.
    expect(ledger().rows.map((r) => r.id)).toContain("s4");
    expect(rowsInPeriod(ledger(), PERIOD_START, PERIOD_END).map((r) => r.id)).not.toContain("s4");
    expect(reconcileWithPayout(ledger(), statement())).toEqual([]);
  });
});

describe("states", () => {
  it("splits the totals four ways", () => {
    const { byState } = ledger();

    expect(byState.paid.sessions).toBe(1);
    expect(byState.paid.net.toFixed(2)).toBe("1600.00");
    expect(byState["in-payout"].net.toFixed(2)).toBe("1275.00");
    expect(byState.approved.net.toFixed(2)).toBe("1066.66");
    expect(byState.pending.net.toFixed(2)).toBe("800.00");
  });

  it("reads an unrecognised state as pending, never as paid", () => {
    const odd = buildEarningsLedger({
      tutorId: "tutor-1",
      earnings: [{ ...EARNINGS[0]!, state: "settled-ish" }],
      rules: RULES,
    });

    // The recoverable direction. Telling a tutor money is paid when we do not
    // know is a promise we may not have kept.
    expect(odd.rows[0]!.state).toBe("pending");
  });

  it("derives the state from the payout it is attached to", () => {
    expect(earningState({ payoutStatus: "paid" })).toBe("paid");
    expect(earningState({ payoutStatus: "draft" })).toBe("in-payout");
    expect(earningState({ payoutStatus: "approved" })).toBe("in-payout");
    expect(earningState({ approved: true })).toBe("approved");
    expect(earningState({})).toBe("pending");
  });

  it("drops a failed payout back out of 'in payout'", () => {
    // Leaving it reading "in payout" after the transfer bounced is how a tutor
    // stops chasing a payment that is never coming.
    expect(earningState({ payoutStatus: "failed", approved: true })).toBe("approved");
    expect(earningState({ payoutStatus: "cancelled" })).toBe("pending");
  });
});


describe("Decimal only", () => {
  /**
   * A structural guard, like `src/lib/money/__tests__/no-float-money.test.ts`.
   *
   * The float bug cannot be caught by an ordinary test: every assertion still
   * passes while the drift accumulates a fraction of a paisa at a time. So the
   * source is read and the four ways a float gets into this file are banned
   * outright.
   */
  const SOURCE = readFileSync(
    path.join(process.cwd(), "src/lib/tutor/earnings-ledger.ts"),
    "utf8",
  );

  const code = SOURCE.split("\n").filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*");
  });

  it("reads its own source, so the scan cannot pass vacuously", () => {
    expect(SOURCE).toContain("buildEarningsLedger");
    expect(code.length).toBeGreaterThan(50);
  });

  it.each(["parseFloat", "parseInt", "Number(", "Math.round(", "valueOf()"])(
    "never uses %s",
    (pattern) => {
      expect(code.filter((line) => line.includes(pattern))).toEqual([]);
    },
  );

  it("goes through the money module for every amount", () => {
    expect(SOURCE).toContain('from "@/lib/money/decimal"');
    expect(SOURCE).toContain('from "@/lib/money/commission"');
  });
});
