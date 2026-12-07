// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `updateBookingStatus` and the class behind a demo.
 *
 * A demo with a classroom is two rows: this `DemoBooking`, and the
 * `TeachingSession` joined to it by `bookingId` that both timetables, the room
 * and every clash check read. The tutor's Decline (from /tutor/work and from
 * the demo panel) and the family's Cancel both arrive here, so:
 *
 *   1. **Cancelling the booking cancels its class, in one transaction.** It
 *      used to cancel only the booking, leaving a ghost class on both
 *      timetables with a working room that still held the tutor's hour.
 *   2. **A closed demo is not revived.** Confirming a cancelled booking would
 *      put it back on the desk while its class stays cancelled — the same
 *      split from the other side.
 *   3. **A classroom path is mailed as a full URL, and no Meet is minted.** The
 *      classroom is stored as `/studio/<id>/`, which means nothing in an inbox,
 *      and a Meet beside it is a second room.
 */

const db = {
  demoBooking: { findUnique: vi.fn(), update: vi.fn() },
  teachingSession: { updateMany: vi.fn() },
  conversation: { upsert: vi.fn() },
  $transaction: vi.fn(),
};

const h = { sendMail: vi.fn(), createDemoMeeting: vi.fn(), cancelDemoMeeting: vi.fn() };

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://www.ibgram.com/" }) }));
vi.mock("../../../lib/mail", () => ({ sendMail: h.sendMail, emailLayout: (_title: string, body: string) => body }));
vi.mock("../../../lib/google-calendar", () => ({
  createDemoMeeting: h.createDemoMeeting,
  cancelDemoMeeting: h.cancelDemoMeeting,
}));

const { updateBookingStatus } = await import("../bookings.service");

const PARTY = { firstName: "Aarav", lastName: "Shah", email: "aarav@example.com", avatarUrl: null };

function row(over: Record<string, unknown> = {}) {
  return {
    id: "demo-1",
    subject: "IB Physics HL",
    scheduledAt: new Date("2099-03-02T10:30:00.000Z"),
    status: "cancelled",
    notes: null,
    meetLink: null,
    meetEventId: null,
    studentId: "student-1",
    tutorId: "tutor-user-1",
    createdAt: new Date("2099-03-01T10:30:00.000Z"),
    student: { id: "student-1", ...PARTY },
    tutor: { id: "tutor-user-1", ...PARTY, firstName: "Priya", email: "priya@example.com" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.demoBooking.findUnique.mockResolvedValue({ studentId: "student-1", tutorId: "tutor-user-1", status: "confirmed" });
  db.demoBooking.update.mockResolvedValue(row());
  db.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => work(db));
  h.sendMail.mockResolvedValue(undefined);
});

describe("cancelling a demo", () => {
  it("cancels its class in the same transaction when the tutor declines", async () => {
    await updateBookingStatus("tutor-user-1", "demo-1", "cancelled");

    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.teachingSession.updateMany).toHaveBeenCalledWith({
      where: { bookingId: "demo-1", status: "scheduled" },
      data: expect.objectContaining({
        status: "cancelled",
        cancelledById: "tutor-user-1",
        cancellationNote: "Demo declined by the tutor.",
      }),
    });
  });

  it("does the same when the family cancels, and says who did", async () => {
    await updateBookingStatus("student-1", "demo-1", "cancelled");

    expect(db.teachingSession.updateMany.mock.calls[0]![0].data).toMatchObject({
      cancelledById: "student-1",
      cancellationNote: "Demo cancelled by the student.",
    });
  });

  it("leaves the class alone when the demo is only marked done", async () => {
    // Attendance on the class is the tutor's own mark; this is the desk's word.
    db.demoBooking.update.mockResolvedValue(row({ status: "completed" }));

    await updateBookingStatus("tutor-user-1", "demo-1", "completed");

    expect(db.teachingSession.updateMany).not.toHaveBeenCalled();
  });
});

describe("a closed demo", () => {
  it("cannot be confirmed again", async () => {
    db.demoBooking.findUnique.mockResolvedValue({ studentId: "student-1", tutorId: "tutor-user-1", status: "cancelled" });

    await expect(updateBookingStatus("tutor-user-1", "demo-1", "confirmed")).rejects.toMatchObject({
      statusCode: 409,
      code: "DEMO_CLOSED",
    });
    expect(db.demoBooking.update).not.toHaveBeenCalled();
  });
});

describe("confirming a demo that already has a classroom", () => {
  it("mails the classroom as a full URL and mints no Meet", async () => {
    db.demoBooking.update.mockResolvedValue(row({ status: "confirmed", meetLink: "/studio/class-9/" }));

    await updateBookingStatus("tutor-user-1", "demo-1", "confirmed");

    expect(h.createDemoMeeting).not.toHaveBeenCalled();
    for (const [mail] of h.sendMail.mock.calls) {
      expect(mail.html).toContain('href="https://www.ibgram.com/studio/class-9/"');
      expect(mail.html).not.toContain('href="/studio/');
    }
    expect(h.sendMail).toHaveBeenCalledTimes(2);
  });
});
