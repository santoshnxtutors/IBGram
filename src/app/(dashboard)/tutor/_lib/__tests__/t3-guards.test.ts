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
    teachingSession: { updateMany: vi.fn(), create: vi.fn() },
    tuitionPackage: {
      findUnique: vi.fn(),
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
    hasStudent: true,
    sendEmail: vi.fn(async () => ({ ok: true, messageId: "m-1", status: "sent" })),
    prisma: {
      teachingSession: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
      user: { findFirst: vi.fn() },
      tuitionPackage: { findFirst: vi.fn() },
      // Where students are (`studentZones`): no profile unless a test says so.
      studentProfile: { findMany: vi.fn(async () => [] as Array<{ userId: string; city: string; contactTimezone: string | null }>) },
      city: { findMany: vi.fn(async () => [] as Array<{ name: string; timezone: string }>) },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/tutor/relationship", () => ({ tutorHasStudent: vi.fn(async () => db.hasStudent) }));
vi.mock("@/lib/studio/provision", () => ({ ensureStudioRoom: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: db.sendEmail }));

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("@/lib/chat/safety", () => ({ blockersAmong: vi.fn(async () => db.blockers) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: vi.fn() }));
vi.mock("@/lib/money/commission-rules", () => ({ loadRules: vi.fn(async () => []) }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("../phase14", () => ({ phase14Ready: vi.fn(async () => true) }));
vi.mock("@/lib/automation/emit", () => ({ emitLowBalance: vi.fn() }));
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

const {
  cancelSessionAction,
  markAttendanceAction,
  markGroupAttendanceAction,
  rescheduleSessionAction,
  scheduleClassAction,
  sendParentReportAction,
} = await import("../t3-actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  db.blockers = new Set();
  db.hasStudent = true;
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
    if (!result.ok) expect(result.error).toMatch(/had 4 of 4 lessons used when this page read it, and either none are left/);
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

/* -------------------------------------------------------------------------- */
/* The register only records what happened, and only once                     */
/* -------------------------------------------------------------------------- */

const READ_AT = new Date("2026-12-01T10:00:00.000Z");

function markable(over: Record<string, unknown> = {}) {
  return {
    id: "s-1",
    status: "scheduled",
    subject: "IB Physics HL",
    scheduledAt: new Date(Date.now() - 30 * 60_000),
    durationMinutes: 60,
    packageId: "p-1",
    tutorId: "t-1",
    studentId: "u-1",
    cancelledAt: null,
    updatedAt: READ_AT,
    tutor: { userId: "user-t", hourlyRate: "2500.00", currency: "INR" },
    package: { id: "p-1", ratePerSession: "2000.00", currency: "INR", sessionsTotal: 4, sessionsUsed: 1, status: "active" },
    attendance: [],
    ...over,
  };
}

describe("marking a class that has not happened", () => {
  it("refuses a class that has not started, and writes nothing", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue(markable({ scheduledAt: new Date(Date.now() + 2 * 3_600_000) }));

    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "present" }));

    expect(result).toEqual({ ok: false, error: "This class has not started yet. Mark it once it begins." });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses it through the group path too", async () => {
    db.prisma.teachingSession.findMany.mockResolvedValue([
      { id: "s-1", status: "scheduled", student: { firstName: "Asha", lastName: null, username: null }, attendance: [] },
    ]);
    db.prisma.teachingSession.findFirst.mockResolvedValue(markable({ scheduledAt: new Date(Date.now() + 3_600_000) }));

    const result = await markGroupAttendanceAction(form({ sessionIds: "s-1", studentStatus: "present" }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/not started yet/);
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a class that was cancelled as a booking", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue(
      markable({ status: "cancelled", cancelledAt: new Date(Date.now() - 3_600_000) }),
    );

    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "present" }));

    expect(result).toEqual({ ok: false, error: "This class was cancelled, so there is no register to mark." });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("still lets the tutor correct a class the register itself ended (tutor marked absent)", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue(
      markable({
        status: "cancelled",
        attendance: [
          { userId: "u-1", role: "student", status: "present" },
          { userId: "user-t", role: "tutor", status: "absent" },
        ],
      }),
    );
    db.tx.tuitionPackage.updateMany.mockResolvedValueOnce({ count: 1 });

    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "present" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
  });
});

