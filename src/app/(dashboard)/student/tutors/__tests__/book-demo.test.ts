import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Booking a free demo straight into a tutor's open hours.
 *
 * This replaced request-and-wait: a time inside the tutor's real windows is a
 * class the moment the family presses Book, with nobody confirming it by hand.
 * So the checks a person used to make are made in code, and these are the
 * failures that would have shipped looking fine:
 *
 *   1. **A booked demo is a class, not only a booking.** Without the
 *      `TeachingSession` there is no room — `ensureStudioRoom` keys on the
 *      session — and the demo is on neither timetable.
 *   2. **The two id spaces.** `DemoBooking.tutorId` is the tutor's User id and
 *      `TeachingSession.tutorId` their Tutor id. Swapping them writes rows that
 *      type-check and point at nothing.
 *   3. **The clash is read under the lock.** Two families on one free hour
 *      would otherwise both read it as free; and a tutor's older Meet demo, a
 *      `DemoBooking` with no class, holds its hour like any class.
 *   4. **Only "outside the hours" becomes a request.** That is how families
 *      always booked; a taken hour or a closure is refused instead, because a
 *      request for it only queues a "no" for the tutor to type.
 *   5. **The request path's gates hold here too.** §S6's consent rule, a tutor
 *      with no login, and a tutor who blocked this account — silently.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const tx = {
  $queryRaw: vi.fn(),
  teachingSession: { findMany: vi.fn(), create: vi.fn() },
  demoBooking: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  demoRequest: { create: vi.fn() },
  notification: { create: vi.fn() },
};

const db = {
  tutor: { findFirst: vi.fn() },
  tutorAvailability: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn() },
  teachingHoliday: { findMany: vi.fn() },
  $transaction: vi.fn(),
};

const h = {
  getServerUser: vi.fn(),
  minorConsentFor: vi.fn(),
  blockRefusal: vi.fn(),
  announceDemo: vi.fn(),
  requestGuardianConsent: vi.fn(),
  recordGuardianRequest: vi.fn(),
  emailGuardianLink: vi.fn(),
  guardianCapReached: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn() }));
vi.mock("@/lib/chat/service", () => ({ MESSAGE_MAX: 4000, openConversation: vi.fn(), postMessage: vi.fn() }));
vi.mock("@/lib/chat/safety", () => ({ blockRefusal: h.blockRefusal }));
vi.mock("@/lib/booking/checkout-loader", () => ({ minorConsentFor: h.minorConsentFor }));
vi.mock("@/lib/student/guardian-consent", () => ({
  GUARDIAN_CAP_MESSAGE: "Too many today.",
  requestGuardianConsent: h.requestGuardianConsent,
  recordGuardianRequest: h.recordGuardianRequest,
  emailGuardianLink: h.emailGuardianLink,
  guardianCapReached: h.guardianCapReached,
}));
// The real `attachDemoSession`, so its writes land on `tx` and are asserted;
// only the after-commit mail and chat are stubbed.
vi.mock("@/lib/studio/demo-booking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/studio/demo-booking")>()),
  announceDemo: h.announceDemo,
}));

const { bookDemo, requestATutorChange } = await import("../actions");

/** Tuesday 1 December 2026, 08:00 UTC. */
const NOW = new Date("2026-12-01T08:00:00.000Z");
/** Thursday 3 December, 15:30 in Kolkata — inside the 15:00–18:00 slot below. */
const INSIDE = "2026-12-03T10:00:00.000Z";
/** The same Thursday at 19:30 in Kolkata, after the slot has closed. */
const AFTER_HOURS = "2026-12-03T14:00:00.000Z";

const TUTOR = {
  id: "t-1",
  userId: "u-t-1",
  displayName: "Priya Menon",
  acceptingStudents: true,
  owner: { email: "priya@example.com" },
};

const THURSDAY_AFTERNOON = {
  dayOfWeek: 4,
  startTime: "15:00",
  endTime: "18:00",
  timezone: "Asia/Kolkata",
  isActive: true,
  effectiveFrom: null,
  effectiveTo: null,
};

const ask = (scheduledAt = INSIDE) =>
  bookDemo({ tutorId: "t-1", subject: "IB Maths AA HL", scheduledAt, notes: "Stuck on vectors" });

