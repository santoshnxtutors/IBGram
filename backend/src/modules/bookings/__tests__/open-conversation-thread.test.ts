// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * §5.4 step 3 for the demo-confirm path: the chat the backend opens when a
 * tutor accepts a demo is dual-written, exactly as `openConversation` in
 * `src/lib/chat/service.ts` does it.
 *
 *   1. Before the Phase 7 table exists, only the conversation is written.
 *   2. Once it exists, the thread and BOTH participants are upserted inside the
 *      conversation's own transaction, so the verifier's "tutoring threads =
 *      conversations" and "2 participants per thread" both hold.
 *   3. A mirror failure is still best-effort for the booking: it is logged, and
 *      the confirmation and its emails go ahead.
 *
 * The absent-table cases run first on purpose: only a positive table check is
 * cached, which is the same rule the Next app's dual-write follows.
 */

const db = {
  demoBooking: { findUnique: vi.fn(), update: vi.fn() },
  teachingSession: { updateMany: vi.fn() },
  conversation: { upsert: vi.fn() },
  thread: { upsert: vi.fn() },
  threadParticipant: { upsert: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
};

const h = { sendMail: vi.fn(), createDemoMeeting: vi.fn(), cancelDemoMeeting: vi.fn(), inTx: false };

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://www.ibgram.com/" }) }));
vi.mock("../../../lib/mail", () => ({ sendMail: h.sendMail, emailLayout: (_title: string, body: string) => body }));
vi.mock("../../../lib/google-calendar", () => ({
  createDemoMeeting: h.createDemoMeeting,
  cancelDemoMeeting: h.cancelDemoMeeting,
}));

const { updateBookingStatus } = await import("../bookings.service");

const PARTY = { firstName: "Aarav", lastName: "Shah", email: "aarav@example.com", avatarUrl: null };
const CREATED = new Date("2099-03-01T10:30:00.000Z");

const CONFIRMED = {
  id: "demo-1",
  subject: "IB Physics HL",
  scheduledAt: new Date("2099-03-02T10:30:00.000Z"),
  status: "confirmed",
  notes: null,
  meetLink: "/studio/class-9/",
  meetEventId: null,
  studentId: "student-1",
  tutorId: "tutor-user-1",
  createdAt: CREATED,
  student: { id: "student-1", ...PARTY },
  tutor: { id: "tutor-user-1", ...PARTY, firstName: "Priya", email: "priya@example.com" },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.demoBooking.findUnique.mockResolvedValue({ studentId: "student-1", tutorId: "tutor-user-1", status: "requested" });
  db.demoBooking.update.mockResolvedValue(CONFIRMED);
  db.conversation.upsert.mockResolvedValue({
    id: "convo-1",
    studentId: "student-1",
    tutorId: "tutor-user-1",
    status: "active",
    permanent: false,
    lastMessageAt: null,
    createdAt: CREATED,
  });
  db.thread.upsert.mockImplementation(async () => {
    expect(h.inTx).toBe(true);
    return { id: "thread-1" };
  });
  db.threadParticipant.upsert.mockImplementation(async () => {
    expect(h.inTx).toBe(true);
    return {};
  });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => {
    h.inTx = true;
    try {
      return await work(db);
    } finally {
      h.inTx = false;
    }
  });
  h.sendMail.mockResolvedValue(undefined);
});

describe("confirming a demo opens the chat", () => {
  it("writes only the conversation while the Thread table does not exist", async () => {
    db.$queryRaw.mockResolvedValue([{ ok: false }]);

    await updateBookingStatus("tutor-user-1", "demo-1", "confirmed");

    expect(db.conversation.upsert).toHaveBeenCalledWith({
      where: { studentId_tutorId: { studentId: "student-1", tutorId: "tutor-user-1" } },
      create: { studentId: "student-1", tutorId: "tutor-user-1", status: "active" },
      update: { status: "active" },
    });
    expect(db.thread.upsert).not.toHaveBeenCalled();
    expect(db.threadParticipant.upsert).not.toHaveBeenCalled();
  });

  it("treats a failed table check as 'not yet' rather than breaking the confirm", async () => {
    db.$queryRaw.mockRejectedValue(new Error("pool timeout"));

    await expect(updateBookingStatus("tutor-user-1", "demo-1", "confirmed")).resolves.toMatchObject({ id: "demo-1" });
    expect(db.conversation.upsert).toHaveBeenCalledTimes(1);
    expect(db.thread.upsert).not.toHaveBeenCalled();
  });

  it("mirrors the thread and both participants in the conversation's transaction", async () => {
    db.$queryRaw.mockResolvedValue([{ ok: true }]);

    await updateBookingStatus("tutor-user-1", "demo-1", "confirmed");

    expect(db.thread.upsert).toHaveBeenCalledWith({
      where: { conversationId: "convo-1" },
      create: {
        kind: "tutoring",
        status: "active",
        permanent: false,
        lastMessageAt: null,
        conversationId: "convo-1",
        createdAt: CREATED,
      },
      update: { status: "active", permanent: false },
      select: { id: true },
    });
    expect(db.threadParticipant.upsert.mock.calls.map(([args]) => args)).toEqual([
      {
        where: { threadId_userId: { threadId: "thread-1", userId: "student-1" } },
        create: { threadId: "thread-1", userId: "student-1", role: "student", joinedAt: CREATED },
        update: { role: "student" },
      },
      {
        where: { threadId_userId: { threadId: "thread-1", userId: "tutor-user-1" } },
        create: { threadId: "thread-1", userId: "tutor-user-1", role: "tutor", joinedAt: CREATED },
        update: { role: "tutor" },
      },
    ]);
  });

  it("still confirms and emails both sides when the mirror fails", async () => {
    db.$queryRaw.mockResolvedValue([{ ok: true }]);
    db.thread.upsert.mockRejectedValue(new Error("deadlock detected"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(updateBookingStatus("tutor-user-1", "demo-1", "confirmed")).resolves.toMatchObject({ id: "demo-1" });
    expect(h.sendMail).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledWith("[bookings] could not open the chat:", expect.any(Error));
    logged.mockRestore();
  });
});
