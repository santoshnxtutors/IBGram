import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * The demo lifecycle writes.
 *
 * The failures that matter here are the quiet ones — the ones that leave the
 * desk looking healthy while the data underneath it is wrong:
 *
 *   1. **A reschedule must be a chain, not an edit.** Moving the timestamp in
 *      place erases the fact that the class moved, and "who keeps moving this"
 *      becomes unanswerable. The old row stays, pointed at by the new one.
 *   2. **A reschedule must not carry the reminder stamps forward.** A new time
 *      with `reminder1SentAt` already set is a class nobody is reminded about.
 *   3. **A cancellation without a reason must be refused.** "Cancellations:
 *      41" is a number nobody can act on.
 *   4. **A no-show is not a cancellation,** and cannot be recorded for a class
 *      that has not happened yet — one mis-click would otherwise poison the
 *      tutor-quality signal the column exists to carry.
 *   5. **A missing Meet link must stay null.** An invented URL is a demo
 *      nobody can join and twenty minutes of two people refreshing a dead page.
 *   6. **Nothing throws.** A thrown server action reaches the browser as an
 *      opaque digest.
 *   7. **A demo that is a class moves and cancels as one.** A confirmed demo
 *      is a `DemoBooking` AND a `TeachingSession`. Writing only the booking
 *      left the old class on both timetables with a working classroom,
 *      holding the tutor's hour — a ghost class nobody could see the cause of.
 *   8. **The move goes only into a free hour.** It is a class, so it is
 *      refused over another class, like any timetable move.
 */

const db = vi.hoisted(() => ({
  demoBooking: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  teachingSession: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  notification: { createMany: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireCapability: vi.fn(),
  createDemoMeeting: vi.fn(),
  ensureStudioRoom: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/google-calendar", () => ({ createDemoMeeting: h.createDemoMeeting }));
vi.mock("@/lib/studio/provision", () => ({ ensureStudioRoom: h.ensureStudioRoom }));
vi.mock("../../_lib/audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../../_lib/access", () => ({
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const {
  cancelDemoAction,
  createMeetLinkAction,
  markDemoAttendanceAction,
  rescheduleDemoAction,
} = await import("../../_lib/demo-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** Comfortably past, so the real clock cannot make an assertion flake. */
const PAST = new Date("2020-03-01T10:00:00.000Z");
/** Comfortably future, for the same reason. */
const FUTURE = "2099-03-01T10:00:00.000Z";

const LIVE_BOOKING = {
  id: "demo-1",
  studentId: "student-1",
  tutorId: "tutor-1",
  subject: "IB HL Physics",
  scheduledAt: PAST,
  status: "confirmed",
  notes: "Scheduled by IB Gram admin.",
  cancelReason: null,
  cancelledAt: null,
  noShowAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me", userId: "user-me", scopes: [] });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.demoBooking.findUnique.mockResolvedValue(LIVE_BOOKING);
  db.demoBooking.create.mockResolvedValue({ id: "demo-2" });
  db.demoBooking.update.mockResolvedValue({ id: "demo-1" });
  // A demo from before classes existed: no class behind it.
  db.teachingSession.findFirst.mockResolvedValue(null);
  db.teachingSession.findMany.mockResolvedValue([]);
  db.teachingSession.updateMany.mockResolvedValue({ count: 0 });
  db.teachingSession.create.mockResolvedValue({ id: "class-2" });
  db.notification.createMany.mockResolvedValue({ count: 2 });
  h.ensureStudioRoom.mockResolvedValue({ ok: true, roomId: "room-2" });
});

describe("rescheduleDemoAction", () => {
  it("creates a new booking chained to the old one and retires the old one", async () => {
    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect(result).toMatchObject({ ok: true });

    expect(db.demoBooking.create).toHaveBeenCalledWith({
      data: {
        studentId: "student-1",
        tutorId: "tutor-1",
        subject: "IB HL Physics",
        scheduledAt: new Date(FUTURE),
        status: "confirmed",
        notes: "Scheduled by IB Gram admin.",
        rescheduledFromId: "demo-1",
      },
      select: { id: true, scheduledAt: true, status: true },
    });
    expect(db.demoBooking.update).toHaveBeenCalledWith({
      where: { id: "demo-1" },
      data: { status: "rescheduled" },
      // Named, so the write does not RETURN columns a newer schema added.
      select: { id: true },
    });
  });

  it("does not carry the reminder stamps onto the new time", async () => {
    await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    const data = db.demoBooking.create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(Object.hasOwn(data, "reminder24SentAt")).toBe(false);
    expect(Object.hasOwn(data, "reminder1SentAt")).toBe(false);
  });

  it("keeps a request a request rather than promoting it to confirmed", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, status: "requested" });
    await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect((db.demoBooking.create.mock.calls[0]![0].data as { status: string }).status).toBe("requested");
  });

  it("records the move in one transaction, from and to", async () => {
    await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "demo.reschedule",
      entityType: "DemoBooking",
      entityId: "demo-1",
      metadata: { from: PAST.toISOString(), to: new Date(FUTURE).toISOString() },
    });
  });

  it("refuses to move a cancelled class", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, status: "cancelled" });
    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect(result).toEqual({
      ok: false,
      error: "A cancelled or finished demo cannot be moved. Book a new demo instead.",
    });
    expect(db.demoBooking.create).not.toHaveBeenCalled();
  });

  it("refuses a time in the past", async () => {
    const result = await rescheduleDemoAction(
      form({ id: "demo-1", scheduledAt: "2020-01-01T10:00:00.000Z" }),
    );
    expect(result).toEqual({ ok: false, error: "Pick a time in the future." });
    expect(db.demoBooking.create).not.toHaveBeenCalled();
  });

  it("refuses an unparseable time", async () => {
    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: "soon please" }));
    expect(result).toEqual({ ok: false, error: "Pick a new date and time." });
  });

  it("is a no-op when the time has not changed", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, scheduledAt: new Date(FUTURE) });
    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect(result).toEqual({ ok: true, message: "Already at that time." });
    expect(db.demoBooking.create).not.toHaveBeenCalled();
  });
});

