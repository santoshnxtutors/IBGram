import { describe, expect, it, vi } from "vitest";

/**
 * The "Paid on time" track on /tutor/earnings: of what was billed, how much was
 * paid by the day it fell due. A bill not yet due must not count against the
 * student, and a bill paid on its due day is on time.
 */

const db = {
  invoice: {
    findMany: vi.fn(async () => [
      { studentId: "stu_1", dueAt: null, paidAt: new Date("2026-03-01T10:00:00Z"), student: { firstName: "Aarav", lastName: "N", email: "a@x.test" } },
      { studentId: null, dueAt: new Date("2026-03-10T00:00:00Z"), paidAt: null, student: null },
    ]),
  },
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));

const { collectionReliability } = await import("../t4-history");
const { billedFor } = await import("../t4-data");

const NOW = new Date("2026-04-01T12:00:00Z");
const DUE = new Date("2026-03-15T00:00:00Z");
const bill = (studentId: string, dueAt: Date | null, paidAt: Date | null) => ({ studentId, studentName: studentId, dueAt, paidAt });

describe("collectionReliability", () => {
  it("counts paid bills and overdue unpaid ones, and nothing else", () => {
    const { overall, byStudent } = collectionReliability(
      [
        bill("asha", DUE, new Date("2026-03-15T18:00:00Z")), // paid on the due day: on time
        bill("asha", DUE, new Date("2026-03-17T09:00:00Z")), // two days after: late
        bill("ravi", null, new Date("2026-03-02T09:00:00Z")), // paid at checkout: on time
        bill("ravi", DUE, null), // unpaid and overdue: late
        bill("ravi", new Date("2026-04-20T00:00:00Z"), null), // not due yet: not counted
        bill("ravi", null, null), // no due date, unpaid: never late
      ],
      NOW,
    );

    expect(overall).toMatchObject({ onTime: 2, counted: 4, percent: 50 });
    expect(byStudent.map((row) => [row.key, row.onTime, row.counted])).toEqual([
      ["asha", 1, 2],
      ["ravi", 1, 2],
    ]);
  });

  it("has no overall figure when nothing has been paid or fallen due", () => {
    expect(collectionReliability([bill("asha", new Date("2026-05-01T00:00:00Z"), null)], NOW)).toEqual({ overall: null, byStudent: [] });
  });

  it("puts the least reliable student first", () => {
    const { byStudent } = collectionReliability(
      [bill("good", DUE, DUE), bill("late", DUE, null)],
      NOW,
    );
    expect(byStudent.map((row) => [row.key, row.percent])).toEqual([
      ["late", 0],
      ["good", 100],
    ]);
  });
});

describe("billedFor", () => {
  it("reads only this tutor's owed invoices in the window, bounded, and names the student", async () => {
    const from = new Date("2025-05-01T00:00:00Z");
    const rows = await billedFor("tutor_1", from);

    expect(db.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tutorId: "tutor_1", status: { in: ["issued", "paid"] }, issuedAt: { gte: from } },
        take: 500,
      }),
    );
    expect(rows.map((row) => row.studentName)).toEqual(["Aarav N", "Student not recorded"]);
  });
});
