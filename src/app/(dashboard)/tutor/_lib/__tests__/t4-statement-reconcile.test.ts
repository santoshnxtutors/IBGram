import { beforeEach, describe, expect, it, vi } from "vitest";

import { toMoney } from "@/lib/money/decimal";
import { reconcileWithPayout } from "@/lib/tutor/earnings-ledger";

/**
 * What the tutor's statement page checks before it shows a figure we have
 * already paid.
 *
 * `loadStatement` re-prices the tutor's own rows for the period and compares
 * them with the stored `Payout` row. That row keeps three totals and a session
 * count and nothing per line, so the count is the only per-session fact there
 * is to check. The page used to compare the three totals alone, with
 * `reconcileWithPayout` uncalled beside it. These cases drive the loader rather
 * than the two functions because the gap was in the wiring between them: each
 * function was already tested, and correct.
 *
 * Prisma and the session are replaced. Amounts are hand-computed against one
 * 20% rule: ₹2000.00 keeps ₹400.00 and pays the tutor ₹1600.00.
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
  // What the payout run counts each payment at: no taxed invoice, no held capture here.
  invoice: { findMany: vi.fn(async () => []) },
  auditLog: { findMany: vi.fn(async () => []) },
  // Nor a refund on any of them.
  refund: { findMany: vi.fn(async () => []) },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({
  getServerUser: vi.fn(async () => ({ id: "usr_1", accountType: "tutor" })),
}));

const { isProblem, loadStatement, statementProblems } = await import("../t4-data");

const PERIOD_START = new Date("2026-01-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-02-01T00:00:00.000Z");

/** The row the payout run stored. The defaults are what the one payment below earns. */
function storedPayout(over: { netAmount?: string; sessionCount?: number } = {}) {
  return {
    id: "pay_jan",
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    grossAmount: toMoney("2000.00"),
    commission: toMoney("400.00"),
    netAmount: toMoney(over.netAmount ?? "1600.00"),
    currency: "INR",
    sessionCount: over.sessionCount ?? 1,
    status: "paid",
    method: "bank",
    reference: "UTR0001",
    paidAt: new Date("2026-02-03T00:00:00.000Z"),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findFirst.mockResolvedValue({ id: "tut_1", displayName: "Asha Rao", currency: "INR" });
  db.tutorLocation.findFirst.mockResolvedValue(null);
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tuitionPackage.findMany.mockResolvedValue([]);
  db.teachingSession.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([{ id: "stu_1", firstName: "Aarav", lastName: "N", email: "a@x.test" }]);
  db.commissionRule.findMany.mockResolvedValue([
    {
      id: "global-20",
      scope: "global",
      refId: null,
      percentage: toMoney("20"),
      flatFee: null,
      appliesTo: "tuition",
      priority: 10,
      effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
      effectiveTo: null,
      enabled: true,
    },
  ]);
  // Today the period holds ONE paid payment of ₹2000.00.
  db.payment.findMany.mockResolvedValue([
    {
      id: "pmt_1",
      amount: toMoney("2000.00"),
      currency: "INR",
      customerName: "Aarav's mum",
      studentId: "stu_1",
      paidAt: new Date("2026-01-10T06:30:00.000Z"),
      createdAt: new Date("2026-01-10T06:00:00.000Z"),
      note: null,
    },
  ]);
});

async function statement() {
  const result = await loadStatement("pay_jan");
  if (isProblem(result)) throw new Error(`Expected a statement, got "${result.problem}".`);
  return result;
}

describe("the statement page's reconciliation", () => {
  it("says nothing when the stored row and today's rows agree", async () => {
    db.payout.findMany.mockResolvedValue([storedPayout()]);
    expect((await statement()).problems).toEqual([]);
  });

  it("catches a statement that paid for two sessions when the period now holds one of the same value", async () => {
    // Two ₹1000.00 sessions were on the statement; one ₹2000.00 payment is in
    // the period now. Gross, commission and net all still match to the paisa,
    // so a check of the totals renders this clean. The tutor was paid for
    // sessions they can no longer see, and the stored count is the one figure
    // that says so.
    db.payout.findMany.mockResolvedValue([storedPayout({ sessionCount: 2 })]);
    const result = await statement();

    expect(result.problems).toEqual(["Ledger has 1 session for this period; the statement says 2."]);

    // The anchors that stop the assertion above passing for the wrong reason.
    // The totals check this page used to run alone finds nothing...
    expect(statementProblems(result.payout, result.derived)).toEqual([]);
    // ...and nor does reconciling against the re-derived statement, which is
    // what wiring `reconcileWithPayout(ledger, derived)` would have done. That
    // statement is these same rows priced by the same rules, so it cannot
    // disagree with them about anything.
    expect(reconcileWithPayout(result.ledger, result.derived)).toEqual([]);
  });

  it("reports a drifted total once, not once per check", async () => {
    // `reconcileWithPayout` compares totals too. Fed the stored totals it would
    // repeat each of these in different words, and a tutor who reads two
    // sentences about one paisa reads two problems. So it sees the stored count
    // only, and the totals belong to `statementProblems` alone.
    db.payout.findMany.mockResolvedValue([storedPayout({ netAmount: "1600.01" })]);
    const { problems } = await statement();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("1600.01");
    expect(problems[0]).toContain("1600.00");
  });
});
