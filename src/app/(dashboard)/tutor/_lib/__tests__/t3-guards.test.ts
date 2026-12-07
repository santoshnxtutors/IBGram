import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Three guards on the tutor's own writes:
 *
 *   1. Marking a class present cannot use up a lesson the package does not
 *      have — the console's guard, which this path lacked, so a fifth class on
 *      a four-lesson package read 5/4 and paid the tutor for it.
 *   2. A reschedule refused for a clash names another tutor's class only as
 *      "a class then", so it cannot be used to map a child's timetable.
 *   3. A student who blocked the tutor gets none of the tutor's words.
 */

const db = vi.hoisted(() => {
  const pkg = { id: "p-1", ratePerSession: "2000.00", currency: "INR", sessionsTotal: 4, sessionsUsed: 4, status: "active" };
  const tx = {
    attendance: { upsert: vi.fn() },
    teachingSession: { updateMany: vi.fn() },
    tuitionPackage: {
      // Evaluates the compare-and-swap's WHERE against the row, as Postgres would.
      updateMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const total = where.sessionsTotal as { gt: number } | undefined;
        const matches =
          where.id === pkg.id &&
          where.sessionsUsed === pkg.sessionsUsed &&
          (where.status === undefined || where.status === pkg.status) &&
          (total === undefined || pkg.sessionsTotal > total.gt);
        return { count: matches ? 1 : 0 };
      }),
    },
    ledgerEntry: { createMany: vi.fn() },
    familyMember: { findMany: vi.fn(async () => []) },
    notification: { create: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return {
    pkg,
    tx,
    blockers: new Set<string>(),
    prisma: {
      teachingSession: { findFirst: vi.fn(), findMany: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("@/lib/chat/safety", () => ({ blockersAmong: vi.fn(async () => db.blockers) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: vi.fn() }));
vi.mock("@/app/admin/_lib/commission-admin", () => ({ loadRules: vi.fn(async () => []) }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("../t3-data", async (original) => ({
  ...(await original<typeof import("../t3-data")>()),
  tutorScope: vi.fn(async () => ({
    tutorId: "t-1",
    userId: "user-t",
    displayName: "Priya Menon",
    timezone: "Asia/Kolkata",
    currency: "INR",
    hourlyRate: "2500.00",
  })),
}));

const { markAttendanceAction, rescheduleSessionAction, sendParentReportAction } = await import("../t3-actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  db.blockers = new Set();
  db.tx.teachingSession.updateMany.mockResolvedValue({ count: 1 });
});

describe("attendance on a used-up package", () => {
  it("refuses to mark a fifth lesson on a 4 of 4 package, and pays nobody for it", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      id: "s-5",
      status: "scheduled",
      subject: "IB Physics HL",
      scheduledAt: new Date(),
      durationMinutes: 60,
      packageId: db.pkg.id,
      tutorId: "t-1",
      studentId: "u-1",
      tutor: { userId: "user-t", hourlyRate: "2500.00", currency: "INR" },
      package: db.pkg,
      attendance: [],
    });

    const result = await markAttendanceAction(form({ sessionId: "s-5", studentStatus: "present", tutorStatus: "present" }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/no lessons left \(4 of 4 used\)/);
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

describe("a reschedule that clashes", () => {
  it("does not name the student's class with another tutor", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      id: "s-1",
      tutorId: "t-1",
      studentId: "u-1",
      packageId: null,
      bookingId: null,
      subject: "IB Physics HL",
      scheduledAt: new Date("2027-01-09T11:30:00Z"),
      durationMinutes: 60,
      mode: "online",
      status: "scheduled",
      meetLink: null,
    });
    // 17:00 in Kolkata, the time asked for: the child's chemistry with somebody else.
    db.prisma.teachingSession.findMany.mockResolvedValue([
      {
        id: "other-1",
        scheduledAt: new Date("2027-01-10T11:30:00Z"),
        durationMinutes: 60,
        status: "scheduled",
        tutorId: "t-2",
        studentId: "u-1",
        subject: "Chemistry HL",
      },
    ]);

    const result = await rescheduleSessionAction(
      form({ sessionId: "s-1", date: "2027-01-10", time: "17:00", timezone: "Asia/Kolkata", reason: "Exam week moved." }),
    );

    expect(result).toEqual({ ok: false, error: "That time is not free. This student already has a class then." });
  });
});

describe("a student who blocked the tutor", () => {
  it("is not sent the weekly report, and the tutor is not told so", async () => {
    db.blockers = new Set(["u-1"]);
    db.prisma.teachingSession.findFirst.mockResolvedValue({ id: "s-1" });

    const result = await sendParentReportAction(
      form({ studentId: "u-1", body: "Six classes this week, and the vectors finally landed." }),
    );

    const rows = db.tx.notification.createMany.mock.calls.flatMap(
      (call) => (call[0] as { data: Array<{ userId: string }> }).data,
    );
    expect(rows.map((row) => row.userId)).not.toContain("u-1");
    expect(result).toEqual({ ok: true, message: "Report sent to 1 person." });
  });
});
