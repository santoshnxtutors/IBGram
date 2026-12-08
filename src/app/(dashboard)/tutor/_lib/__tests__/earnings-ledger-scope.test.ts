import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /tutor and /tutor/earnings read package deliveries from the ledger, which
 * has no tutor column. The read used to take every tutor's deliveries in the
 * window on every render and filter afterwards. It must now be keyed by this
 * tutor's own package ids, and skipped outright for a tutor with no packages.
 *
 * The ledger mock honours `refId: { in }` the way Postgres would, so a query
 * that stops scoping hands back the other tutor's row and the test fails.
 */

type LedgerWhere = { refId?: { in?: string[] } };

const ROWS = [
  { refId: "pkg_mine", debit: "2500.00", entryDate: new Date("2026-01-12T10:00:00.000Z"), txnId: "pkg_mine_1", currency: "INR" },
  { refId: "pkg_other", debit: "9000.00", entryDate: new Date("2026-01-13T10:00:00.000Z"), txnId: "pkg_other_1", currency: "USD" },
];

const db = {
  payment: { findMany: vi.fn(async () => []) },
  tuitionPackage: { findMany: vi.fn() },
  ledgerEntry: {
    findMany: vi.fn(async ({ where }: { where: LedgerWhere }) =>
      ROWS.filter((row) => !where.refId?.in || where.refId.in.includes(row.refId)),
    ),
  },
  teachingSession: { findMany: vi.fn(async () => []) },
  tutorLocation: { findFirst: vi.fn(async () => null) },
  user: { findMany: vi.fn(async () => [{ id: "stu_1", firstName: "Aarav", lastName: "N", email: "a@x.test" }]) },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));

const { earningsFor } = await import("../t4-data");

const FROM = new Date("2026-01-01T00:00:00.000Z");
const TO = new Date("2026-02-01T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  db.tuitionPackage.findMany.mockResolvedValue([{ id: "pkg_mine", subject: "Physics", studentId: "stu_1", currency: "INR" }]);
});

describe("the earnings ledger read", () => {
  it("asks for this tutor's packages only, by id", async () => {
    const { earnings, currency } = await earningsFor("tut_1", FROM, TO, "INR");

    expect(db.tuitionPackage.findMany.mock.calls[0]![0].where).toEqual({ tutorId: "tut_1" });
    const where = db.ledgerEntry.findMany.mock.calls[0]![0].where;
    expect(where.refId).toEqual({ in: ["pkg_mine"] });
    expect(where.entryDate).toEqual({ gte: FROM, lt: TO });

    expect(earnings.map((row) => row.id)).toEqual(["pkg_mine_1"]);
    expect(currency).toBe("INR");
  });

  it("does not touch the ledger at all for a tutor with no packages", async () => {
    db.tuitionPackage.findMany.mockResolvedValue([]);

    const { earnings } = await earningsFor("tut_1", FROM, TO, "INR");

    expect(db.ledgerEntry.findMany).not.toHaveBeenCalled();
    expect(earnings).toEqual([]);
  });
});