describe("cancelDemoAction", () => {
  it("stores the reason, the time and the status together", async () => {
    const result = await cancelDemoAction(form({ id: "demo-1", reason: "Fees unpaid" }));
    expect(result).toEqual({ ok: true, message: "Cancelled, with the reason recorded." });

    const call = db.demoBooking.update.mock.calls[0]![0] as {
      where: { id: string };
      data: { status: string; cancelReason: string; cancelledAt: Date };
    };
    expect(call.where).toEqual({ id: "demo-1" });
    expect(call.data.status).toBe("cancelled");
    expect(call.data.cancelReason).toBe("Fees unpaid");
    expect(call.data.cancelledAt).toBeInstanceOf(Date);
  });

  it("passes the reason to the audit spine verbatim", async () => {
    await cancelDemoAction(form({ id: "demo-1", reason: "Tutor unavailable" }));
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "demo.cancel",
      reason: "Tutor unavailable",
    });
  });

  it("refuses a cancellation with no reason", async () => {
    const result = await cancelDemoAction(form({ id: "demo-1", reason: "  " }));
    expect(result).toEqual({
      ok: false,
      error: "Say why it was cancelled — a cancellation with no reason is a number nobody can act on.",
    });
    expect(db.demoBooking.update).not.toHaveBeenCalled();
  });

  it("accepts a short but real reason", async () => {
    await expect(cancelDemoAction(form({ id: "demo-1", reason: "ill" }))).resolves.toMatchObject({ ok: true });
  });

  it("is a no-op when it is already cancelled", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, status: "cancelled" });
    const result = await cancelDemoAction(form({ id: "demo-1", reason: "Fees unpaid" }));
    expect(result).toEqual({ ok: true, message: "Already cancelled." });
    expect(db.demoBooking.update).not.toHaveBeenCalled();
  });
});

describe("markDemoAttendanceAction", () => {
  it("stamps noShowAt for a no-show, distinct from a cancellation", async () => {
    const result = await markDemoAttendanceAction(form({ id: "demo-1", outcome: "no_show" }));
    expect(result).toEqual({ ok: true, message: "Marked as a no-show." });

    const data = db.demoBooking.update.mock.calls[0]![0].data as { status: string; noShowAt: Date | null };
    expect(data.status).toBe("no_show");
    expect(data.noShowAt).toBeInstanceOf(Date);
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({ action: "demo.no_show" });
  });

  it("leaves noShowAt null for a class that was held", async () => {
    const result = await markDemoAttendanceAction(form({ id: "demo-1", outcome: "completed" }));
    expect(result).toEqual({ ok: true, message: "Marked as held." });

    const data = db.demoBooking.update.mock.calls[0]![0].data as { status: string; noShowAt: Date | null };
    expect(data.status).toBe("completed");
    expect(data.noShowAt).toBeNull();
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({ action: "demo.complete" });
  });

  it("refuses a class that has not started", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, scheduledAt: new Date(FUTURE) });
    const result = await markDemoAttendanceAction(form({ id: "demo-1", outcome: "no_show" }));
    expect(result).toEqual({ ok: false, error: "That class has not started yet." });
    expect(db.demoBooking.update).not.toHaveBeenCalled();
  });

  it("refuses a class that is already closed", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...LIVE_BOOKING, status: "cancelled" });
    const result = await markDemoAttendanceAction(form({ id: "demo-1", outcome: "completed" }));
    expect(result).toEqual({ ok: false, error: "That demo is already closed." });
  });

  it.each(["", "cancelled", "__proto__", "constructor"])("rejects %o as an outcome", async (outcome) => {
    const result = await markDemoAttendanceAction(form({ id: "demo-1", outcome }));
    expect(result).toEqual({ ok: false, error: "Choose what happened." });
    expect(db.demoBooking.update).not.toHaveBeenCalled();
  });
});