beforeEach(() => {
  vi.clearAllMocks();
  // Only `Date` is faked: the clock decides "in the future", the promises
  // underneath must still resolve.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);

  h.getServerUser.mockResolvedValue({ id: "u-s-1", email: "aarav@example.com", firstName: "Aarav", lastName: "Sharma" });
  // The default most accounts hold today: no date of birth on file.
  h.minorConsentFor.mockResolvedValue({ ok: false, code: "AGE_UNKNOWN", ask: "date-of-birth", message: "We need a date of birth." });
  h.blockRefusal.mockResolvedValue(null);
  h.announceDemo.mockResolvedValue({ chatOpened: true, studentEmailed: true, tutorEmailed: true });
  h.guardianCapReached.mockResolvedValue(false);
  h.recordGuardianRequest.mockResolvedValue("tok-1");
  h.emailGuardianLink.mockResolvedValue(true);
  h.requestGuardianConsent.mockResolvedValue(true);

  db.tutor.findFirst.mockResolvedValue(TUTOR);
  db.tutorAvailability.findMany.mockResolvedValue([THURSDAY_AFTERNOON]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([]);
  db.teachingHoliday.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx));

  tx.$queryRaw.mockResolvedValue([]);
  tx.teachingSession.findMany.mockResolvedValue([]);
  tx.teachingSession.create.mockResolvedValue({ id: "s-1" });
  tx.demoBooking.findMany.mockResolvedValue([]);
  tx.demoBooking.create.mockResolvedValue({ id: "b-1" });
  tx.demoBooking.update.mockResolvedValue({ id: "b-1" });
  tx.demoRequest.create.mockResolvedValue({ id: "r-1" });
  tx.notification.create.mockResolvedValue({ id: "n-1" });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Nothing about the demo reached the database. */
function nothingWritten() {
  expect(tx.demoBooking.create).not.toHaveBeenCalled();
  expect(tx.teachingSession.create).not.toHaveBeenCalled();
  expect(tx.demoRequest.create).not.toHaveBeenCalled();
}

describe("bookDemo — a time inside the tutor's hours", () => {
  it("books it as a class with a classroom, in both id spaces", async () => {
    // Points 1 and 2. The consent default above is AGE_UNKNOWN, which the
    // request path lets through, so this booking also proves the gate agrees.
    const reply = await ask();

    expect(reply).toMatchObject({ kind: "booked", sessionId: "s-1", studioHref: "/studio/s-1/", minutes: 60 });

    expect(tx.demoBooking.create.mock.calls[0]![0].data).toMatchObject({
      studentId: "u-s-1",
      tutorId: "u-t-1",
      status: "confirmed",
      scheduledAt: new Date(INSIDE),
      notes: "Stuck on vectors",
    });
    expect(tx.demoRequest.create.mock.calls[0]![0].data).toMatchObject({
      tutorId: "t-1",
      status: "scheduled",
      demoBookingId: "b-1",
    });
    expect(tx.teachingSession.create.mock.calls[0]![0].data).toMatchObject({
      bookingId: "b-1",
      tutorId: "t-1",
      studentId: "u-s-1",
      durationMinutes: 60,
      status: "scheduled",
      mode: "online",
    });
    // Every older reader of the booking's join link lands in the same room.
    expect(tx.demoBooking.update.mock.calls[0]![0]).toEqual({
      where: { id: "b-1" },
      data: { meetLink: "/studio/s-1/" },
    });
    expect(tx.notification.create.mock.calls[0]![0].data).toMatchObject({ userId: "u-t-1", href: "/tutor/schedule" });
    expect(h.announceDemo.mock.calls[0]![0]).toMatchObject({
      sessionId: "s-1",
      zone: "Asia/Kolkata",
      tutor: { userId: "u-t-1", email: "priya@example.com" },
    });
  });

  it("takes the tutor's row lock before it reads the hour", async () => {
    // Point 3. Read first and lock after, and two families both see a free
    // hour — the lock only serialises them if it comes before the read.
    await ask();

    const locked = tx.$queryRaw.mock.invocationCallOrder[0]!;
    expect(locked).toBeLessThan(tx.teachingSession.findMany.mock.invocationCallOrder[0]!);
    expect(locked).toBeLessThan(tx.demoBooking.create.mock.invocationCallOrder[0]!);
  });
});

describe("bookDemo — an hour somebody already holds", () => {
  it("refuses an hour another class holds, and writes nothing", async () => {
    tx.teachingSession.findMany.mockResolvedValue([
      {
        id: "s-other",
        scheduledAt: new Date("2026-12-03T10:30:00.000Z"),
        durationMinutes: 60,
        status: "scheduled",
        tutorId: "t-1",
        studentId: "u-other",
      },
    ]);

    const reply = await ask();

    expect(reply).toEqual({
      kind: "refused",
      message: "Priya already has a class at that time. Pick another time inside their hours.",
    });
    nothingWritten();
  });

  it("counts the tutor's older Meet demo as busy", async () => {
    // Point 3. That booking names the tutor by User id; untranslated, it is
    // somebody else's demo and the hour reads as free.
    tx.demoBooking.findMany.mockResolvedValue([
      { id: "b-old", scheduledAt: new Date(INSIDE), tutorId: "u-t-1", studentId: "u-other" },
    ]);

    const reply = await ask();

    expect(reply.kind).toBe("refused");
    nothingWritten();
  });

  it("refuses a closure by its name rather than as a request", async () => {
    // Point 4. A request on a day nobody teaches is a "no" waiting to be typed.
    db.teachingHoliday.findMany.mockResolvedValue([
      {
        id: "h-1",
        scope: "platform",
        tutorId: null,
        studentId: null,
        name: "Founders' Day",
        startDate: "2026-12-03",
        endDate: "2026-12-03",
        timezone: "Asia/Kolkata",
        startTime: null,
        endTime: null,
        isActive: true,
      },
    ]);

    const reply = await ask();

    expect(reply).toEqual({ kind: "refused", message: "Priya is not teaching then (Founders' Day). Pick another day." });
    nothingWritten();
  });
});

describe("bookDemo — what becomes a request", () => {
  it("sends a time outside the tutor's hours down the request path", async () => {
    // Point 4. Nothing is written here: the sheet then calls the request
    // path, which stays the one place a request is made.
    const reply = await ask(AFTER_HOURS);

    expect(reply.kind).toBe("request");
    expect(reply.message).toContain("outside Priya's open hours");
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    nothingWritten();
  });

  it("sends a tutor with no login to the team, before any slot is judged", async () => {
    // Point 5. `ensureStudioRoom` cannot seat them, so there is no room to
    // promise and no reason to read their hours.
    db.tutor.findFirst.mockResolvedValue({ ...TUTOR, userId: null, owner: null });

    const reply = await ask();

    expect(reply.kind).toBe("request");
    expect(reply.message).toContain("our team will confirm");
    expect(db.tutorAvailability.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("never books into a tutor who has blocked this account, and does not say so", async () => {
    // Point 5. A block is silent, so the sentence is the one any request gets.
    h.blockRefusal.mockResolvedValue({ error: "This message could not be delivered." });

    const blocked = await ask();
    h.blockRefusal.mockResolvedValue(null);
    db.tutor.findFirst.mockResolvedValue({ ...TUTOR, acceptingStudents: false });
    const paused = await ask();

    expect(blocked).toEqual(paused);
    expect(blocked.kind).toBe("request");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("treats a tutor with no weekly hours as unbookable, not as free all week", async () => {
    db.tutorAvailability.findMany.mockResolvedValue([]);

    const reply = await ask();

    expect(reply.kind).toBe("request");
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("bookDemo — refusals before anything is read", () => {
  it("asks a known minor with nothing on record for a parent or guardian, and books nothing yet", async () => {
    // Phase 14: the sheet collects the guardian's email and tick instead of a
    // dead end. Only AGE_UNKNOWN passes without it, as on the request path.
    h.minorConsentFor.mockResolvedValue({
      ok: false,
      code: "CONSENT_MISSING",
      ask: "parent-consent",
      message: "A parent or guardian has to agree first.",
    });

    const reply = await ask();

    expect(reply).toMatchObject({ kind: "refused", guardian: true });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a withdrawn agreement with the gate's own sentence, whatever the sheet sends", async () => {
    h.minorConsentFor.mockResolvedValue({
      ok: false,
      code: "CONSENT_WITHDRAWN",
      ask: "parent-consent",
      message: "The agreement was withdrawn.",
    });

    const reply = await ask();

    expect(reply).toEqual({ kind: "refused", message: "The agreement was withdrawn." });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a time that has already passed", async () => {
    const reply = await ask("2026-11-30T10:00:00.000Z");

    expect(reply).toEqual({ kind: "refused", message: "Please pick a time in the future." });
    expect(db.tutor.findFirst).not.toHaveBeenCalled();
  });

  it("answers a failed write with a sentence, not a thrown digest", async () => {
    tx.teachingSession.create.mockRejectedValue(Object.assign(new Error("boom"), { code: "P2003" }));

    const reply = await ask();

    expect(reply).toEqual({
      kind: "refused",
      message: "We could not book that. Please try again, or message the team.",
    });
    expect(h.announceDemo).not.toHaveBeenCalled();
  });
});

describe("bookDemo — a guardian's email from the sheet", () => {
  // Audit: the sheet wrote a permanent `granted` agreement from any email the
  // student typed, and that row also cleared the paid-package gate. Now it is
  // a pending request the guardian confirms from an emailed link.
  const guardian = () =>
    bookDemo({
      tutorId: "t-1",
      subject: "IB Maths AA HL",
      scheduledAt: INSIDE,
      guardianEmail: " Mum@Example.com ",
      guardianConsent: true,
    });

  beforeEach(() => {
    h.minorConsentFor.mockResolvedValue({
      ok: false,
      code: "CONSENT_MISSING",
      ask: "parent-consent",
      message: "A parent or guardian has to agree first.",
    });
  });

  it("asks the guardian to confirm, writes no agreement itself, and still books the free demo", async () => {
    const reply = await guardian();

    // The request is written with the booking, and the email goes after the commit.
    expect(h.recordGuardianRequest).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ studentId: "u-s-1", guardianEmail: "mum@example.com" }),
    );
    expect(h.emailGuardianLink).toHaveBeenCalledWith(
      expect.objectContaining({ token: "tok-1", guardianEmail: "mum@example.com" }),
    );
    expect(h.emailGuardianLink.mock.invocationCallOrder[0]).toBeGreaterThan(
      tx.demoBooking.create.mock.invocationCallOrder[0]!,
    );
    expect(reply.kind).toBe("booked");
    expect(reply.message).toContain("emailed mum@example.com");
    const created = tx.demoBooking.create.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined;
    expect(created?.data).not.toHaveProperty("guardianConsentAt");
  });

  it("says so when the guardian's email did not go, and what the student can do instead", async () => {
    // Review: the reply said "We have emailed" whatever the send returned.
    h.emailGuardianLink.mockResolvedValue(false);

    const reply = await guardian();

    expect(reply.kind).toBe("booked");
    expect(reply.message).not.toContain("We have emailed");
    expect(reply.message).toContain("We could not email mum@example.com");
    expect(reply.message).toContain("Parent and family on your Account page");
  });

  it("books nothing when the daily cap is reached, before the slot is read", async () => {
    h.guardianCapReached.mockResolvedValue(true);

    expect(await guardian()).toEqual({ kind: "refused", message: "Too many today." });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(h.recordGuardianRequest).not.toHaveBeenCalled();
    expect(h.requestGuardianConsent).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("neither writes a request nor emails the guardian when the hour is taken", async () => {
    // Review: the guardian was emailed "Asha booked a free demo" and the
    // day's cap spent before the slot was checked, on every refused try.
    tx.teachingSession.findMany.mockResolvedValue([
      { id: "s-x", scheduledAt: new Date(INSIDE), durationMinutes: 60, status: "scheduled", tutorId: "t-1", studentId: "u-x" },
    ]);

    expect((await guardian()).kind).toBe("refused");
    expect(h.recordGuardianRequest).not.toHaveBeenCalled();
    expect(h.requestGuardianConsent).not.toHaveBeenCalled();
    expect(h.emailGuardianLink).not.toHaveBeenCalled();
  });

  it("emails nobody when the booking fails to write", async () => {
    tx.teachingSession.create.mockRejectedValue(new Error("boom"));

    expect((await guardian()).message).toBe("We could not book that. Please try again, or message the team.");
    expect(h.requestGuardianConsent).not.toHaveBeenCalled();
    expect(h.emailGuardianLink).not.toHaveBeenCalled();
  });

  it("writes the request before a request reply, because the request path's own gate reads it", async () => {
    const reply = await bookDemo({
      tutorId: "t-1",
      subject: "IB Maths AA HL",
      scheduledAt: AFTER_HOURS,
      guardianEmail: "mum@example.com",
      guardianConsent: true,
    });

    expect(reply.kind).toBe("request");
    expect(h.requestGuardianConsent).toHaveBeenCalledWith(expect.objectContaining({ guardianEmail: "mum@example.com" }));
    expect(h.recordGuardianRequest).not.toHaveBeenCalled();
  });
});

describe("requestATutorChange — only about the student's own tutor", () => {
  it("looks the tutor up through this student's classes or packages, with a bounded subject", async () => {
    db.tutor.findFirst.mockResolvedValue(null);

    const reply = await requestATutorChange({ tutorId: "t-9", subject: "x".repeat(500), reasonCode: "too-expensive" });

    expect(reply).toEqual({ ok: false, message: "We could not find that tutor among yours." });
    expect(db.tutor.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "t-9",
          OR: [
            { teachingSessions: { some: { studentId: "u-s-1" } } },
            { tuitionPackages: { some: { studentId: "u-s-1" } } },
          ],
        }),
      }),
    );
  });

  it("refuses a tutor account before any lookup", async () => {
    h.getServerUser.mockResolvedValue({ id: "u-t-1", email: "priya@example.com", accountType: "tutor" });

    expect((await requestATutorChange({ tutorId: "t-1", reasonCode: "too-expensive" })).ok).toBe(false);
    expect(db.tutor.findFirst).not.toHaveBeenCalled();
  });
});
