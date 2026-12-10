import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A demo class, marked and cancelled from the tutor's own timetable.
 *
 * A demo is two rows: the `DemoBooking` the demo desk, the reminder sweep and
 * the family's home page read, and the `TeachingSession` the timetables and
 * attendance write. These pin what the tutor's writes got wrong about it:
 *
 *   1. Marking a demo absent or cancelled left its booking Confirmed, so the
 *      desk listed it and the "coming up" reminders still went out. The booking
 *      is now closed through the same transaction client as the class.
 *   2. With no package behind it, a demo was priced at the tutor's hourly rate,
 *      so a late cancel charged the family for a free class.
 *   3. The family's attendance notification pointed at /student/sessions,
 *      which has no page.
 */

const db = vi.hoisted(() => {
  const tx = {
    attendance: { upsert: vi.fn() },
    teachingSession: { updateMany: vi.fn() },
    tuitionPackage: { findUnique: vi.fn(), updateMany: vi.fn() },
    ledgerEntry: { createMany: vi.fn() },
    familyMember: { findMany: vi.fn() },
    notification: { create: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    syncDemoFromSession: vi.fn(),
    prisma: {
      teachingSession: { findFirst: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: db.syncDemoFromSession }));
vi.mock("@/lib/money/commission-rules", () => ({ loadRules: vi.fn(async () => []) }));
vi.mock("@/lib/settings/store", () => ({
  // DEFAULT_POLICY's figures: free with 24 hours' notice, half the class after.
  activeCancellationPolicy: vi.fn(async () => ({
    freeHours: 24,
    lateFeePercent: 50,
    noShowFeePercent: 100,
    consumesSession: true,
  })),
}));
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

const { cancelSessionAction, markAttendanceAction, quoteSessionCancellationAction } = await import("../t3-actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

const mark = (studentStatus: string, tutorStatus: string, note = "") =>
  markAttendanceAction(form({ sessionId: "s-1", studentStatus, tutorStatus, note }));

beforeEach(() => {
  vi.clearAllMocks();
  db.prisma.teachingSession.findFirst.mockResolvedValue({
    id: "s-1",
    status: "scheduled",
    subject: "IB Physics HL",
    // Two hours away: inside the 24-hour notice period, where a priced class costs half.
    scheduledAt: new Date(Date.now() + 2 * 3_600_000),
    durationMinutes: 60,
    // A demo: booked through the demo desk, no package behind it.
    bookingId: "b-1",
    packageId: null,
    package: null,
    tutorId: "t-1",
    studentId: "u-1",
    tutor: { userId: "user-t", hourlyRate: "2500.00", currency: "INR" },
    attendance: [],
  });
  db.tx.attendance.upsert.mockResolvedValue({});
  db.tx.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.tx.familyMember.findMany.mockResolvedValue([]);
  db.tx.notification.create.mockResolvedValue({});
  db.tx.notification.createMany.mockResolvedValue({ count: 1 });
  db.tx.auditLog.create.mockResolvedValue({});
  db.syncDemoFromSession.mockResolvedValue(undefined);
});

describe("marking attendance on a demo", () => {
  // A register is written once the class has started; the default row above is
  // two hours out, which is where the cancel specs below need it.
  beforeEach(async () => {
    const row = await db.prisma.teachingSession.findFirst();
    db.prisma.teachingSession.findFirst.mockReset().mockResolvedValue({ ...row, scheduledAt: new Date(Date.now() - 10 * 60_000) });
  });

  it("records the booking as a no-show, in the same transaction, when the student did not join", async () => {
    const result = await mark("absent", "present");

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    // `db.tx`, not the root client: the booking closes with the class or not at all.
    expect(db.syncDemoFromSession).toHaveBeenCalledWith(db.tx, "s-1", {
      endedAs: "no_show",
      at: expect.any(Date),
      reason: expect.stringMatching(/^Student absent/),
    });
  });

  it("cancels the booking, giving the tutor's note as the reason, when the tutor was absent", async () => {
    await mark("present", "absent", "Fever, could not teach");

    expect(db.syncDemoFromSession).toHaveBeenCalledWith(db.tx, "s-1", {
      endedAs: "cancelled",
      at: expect.any(Date),
      reason: "Fever, could not teach",
    });
  });

  it("leaves the booking to the demo desk when the class was delivered", async () => {
    await mark("present", "present");

    expect(db.syncDemoFromSession).not.toHaveBeenCalled();
    // The Studio's end owns `endedAt`; the register must not stamp its own time over it.
    expect(db.tx.teachingSession.updateMany.mock.calls[0]?.[0]?.data).not.toHaveProperty("endedAt");
  });

  it("links the family's notification to their schedule, a page that exists", async () => {
    await mark("absent", "present");

    const rows = db.tx.notification.createMany.mock.calls[0]?.[0]?.data as Array<{ href: string }>;
    expect(rows.map((row) => row.href)).toEqual(["/student/schedule"]);
  });
});

describe("cancelling a demo", () => {
  it("quotes nothing for a late family cancellation, and promises the tutor no pay for it", async () => {
    const result = await quoteSessionCancellationAction(form({ sessionId: "s-1", cancelledBy: "student" }));

    // At 2,500/hour this quoted 1250.00, and offered "pays you INR 2500.00" for marking it instead.
    expect(result).toMatchObject({ ok: true, fee: "0.00" });
    expect(JSON.stringify(result)).not.toMatch(/pays you/);
  });

  it("charges nothing and posts nothing to the ledger", async () => {
    const result = await cancelSessionAction(
      form({
        sessionId: "s-1",
        cancelledBy: "student",
        quotedAt: new Date().toISOString(),
        fee: "0.00",
        reason: "The family cancelled.",
      }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(db.tx.teachingSession.updateMany.mock.calls[0]?.[0]).toMatchObject({
      data: { status: "cancelled", cancellationFee: "0.00" },
    });
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});