describe("createMeetLinkAction", () => {
  const BOOKING_WITH_PEOPLE = {
    id: "demo-1",
    subject: "IB HL Physics",
    scheduledAt: new Date(FUTURE),
    status: "confirmed",
    meetLink: null,
    student: { email: "student@example.com", firstName: "Priya", lastName: null },
    tutor: { email: "tutor@example.com", firstName: "Rahul", lastName: "K" },
  };

  beforeEach(() => {
    db.demoBooking.findUnique.mockResolvedValue(BOOKING_WITH_PEOPLE);
  });

  it("stores the link and the event id when Google answers", async () => {
    h.createDemoMeeting.mockResolvedValue({ meetLink: "https://meet.google.com/abc-defg-hij", eventId: "evt-1" });

    const result = await createMeetLinkAction(form({ id: "demo-1" }));
    expect(result).toEqual({ ok: true, message: "Meet link created." });
    expect(db.demoBooking.update).toHaveBeenCalledWith({
      where: { id: "demo-1" },
      data: { meetLink: "https://meet.google.com/abc-defg-hij", meetEventId: "evt-1" },
    });
  });

  it("degrades to a message, and never invents a link, when the credentials are absent", async () => {
    // What `createDemoMeeting` returns when DCC_GOOGLE_* is not configured.
    h.createDemoMeeting.mockResolvedValue(null);

    const result = await createMeetLinkAction(form({ id: "demo-1" }));
    expect(result).toEqual({
      ok: false,
      error:
        "Google Calendar is not configured on this environment (DCC_GOOGLE_ENABLED and DCC_GOOGLE_CREDENTIALS_JSON), so no Meet link could be created. Send a link by hand for now.",
    });
    // The column stays null. This is the assertion that matters: a fabricated
    // URL would pass a smoke test and fail a real class.
    expect(db.demoBooking.update).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("keeps the event id when Google made the event but not the conference", async () => {
    h.createDemoMeeting.mockResolvedValue({ meetLink: null, eventId: "evt-2" });

    const result = await createMeetLinkAction(form({ id: "demo-1" }));
    expect(result).toMatchObject({ ok: false });
    // Stored so the next press finds the event instead of creating a second
    // calendar entry for the same class.
    expect(db.demoBooking.update).toHaveBeenCalledWith({
      where: { id: "demo-1" },
      data: { meetEventId: "evt-2" },
    });
    // And logged. This write creates a real calendar entry with two people
    // invited to it; a bare `prisma.update` here would be the one unlogged
    // mutation on the desk.
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "demo.meet_event_created",
      entityType: "DemoBooking",
      entityId: "demo-1",
    });
  });

  it("is a no-op when a link already exists", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ ...BOOKING_WITH_PEOPLE, meetLink: "https://meet.google.com/x" });
    const result = await createMeetLinkAction(form({ id: "demo-1" }));
    expect(result).toEqual({ ok: true, message: "It already has a Meet link." });
    expect(h.createDemoMeeting).not.toHaveBeenCalled();
  });

  it("invites both people, with names rather than ids, in the description", async () => {
    h.createDemoMeeting.mockResolvedValue({ meetLink: "https://meet.google.com/abc", eventId: "evt-3" });
    await createMeetLinkAction(form({ id: "demo-1" }));
    expect(h.createDemoMeeting).toHaveBeenCalledWith({
      summary: "IB Gram demo: IB HL Physics",
      description: "Demo class between Rahul K (tutor) and Priya (student).",
      startsAt: new Date(FUTURE),
      durationMinutes: 45,
      attendees: ["student@example.com", "tutor@example.com"],
    });
  });
});

