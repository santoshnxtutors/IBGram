import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A plan bought at checkout is a Payment that backs a TuitionPackage. Its
 * lessons are earned one at a time, as `deferred_revenue` deliveries. Counting
 * the Payment as an earning as well paid the tutor for every lesson twice.
 *
 * The payment mock honours `packages: { none: {} }` the way Postgres would, so
 * these fail if the query stops excluding package-backed payments.
 */

type Where = { packages?: { none?: object } };

const PAYMENT = {
  id: "pay_plan",
  amount: "10000.00",
  currency: "INR",
  customerName: "Priya",
  studentId: "stu_1",
  paidAt: new Date("2026-01-05T10:00:00.000Z"),
  createdAt: new Date("2026-01-05T10:00:00.000Z"),
  note: null,
  hasPackage: true,
};

const db = {
  payment: {
    findMany: vi.fn(async ({ where }: { where: Where }) => (where.packages?.none ? [] : [PAYMENT])),
  },
  ledgerEntry: {
    findMany: vi.fn(async () => [
      {
        refId: "pkg_1",
        debit: "2500.00",
        entryDate: new Date("2026-01-12T10:00:00.000Z"),
        txnId: "tsess_s1_d_1736676000000",
        currency: "INR",
      },
    ]),
  },
  tuitionPackage: { findMany: vi.fn(async () => [{ id: "pkg_1", subject: "Physics", studentId: "stu_1", currency: "INR" }]) },
  teachingSession: {
    findMany: vi.fn(async () => [
      { id: "s1", subject: "Physics", durationMinutes: 60, studentId: "stu_1", scheduledAt: new Date("2026-01-12T10:00:00.000Z") },
    ]),
  },
  tutorLocation: { findFirst: vi.fn(async () => null) },
  user: { findMany: vi.fn(async () => [{ id: "stu_1", firstName: "Aarav", lastName: "N", email: "a@x.test" }]) },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));

const { earningsFor, sessionIdFromTxn } = await import("../t4-data");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a checkout plan on /tutor/earnings", () => {
  it("earns one lesson's rate for one delivered lesson, not the plan price on top", async () => {
    const { earnings } = await earningsFor(
      "tut_1",
      new Date("2026-01-01T00:00:00.000Z"),
      new Date("2026-02-01T00:00:00.000Z"),
      "INR",
    );

    expect(earnings).toHaveLength(1);
    expect(earnings[0]!.gross.toFixed(2)).toBe("2500.00");
  });

  it("finds the class behind a lesson the tutor marked themselves", async () => {
    expect(sessionIdFromTxn("tsess_abc_d_1")).toBe("abc");
    expect(sessionIdFromTxn("sess_abc_r_1")).toBe("abc");

    const { earnings } = await earningsFor(
      "tut_1",
      new Date("2026-01-01T00:00:00.000Z"),
      new Date("2026-02-01T00:00:00.000Z"),
      "INR",
    );
    expect(earnings[0]).toMatchObject({ durationMinutes: 60, label: "Physics" });
  });
});
