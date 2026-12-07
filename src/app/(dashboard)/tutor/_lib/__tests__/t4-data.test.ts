import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

import type { CommissionRuleInput } from "@/lib/money/commission";
import { toMoney } from "@/lib/money/decimal";
import { buildPayout, type EarningLine } from "@/lib/money/payout";
import { buildEarningsLedger, reconcileWithPayout, type TutorEarning } from "@/lib/tutor/earnings-ledger";

/**
 * `t4-data.ts` reaches Prisma and the session, so both are replaced here. The
 * functions under test are the pure ones it exports — the rules a surface
 * depends on and a reviewer has to be able to check without a database.
 */
const db = {
  tutor: { findFirst: vi.fn() },
  payout: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  ledgerEntry: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  tutorLocation: { findFirst: vi.fn() },
  user: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));

const {
  isMissingSchema,
  ledgerWindow,
  payoutFor,
  selfBillNumber,
  sessionIdFromTxn,
  stateFor,
  statementProblems,
  isProblem,
} = await import("../t4-data");

type PayoutLike = Parameters<typeof payoutFor>[1][number];

function payout(over: Partial<PayoutLike> = {}): PayoutLike {
  return {
    id: "pay_abcdef123456",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-02-01T00:00:00Z"),
    grossAmount: toMoney("10000.00"),
    commission: toMoney("2000.00"),
    netAmount: toMoney("8000.00"),
    currency: "INR",
    sessionCount: 4,
    status: "paid",
    method: "bank",
    reference: "UTR123",
    paidAt: new Date("2026-02-03T00:00:00Z"),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("sessionIdFromTxn", () => {
  it("recovers the class behind a package delivery", () => {
    // The shape `markAttendanceAction` writes.
    expect(sessionIdFromTxn("sess_ckv9x1abcd0001_d_1767225600000")).toBe("ckv9x1abcd0001");
  });

  it("recovers it from a reversal too, so an un-earned class is still named", () => {
    expect(sessionIdFromTxn("sess_ckv9x1abcd0001_r_1767225600000")).toBe("ckv9x1abcd0001");
  });

  it("returns null rather than guessing at anything else", () => {
    // A payment id, a hand-written txn, and near-misses. Each must be null:
    // attributing money to the WRONG class is worse than showing it without
    // a duration.
    for (const value of ["cm1payment0001", "sess__d_1", "sess_abc_x_1", "sess_abc_d_", "payout_1", ""]) {
      expect(sessionIdFromTxn(value)).toBeNull();
    }
  });
});

describe("payoutFor", () => {
  const january = payout();
  const february = payout({
    id: "pay_feb",
    periodStart: new Date("2026-02-01T00:00:00Z"),
    periodEnd: new Date("2026-03-01T00:00:00Z"),
  });

  it("claims a row earned at the first instant of its own period", () => {
    expect(payoutFor(new Date("2026-02-01T00:00:00.000Z"), [january, february])?.id).toBe("pay_feb");
  });

  it("does not let the previous period claim the boundary — that pays twice", () => {
    expect(payoutFor(new Date("2026-01-31T23:59:59.999Z"), [january, february])?.id).toBe(january.id);
  });

  it("returns null for a row no statement covers", () => {
    expect(payoutFor(new Date("2026-04-04T00:00:00Z"), [january, february])).toBeNull();
  });
});

describe("stateFor", () => {
  it("calls an uncovered row pending — nobody has approved a figure for it", () => {
    expect(stateFor(null)).toBe("pending");
  });

  it("calls an approved statement's row in-payout, not paid", () => {
    expect(stateFor(payout({ status: "approved", paidAt: null }))).toBe("in-payout");
  });

  it("calls a paid statement's row paid", () => {
    expect(stateFor(payout({ status: "paid" }))).toBe("paid");
  });
});

describe("statementProblems", () => {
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

  // Three awkward amounts on purpose: 20% of 1333.33 is 266.666, which is
  // where a float implementation starts to drift from the stored statement.
  const lines: EarningLine[] = [
    { id: "pay_1", earnedAt: new Date("2026-01-09T06:30:00Z"), gross: "1333.33", appliesTo: "tuition" },
    { id: "pay_2", earnedAt: new Date("2026-01-14T06:30:00Z"), gross: "1333.33", appliesTo: "tuition" },
    { id: "pay_3", earnedAt: new Date("2026-01-27T06:30:00Z"), gross: "1333.34", appliesTo: "tuition" },
  ];

  const derived = buildPayout({
    tutorId: "tut_1",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-02-01T00:00:00Z"),
    earnings: lines,
    rules: RULES,
  });

  const stored = payout({
    grossAmount: derived.grossAmount,
    commission: derived.commission,
    netAmount: derived.netAmount,
    sessionCount: derived.sessionCount,
  });

  it("says nothing when the statement and its lines agree", () => {
    expect(statementProblems(stored, derived)).toEqual([]);
  });

  it("the ledger the tutor reads sums EXACTLY to that same statement", () => {
    const earnings: TutorEarning[] = lines.map((line) => ({
      id: line.id,
      earnedAt: line.earnedAt,
      gross: line.gross,
      studentId: "stu_1",
      studentName: "Aarav",
      subject: null,
      durationMinutes: 60,
      appliesTo: line.appliesTo,
    }));

    const ledger = buildEarningsLedger({ tutorId: "tut_1", earnings, rules: RULES });
    expect(reconcileWithPayout(ledger, derived)).toEqual([]);
    expect(ledger.totals.net.toFixed(2)).toBe(stored.netAmount.toFixed(2));
  });

  it("names a stored net that is a single paisa out", () => {
    const drifted = payout({
      grossAmount: derived.grossAmount,
      commission: derived.commission,
      netAmount: derived.netAmount.plus(new Prisma.Decimal("0.01")),
    });
    const problems = statementProblems(drifted, derived);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(derived.netAmount.toFixed(2));
  });

  it("names each of the three figures separately, so a reader knows which one moved", () => {
    const wrong = payout({
      grossAmount: toMoney("1.00"),
      commission: toMoney("2.00"),
      netAmount: toMoney("3.00"),
    });
    expect(statementProblems(wrong, derived)).toHaveLength(3);
  });
});

describe("isMissingSchema", () => {
  it("matches a missing table and a missing column BY CODE", () => {
    for (const code of ["P2021", "P2022", "42P01", "42703"]) {
      expect(isMissingSchema({ code })).toBe(true);
    }
  });

  it("finds the code on a wrapped driver error", () => {
    expect(isMissingSchema({ code: "P2010", cause: { code: "42703" } })).toBe(true);
  });

  it("never matches on message text", () => {
    // The exact thing this guard must not do: Prisma owns these strings and
    // changes them, and a guard that reads them stops working silently.
    expect(isMissingSchema(new Error('column "payoutMethod" does not exist'))).toBe(false);
    expect(isMissingSchema({ message: "The table `Tutor` does not exist" })).toBe(false);
  });

  it("lets every other failure through to be thrown", () => {
    expect(isMissingSchema({ code: "P2002" })).toBe(false);
    expect(isMissingSchema(null)).toBe(false);
    expect(isMissingSchema("P2021")).toBe(false);
  });

  it("does not loop for ever on an error that causes itself", () => {
    const circular: { code: string; cause?: unknown } = { code: "P2010" };
    circular.cause = circular;
    expect(isMissingSchema(circular)).toBe(false);
  });
});

describe("selfBillNumber", () => {
  it("is stable for a payout and derived from nothing that changes", () => {
    const row = { id: "pay_abcdef123456", periodEnd: new Date("2026-02-01T00:00:00Z") };
    expect(selfBillNumber(row)).toBe("SB-2026-EF123456");
    expect(selfBillNumber(row)).toBe(selfBillNumber({ ...row }));
  });

  it("differs between two payouts, so two periods cannot share a number", () => {
    const a = selfBillNumber({ id: "pay_aaaaaaaa", periodEnd: new Date("2026-02-01T00:00:00Z") });
    const b = selfBillNumber({ id: "pay_bbbbbbbb", periodEnd: new Date("2026-02-01T00:00:00Z") });
    expect(a).not.toBe(b);
  });
});

describe("ledgerWindow", () => {
  it("covers twelve whole months, starting on the first", () => {
    const { from, to } = ledgerWindow(new Date("2026-03-15T10:00:00Z"));
    expect(from.toISOString()).toBe("2025-04-01T00:00:00.000Z");
    expect(to.getTime()).toBeGreaterThan(new Date("2026-03-15T10:00:00Z").getTime());
  });
});

describe("no float ever enters this lane's money path", () => {
  /**
   * A structural scan, not a behavioural one.
   *
   * Every bug this rule exists to prevent is invisible in a passing test: a
   * `Number()` on a Decimal gives the right answer for every amount anybody
   * writes a fixture for, and starts drifting on the thousandth real row. The
   * only check that catches it is one that reads the source — the same check
   * `earnings-ledger.test.ts` runs over its own module.
   *
   * `formatMoney` in `src/lib/money/decimal.ts` is the one sanctioned place a
   * Decimal becomes text, and it is not in this list because it is not in
   * these files.
   */
  const BANNED = [/parseFloat/, /parseInt/, /\bNumber\s*\(/, /Math\.round\s*\(/, /\.valueOf\s*\(\)/, /toPrecision/];

  /**
   * Comments are stripped first, and the first run of this test is why.
   *
   * Every one of these files EXPLAINS the rule in prose — "no `parseFloat`",
   * "never `Number()`" — so a scan of the raw text failed on the files that
   * documented the rule best. A check that punishes an explanation is a check
   * people delete the explanation to satisfy.
   */
  function code(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  }

  it.each([
    "t4-data.ts",
    "t4-actions.ts",
    "t4-history.ts",
    "t4-view.tsx",
    "t4-islands.tsx",
  ])("%s does no float arithmetic", async (name) => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const source = code(readFileSync(path.join(process.cwd(), "src/app/(dashboard)/tutor/_lib", name), "utf8"));
    for (const pattern of BANNED) {
      expect(pattern.test(source), `${name} contains ${pattern}`).toBe(false);
    }
  });

  it("still catches a float hidden in real code, not just in prose", () => {
    expect(BANNED.some((pattern) => pattern.test(code("const n = Number(row.net);")))).toBe(true);
    expect(BANNED.some((pattern) => pattern.test(code("// never call Number() here")))).toBe(false);
  });
});

describe("isProblem", () => {
  it("narrows a loader result, so a surface cannot read data off a failure", () => {
    expect(isProblem({ problem: "no-tutor" })).toBe(true);
    expect(isProblem({ problem: "not-migrated", what: "Earnings" })).toBe(true);
    expect(isProblem({ identity: { tutorId: "t", displayName: "T", currency: "INR" }, payouts: [] })).toBe(false);
  });
});