describe("re-marking a class", () => {
  it("consumes nothing and posts nothing when the marks have not changed", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue(
      markable({
        status: "completed",
        attendance: [
          { userId: "u-1", role: "student", status: "present" },
          { userId: "user-t", role: "tutor", status: "present" },
        ],
      }),
    );

    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "present" }));

    expect(result).toEqual({ ok: true, message: "Already present — nothing changed." });
    expect(db.tx.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("does not apply its delta on top of a mark that landed after it read the class", async () => {
    // The class as this request read it: nobody marked yet.
    db.prisma.teachingSession.findFirst.mockResolvedValue(markable());
    // Meanwhile a second tap committed, so the row's `updatedAt` has moved on.
    const current = new Date(READ_AT.getTime() + 1_000);
    db.tx.teachingSession.updateMany.mockImplementation(async ({ where }: { where: { updatedAt?: Date } }) => ({
      count: where.updatedAt === undefined || where.updatedAt.getTime() === current.getTime() ? 1 : 0,
    }));

    const result = await markAttendanceAction(form({ sessionId: "s-1", studentStatus: "present", tutorStatus: "present" }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/changed while you were looking/);
    expect(db.tx.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Cancelling and moving                                                       */
/* -------------------------------------------------------------------------- */

describe("a tutor cancelling late", () => {
  it("is recorded as the tutor's cancellation whatever the form says, so the family is not charged", async () => {
    const { activeCancellationPolicy } = await import("@/lib/settings/store");
    vi.mocked(activeCancellationPolicy).mockResolvedValue({
      freeHours: 24,
      lateFeePercent: 50,
      noShowFeePercent: 100,
      consumesSession: true,
    } as never);
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      ...markable({ scheduledAt: new Date(Date.now() + 2 * 3_600_000), bookingId: null }),
      package: { ratePerSession: "2000.00", currency: "INR" },
    });

    // The form claims the family cancelled, two hours out: under the old code
    // that charged 1000.00 and burned a prepaid lesson.
    const result = await cancelSessionAction(
      form({ sessionId: "s-1", cancelledBy: "student", quotedAt: new Date().toISOString(), fee: "0.00", reason: "I am unwell today." }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(db.tx.teachingSession.updateMany.mock.calls[0]?.[0]).toMatchObject({
      data: { status: "cancelled", cancellationFee: "0.00", cancelledBy: "tutor" },
    });
    expect(db.tx.tuitionPackage.findUnique).not.toHaveBeenCalled();
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.tx.auditLog.create.mock.calls[0]?.[0]).toMatchObject({ data: { metadata: { cancelledBy: "tutor" } } });
  });
});

describe("moving a class", () => {
  it("refuses a time that has already passed", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue({ ...markable({ scheduledAt: new Date(Date.now() + 86_400_000) }), mode: "online", bookingId: null, meetLink: null });
    db.prisma.teachingSession.findMany.mockResolvedValue([]);

    const result = await rescheduleSessionAction(
      form({ sessionId: "s-1", date: "2020-01-10", time: "17:00", timezone: "Asia/Kolkata", reason: "Exam week moved." }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/already passed/);
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("tells a family abroad the new time on their own clock", async () => {
    db.prisma.teachingSession.findFirst.mockResolvedValue({
      ...markable({ scheduledAt: new Date("2027-07-01T11:30:00Z") }),
      mode: "online",
      bookingId: null,
      meetLink: null,
    });
    db.prisma.teachingSession.findMany.mockResolvedValue([]);
    db.prisma.studentProfile.findMany.mockResolvedValueOnce([{ userId: "u-1", city: "Lisbon", contactTimezone: null }]);
    db.prisma.city.findMany.mockResolvedValueOnce([{ name: "Lisbon", timezone: "Europe/Lisbon" }]);
    db.tx.teachingSession.create.mockResolvedValueOnce({ id: "s-2" });

    // 17:00 in Dubai on 12 July is 13:00 UTC, which is 14:00 in Lisbon (summer time).
    const result = await rescheduleSessionAction(
      form({ sessionId: "s-1", date: "2027-07-12", time: "17:00", timezone: "Asia/Dubai", reason: "Exam week moved." }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    if (result.ok) expect(result.message).toMatch(/17:00 \(Asia\/Dubai\) — .*14:00 for the family \(Europe\/Lisbon\)/);
    const notice = (db.tx.notification.create.mock.calls[0]?.[0] as { data: { body: string } }).data.body;
    expect(notice).toMatch(/moved to .*14:00 \(Europe\/Lisbon\)/);
  });
});

describe("the tutor scheduling a class", () => {
  const ask = (weeks: string) =>
    form({
      studentId: "u-1",
      subject: "IB Maths AA HL",
      date: "2027-01-11",
      time: "17:00",
      timezone: "Asia/Kolkata",
      durationMinutes: "60",
      weeks,
    });

  beforeEach(() => {
    db.prisma.user.findFirst.mockResolvedValue({ id: "u-1", email: "asha@example.com", firstName: "Asha", lastName: null });
    db.prisma.tuitionPackage.findFirst.mockResolvedValue({ id: "p-8", sessionsTotal: 8, sessionsUsed: 0, expiresAt: null });
    db.prisma.teachingSession.count.mockResolvedValue(6);
    db.prisma.teachingSession.findMany.mockResolvedValue([]);
    let n = 0;
    db.tx.teachingSession.create.mockImplementation(async () => ({ id: `new-${++n}` }));
  });

  it("refuses a student who is not theirs, and writes nothing", async () => {
    db.hasStudent = false;
    const result = await scheduleClassAction(ask("1"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/only for your own students/);
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("never books more weeks than the package has left (8 total, 6 already booked)", async () => {
    const result = await scheduleClassAction(ask("3"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/has 2 sessions left to book/);
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("books the same slot each week off the package, and emails the student", async () => {
    db.prisma.teachingSession.count.mockResolvedValue(0);
    const result = await scheduleClassAction(ask("3"));

    expect(result.ok).toBe(true);
    const made = db.tx.teachingSession.create.mock.calls.map(([arg]) => (arg as { data: { scheduledAt: Date; packageId: string } }).data);
    // 17:00 in Kolkata is 11:30 UTC, seven days apart.
    expect(made.map((row) => row.scheduledAt.toISOString())).toEqual([
      "2027-01-11T11:30:00.000Z",
      "2027-01-18T11:30:00.000Z",
      "2027-01-25T11:30:00.000Z",
    ]);
    expect(made.every((row) => row.packageId === "p-8")).toBe(true);
    expect(db.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "asha@example.com", eventType: "class.scheduled" }));
  });

  const across = (fields: Record<string, string>) =>
    form({ studentId: "u-1", subject: "IB Maths AA HL", durationMinutes: "60", weeks: "1", ...fields });
  const sent = () => {
    const notice = (db.tx.notification.create.mock.calls[0]?.[0] as { data: { body: string } }).data.body;
    const email = (db.sendEmail.mock.calls[0] as unknown as [{ variables: { body: string } }])[0].variables.body;
    return { notice, email };
  };

  it("India tutor, USA student: the time typed on the student's clock is booked at that instant", async () => {
    db.prisma.teachingSession.count.mockResolvedValue(0);
    const result = await scheduleClassAction(
      across({
        date: "2027-01-11",
        time: "09:00",
        timezone: "America/New_York",
        tutorTimezone: "Asia/Kolkata",
        studentTimezone: "America/New_York",
      }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    const made = db.tx.teachingSession.create.mock.calls.map(([arg]) => (arg as { data: { scheduledAt: Date } }).data);
    // 09:00 in New York in January is 14:00 UTC, 19:30 in Kolkata.
    expect(made.map((row) => row.scheduledAt.toISOString())).toEqual(["2027-01-11T14:00:00.000Z"]);
    if (result.ok) expect(result.message).toMatch(/19:30 \(Asia\/Kolkata\).*09:00 for Asha \(America\/New York\)/);
    const { notice, email } = sent();
    expect(notice).toMatch(/09:00 \(America\/New York\)/);
    expect(email).toMatch(/09:00 \(America\/New York\)/);
    expect(notice).not.toMatch(/Kolkata/);
  });

  it("UAE tutor, Portugal student: typed on the tutor's clock, the family reads theirs", async () => {
    db.prisma.teachingSession.count.mockResolvedValue(0);
    const result = await scheduleClassAction(
      across({
        date: "2027-07-12",
        time: "17:00",
        timezone: "Asia/Dubai",
        tutorTimezone: "Asia/Dubai",
        studentTimezone: "Europe/Lisbon",
      }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    const made = db.tx.teachingSession.create.mock.calls.map(([arg]) => (arg as { data: { scheduledAt: Date } }).data);
    expect(made.map((row) => row.scheduledAt.toISOString())).toEqual(["2027-07-12T13:00:00.000Z"]);
    expect(sent().notice).toMatch(/14:00 \(Europe\/Lisbon\)/);
  });

  it("refuses a time zone it does not know, and writes nothing", async () => {
    const result = await scheduleClassAction(
      across({ date: "2027-07-12", time: "17:00", timezone: "Asia/Dubai", studentTimezone: "Mars/Olympus" }),
    );
    expect(result).toEqual({ ok: false, error: "Pick a time zone from the list." });
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });
});
