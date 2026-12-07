import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor answering a demo, and what that does to the class.
 *
 * A confirmed demo is two rows: the `DemoBooking` the desk and the family's
 * request list read, and the `TeachingSession` both timetables, the classroom
 * and every clash check read. Each answer has to move them together:
 *
 *   1. **Accept makes the class.** It used to forward to the backend, which
 *      confirmed the booking, wrote no class and minted a Google Meet — so an
 *      accepted request was the one kind of demo missing from both timetables,
 *      with its family sent to a second room. It now confirms and attaches
 *      the class in one transaction, then opens the room, the chat and the
 *      emails, exactly as a free-slot booking does.
 *   2. **Two tabs make one class.** The `where` on the confirm is the guard;
 *      the loser is told, and nothing is attached.
 *   3. **A demo whose time has passed is not accepted.** It would land on both
 *      timetables already over, and straight into the attendance queue.
 *   4. **A demo the desk already gave a Meet keeps it.** A classroom beside it
 *      would be a second room, so it is confirmed the old way.
 *   5. **"Another time" takes the old class off the timetables** in the same
 *      transaction that retires the booking. Left `scheduled`, the old time
 *      stays on both timetables with a working room, holding the tutor's hour.
 */

const db = {
  demoBooking: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  teachingSession: { updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
  tutorAvailability: { findFirst: vi.fn() },
  $transaction: vi.fn(),
};

const h = {
  tutorContext: vi.fn(),
  attachDemoSession: vi.fn(),
  announceDemo: vi.fn(),
  fetch: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ toString: () => "session=abc" })) }));
vi.mock("../t2-data", () => ({ tutorContext: h.tutorContext, myProposals: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({
  attachDemoSession: h.attachDemoSession,
  announceDemo: h.announceDemo,
  DEMO_MINUTES: 60,
}));
vi.stubGlobal("fetch", h.fetch);

const { answerDemoAction } = await import("../t2-actions");

/** Far enough out that the real clock cannot make an assertion flake. */
const LATER = new Date("2099-03-02T10:30:00.000Z");

const REQUESTED = {
  id: "demo-1",
  status: "requested",
  subject: "IB Physics HL",
  studentId: "student-1",
  scheduledAt: LATER,
  notes: null,
  meetLink: null,
};

function form(entries: Record<string, string>) {
  const data = new FormData();
  data.set("bookingId", "demo-1");
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorContext.mockResolvedValue({
    tutorId: "tutor-row-1",
    userId: "tutor-user-1",
    displayName: "Priya Menon",
    applicant: { email: "priya@example.com" },
  });
  db.demoBooking.findFirst.mockResolvedValue(REQUESTED);
  db.demoBooking.updateMany.mockResolvedValue({ count: 1 });
  db.demoBooking.create.mockResolvedValue({ id: "demo-2" });
  db.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.user.findUnique.mockResolvedValue({ email: "aarav@example.com", firstName: "Aarav", lastName: "Shah" });
  db.tutorAvailability.findFirst.mockResolvedValue({ timezone: "Asia/Dubai" });
  // Interactive transactions run against the same mock; the array form is a
  // batch of writes that were already issued.
  db.$transaction.mockImplementation(async (work: unknown) =>
    typeof work === "function" ? (work as (tx: typeof db) => unknown)(db) : Promise.all(work as unknown[]),
  );
  h.attachDemoSession.mockResolvedValue("class-9");
  h.announceDemo.mockResolvedValue({ chatOpened: true, studentEmailed: true, tutorEmailed: true });
  h.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
});

describe("answerDemoAction: accept", () => {
  it("confirms the booking and writes its class in one transaction, then opens the room", async () => {
    const result = await answerDemoAction(form({ choice: "accept" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.demoBooking.updateMany).toHaveBeenCalledWith({
      where: { id: "demo-1", tutorId: "tutor-user-1", status: "requested", meetLink: null },
      data: { status: "confirmed" },
    });
    // The Tutor id for the class and the User id for the booking: the two are
    // different tables' ids, and mixing them puts the class on nobody's week.
    expect(h.attachDemoSession).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        bookingId: "demo-1",
        tutorId: "tutor-row-1",
        tutorUserId: "tutor-user-1",
        studentId: "student-1",
        studentName: "Aarav Shah",
        durationMinutes: 60,
        zone: "Asia/Dubai",
      }),
    );
    expect(h.announceDemo).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "class-9" }));
    // No backend call: that path mints the Meet this replaces.
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("makes one class when a second tab accepts the same demo", async () => {
    db.demoBooking.updateMany.mockResolvedValue({ count: 0 });

    const result = await answerDemoAction(form({ choice: "accept" }));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("changed while you were looking");
    expect(h.attachDemoSession).not.toHaveBeenCalled();
    expect(h.announceDemo).not.toHaveBeenCalled();
  });

  it("refuses a demo whose time has already passed", async () => {
    db.demoBooking.findFirst.mockResolvedValue({ ...REQUESTED, scheduledAt: new Date("2020-03-02T10:30:00.000Z") });

    const result = await answerDemoAction(form({ choice: "accept" }));

    expect(result.ok).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("confirms a demo the desk gave a Meet through the backend, without a second room", async () => {
    db.demoBooking.findFirst.mockResolvedValue({ ...REQUESTED, meetLink: "https://meet.google.com/abc-defg-hij" });

    const result = await answerDemoAction(form({ choice: "accept" }));

    expect(result).toMatchObject({ ok: true });
    expect(JSON.parse(h.fetch.mock.calls[0]![1].body)).toEqual({ status: "confirmed" });
    expect(h.attachDemoSession).not.toHaveBeenCalled();
  });
});

describe("answerDemoAction: another time", () => {
  it("retires the old class with the old booking, in the same transaction", async () => {
    db.demoBooking.findFirst.mockResolvedValue({ ...REQUESTED, status: "confirmed", meetLink: "/studio/class-1/" });

    const result = await answerDemoAction(form({ choice: "propose", at: "2099-03-09T10:30:00.000Z" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.teachingSession.updateMany).toHaveBeenCalledWith({
      where: { bookingId: "demo-1", status: "scheduled" },
      data: { status: "rescheduled" },
    });
    // One batch: the booking retired, its successor, and the class released.
    expect(db.$transaction.mock.calls[0]![0]).toHaveLength(3);
  });
});
