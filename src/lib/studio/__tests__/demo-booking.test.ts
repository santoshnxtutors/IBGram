import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What every confirmed demo gets, whoever booked it — a family taking a free
 * slot, or the admin desk.
 *
 *   1. **The class carries the booking.** `bookingId` is what folds the demo
 *      and its class into one row on the student's schedule; without it the
 *      family sees their first lesson twice, and counts it twice.
 *   2. **The booking's join link is the classroom.** The admin desk, the demo
 *      panel on /tutor/schedule and the backend's accept path all read
 *      `DemoBooking.meetLink`. Left empty, each of them opens a different room.
 *   3. **After the commit, nothing undoes the class.** A room, chat or mail
 *      failure is reported, never thrown: the demo is already on both
 *      timetables, and the room is provisioned again at join.
 *   4. **What people typed is escaped.** The subject and both names land in an
 *      email the other party opens.
 */

const h = {
  ensureStudioRoom: vi.fn(),
  openConversation: vi.fn(),
  sendGuardedEmail: vi.fn(),
  templateRow: vi.fn(),
};

vi.mock("../provision", () => ({ ensureStudioRoom: h.ensureStudioRoom }));
vi.mock("@/lib/chat/service", () => ({ openConversation: h.openConversation }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));
vi.mock("@/lib/db", () => ({ prisma: { emailTemplate: { findFirst: h.templateRow } } }));

const { announceDemo, attachDemoSession } = await import("../demo-booking");

const tx = {
  teachingSession: { create: vi.fn() },
  demoBooking: { update: vi.fn() },
  notification: { create: vi.fn() },
};

const STARTS = new Date("2026-12-03T10:00:00.000Z");

const announce = (over: Partial<Parameters<typeof announceDemo>[0]> = {}) =>
  announceDemo({
    sessionId: "s-9",
    subject: "IB Physics HL",
    startsAt: STARTS,
    minutes: 60,
    zone: "Asia/Kolkata",
    student: { id: "u-s", email: "aarav@example.com", name: "Aarav Sharma" },
    tutor: { userId: "u-t", email: "priya@example.com", name: "Priya Menon" },
    ...over,
  });

/** The `sendGuardedEmail` input for one recipient. */
const mailTo = (address: string) =>
  h.sendGuardedEmail.mock.calls.map((call) => call[0]).find((input) => input.to === address);

beforeEach(() => {
  vi.clearAllMocks();
  tx.teachingSession.create.mockResolvedValue({ id: "s-9" });
  tx.demoBooking.update.mockResolvedValue({ id: "b-9" });
  tx.notification.create.mockResolvedValue({ id: "n-9" });
  h.ensureStudioRoom.mockResolvedValue({ ok: true, roomId: "room-9" });
  h.openConversation.mockResolvedValue({ id: "c-9" });
  h.sendGuardedEmail.mockResolvedValue({ ok: true });
  h.templateRow.mockResolvedValue(null);
});

describe("attachDemoSession", () => {
  it("writes the class against the booking and makes the classroom its join link", async () => {
    // Points 1 and 2.
    const id = await attachDemoSession(tx as never, {
      bookingId: "b-9",
      tutorId: "t-9",
      tutorUserId: "u-t",
      studentId: "u-s",
      studentName: "Aarav Sharma",
      subject: "IB Physics HL",
      scheduledAt: STARTS,
      durationMinutes: 60,
      createdById: "u-s",
      zone: "Asia/Kolkata",
    });

    expect(id).toBe("s-9");
    expect(tx.teachingSession.create.mock.calls[0]![0].data).toMatchObject({
      bookingId: "b-9",
      tutorId: "t-9",
      studentId: "u-s",
      status: "scheduled",
      durationMinutes: 60,
    });
    expect(tx.demoBooking.update.mock.calls[0]![0]).toEqual({ where: { id: "b-9" }, data: { meetLink: "/studio/s-9/" } });
    // Nobody pressed Accept, so this row is how the tutor hears — in their
    // own zone, named, because "16:00" alone is two different instants.
    const note = tx.notification.create.mock.calls[0]![0].data;
    expect(note).toMatchObject({ userId: "u-t", priority: "urgent", subjectType: "TeachingSession", subjectId: "s-9" });
    expect(note.body).toContain("15:30 (Asia/Kolkata)");
  });
});

describe("announceDemo", () => {
  it("opens the room and the chat, and sends both sides the classroom", async () => {
    const result = await announce();

    expect(result).toEqual({ chatOpened: true, studentEmailed: true, tutorEmailed: true });
    expect(h.ensureStudioRoom).toHaveBeenCalledWith("s-9");
    expect(h.openConversation).toHaveBeenCalledWith("u-s", "u-t");

    for (const address of ["aarav@example.com", "priya@example.com"]) {
      const mail = mailTo(address)!;
      expect(mail.text).toContain("/studio/s-9/");
      // Point 2, in the inbox: a Meet anywhere in it is a second room.
      expect(mail.html).not.toContain("Meet");
    }
  });

  it("puts the calendar entry in both emails, pointing at this class's room", async () => {
    await announce();

    for (const address of ["aarav@example.com", "priya@example.com"]) {
      const [invite] = mailTo(address)!.attachments ?? [];
      expect(invite).toMatchObject({ filename: "ibgram-demo.ics", contentType: expect.stringContaining("text/calendar") });
      expect(invite!.content).toContain("UID:s-9@ibgram.com");
      expect(invite!.content).toContain("DTSTART:20261203T100000Z");
      expect(invite!.content).toContain("/studio/s-9/");
    }
  });

  it("sends a new account's password to the student and to nobody else", async () => {
    await announce({ credentials: { email: "aarav@example.com", password: "Xk28fqRa" } });

    expect(mailTo("aarav@example.com")!.text).toContain("Xk28fqRa");
    expect(mailTo("priya@example.com")!.text).not.toContain("Xk28fqRa");
  });

  it("uses an edited template, except where it would drop a new password", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.templateRow.mockResolvedValue({ subject: "Edited {{subject}}", bodyHtml: "<p>{{lead}}</p>", bodyText: "{{lead}}" });

    await announce({ credentials: { email: "aarav@example.com", password: "Xk28fqRa" } });

    expect(mailTo("priya@example.com")!.subject).toBe("Edited IB Physics HL");
    expect(mailTo("aarav@example.com")!.text).toContain("Xk28fqRa");
  });

  it("reports a failed room or chat instead of throwing", async () => {
    // Point 3.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.ensureStudioRoom.mockRejectedValue(new Error("database unreachable"));
    h.openConversation.mockRejectedValue(new Error("database unreachable"));

    await expect(announce()).resolves.toEqual({ chatOpened: false, studentEmailed: true, tutorEmailed: true });
    expect(h.sendGuardedEmail).toHaveBeenCalledTimes(2);
  });

  it("escapes the subject and the names before they reach the HTML", async () => {
    // Point 4. The subject is free text from the booking form, mailed to the tutor.
    await announce({ subject: "<img src=x onerror=alert(1)>" });

    const html = mailTo("priya@example.com")!.html;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