describe("a demo that is already a class", () => {
  /** `tutorId` here is a Tutor id; the booking's is the tutor's User id. */
  const LESSON = {
    id: "class-1",
    tutorId: "tutor-row-1",
    studentId: "student-1",
    subject: "IB HL Physics",
    durationMinutes: 60,
    mode: "online",
  };

  beforeEach(() => {
    db.teachingSession.findFirst.mockResolvedValue(LESSON);
    db.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  });

  it("moves the class onto the new booking and makes its classroom the new join link", async () => {
    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));
    expect(result).toMatchObject({ ok: true });

    expect(db.teachingSession.updateMany).toHaveBeenCalledWith({
      where: { bookingId: "demo-1", status: "scheduled" },
      data: { status: "rescheduled" },
    });
    // On the NEW booking: that join is what folds the pair into one row on
    // the family's schedule. Pointing back, so the history shows the move.
    expect(db.teachingSession.create.mock.calls[0]![0].data).toMatchObject({
      bookingId: "demo-2",
      tutorId: "tutor-row-1",
      studentId: "student-1",
      scheduledAt: new Date(FUTURE),
      status: "scheduled",
      rescheduledFromId: "class-1",
    });
    expect(db.demoBooking.update).toHaveBeenCalledWith({ where: { id: "demo-2" }, data: { meetLink: "/studio/class-2/" } });
    // Neither side moved it and no calendar invite goes out, so both are told.
    const told = db.notification.createMany.mock.calls[0]![0].data.map((row: { userId: string }) => row.userId);
    expect(told.sort()).toEqual(["student-1", "tutor-1"]);
    expect(h.ensureStudioRoom).toHaveBeenCalledWith("class-2");
  });

  it("refuses a time the tutor is already teaching, and moves nothing", async () => {
    db.teachingSession.findMany.mockResolvedValue([
      {
        id: "other-class",
        scheduledAt: new Date(FUTURE),
        durationMinutes: 60,
        status: "scheduled",
        tutorId: "tutor-row-1",
        studentId: "someone-else",
      },
    ]);

    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("already teaching");
    expect(db.demoBooking.create).not.toHaveBeenCalled();
    expect(db.teachingSession.create).not.toHaveBeenCalled();
  });

  it("refuses when the class was moved or cancelled from a timetable meanwhile", async () => {
    // The `where` guard found nothing to release, so no second copy is made.
    db.teachingSession.updateMany.mockResolvedValue({ count: 0 });

    const result = await rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE }));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("changed while you were looking");
    expect(db.teachingSession.create).not.toHaveBeenCalled();
  });

  it("cancels the class with the booking, and charges nothing for it", async () => {
    const result = await cancelDemoAction(form({ id: "demo-1", reason: "Fees unpaid" }));

    expect(result).toEqual({ ok: true, message: "Cancelled, with the reason recorded. Its class is off both timetables." });
    const call = db.teachingSession.updateMany.mock.calls[0]![0];
    expect(call.where).toEqual({ bookingId: "demo-1", status: "scheduled" });
    expect(call.data).toMatchObject({ status: "cancelled", cancelledById: "user-me" });
    // A demo is free: a null fee is the schema's "none applied".
    expect(Object.hasOwn(call.data, "cancellationFee")).toBe(false);
  });

  it("says a classroom needs no Meet rather than offering one", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ id: "demo-1", status: "confirmed", meetLink: "/studio/class-1/" });

    const result = await createMeetLinkAction(form({ id: "demo-1" }));

    expect(result).toEqual({ ok: true, message: "It has a classroom already, so it needs no Meet." });
    expect(h.createDemoMeeting).not.toHaveBeenCalled();
  });
});

describe("every action", () => {
  it("returns an error instead of throwing when the table is missing", async () => {
    db.demoBooking.findUnique.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    const results = await Promise.all([
      rescheduleDemoAction(form({ id: "demo-1", scheduledAt: FUTURE })),
      cancelDemoAction(form({ id: "demo-1", reason: "Fees unpaid" })),
      markDemoAttendanceAction(form({ id: "demo-1", outcome: "no_show" })),
      createMeetLinkAction(form({ id: "demo-1" })),
    ]);

    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        error:
          "The demo booking columns are not available on this environment yet — the Phase 4 migration has not been run.",
      });
    }
  });

  it("asks which demo when no id is given", async () => {
    const results = await Promise.all([
      rescheduleDemoAction(form({ scheduledAt: FUTURE })),
      cancelDemoAction(form({ reason: "Fees unpaid" })),
      markDemoAttendanceAction(form({ outcome: "no_show" })),
      createMeetLinkAction(form({})),
    ]);
    for (const result of results) expect(result).toEqual({ ok: false, error: "Which demo?" });
  });
});
