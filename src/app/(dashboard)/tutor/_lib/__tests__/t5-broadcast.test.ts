import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor's broadcast, and the students who blocked that tutor.
 *
 * A block tells the student "The tutor can no longer message you", and that
 * is a promise about the person. The chat and the classroom keep it by
 * refusing the send. A broadcast goes to many students at once, so it keeps it
 * by leaving the blockers out:
 *
 *   1. **No seat, no notification.** A blocker is not seated in the broadcast
 *      thread and is not in the `userIds` that `broadcast.sent` notifies and
 *      emails, which is where the tutor's text actually reaches them.
 *   2. **Nobody left means nothing sent.** An empty `userIds` names nobody,
 *      and a rule for audience "student" then reaches EVERY student.
 *   3. **The tutor is not told.** The composer said "Send to N", so the answer
 *      says N, worded exactly as a real send's would be.
 */

const db = {
  thread: { create: vi.fn() },
  threadParticipant: { createMany: vi.fn() },
  message: { create: vi.fn() },
  notificationRule: { count: vi.fn() },
  $transaction: vi.fn(),
};

const h = {
  currentTutor: vi.fn(),
  loadRoster: vi.fn(),
  blockersAmong: vi.fn(),
  dispatchEvent: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));
vi.mock("@/lib/chat/safety", () => ({ blockersAmong: h.blockersAmong }));
vi.mock("../t5-data", () => ({
  currentTutor: h.currentTutor,
  loadRoster: h.loadRoster,
  loadStudent: vi.fn(),
  loadStanding: vi.fn(),
  isMissingSchema: () => false,
  TUTOR_EVENTS: [],
}));

const { sendStudentBroadcast } = await import("../t5-actions");

const DRAFT = {
  subject: "Homework for this week",
  body: "Past paper 2 is in your class folder. Bring your working on Thursday.",
  filter: "active" as const,
};

/** A roster row as `broadcastRecipients` reads it: the student's User id. */
function student(id: string) {
  return { id, displayName: id, subject: "Physics HL", status: "active" };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.currentTutor.mockResolvedValue({
    userId: "u-tutor",
    tutorId: "tutor-row-1",
    slug: "priya-menon",
    displayName: "Priya Menon",
    currency: "INR",
  });
  h.loadRoster.mockResolvedValue({ rows: [student("s-1"), student("s-2")], subjects: ["Physics HL"], missing: false });
  h.blockersAmong.mockResolvedValue(new Set());
  h.dispatchEvent.mockResolvedValue({ rules: 1, emails: 1 });
  db.notificationRule.count.mockResolvedValue(1);
  db.thread.create.mockResolvedValue({ id: "thread-1" });
  db.threadParticipant.createMany.mockResolvedValue({ count: 1 });
  db.message.create.mockResolvedValue({ id: "m-1" });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => work(db));
});

describe("sendStudentBroadcast: the body ceiling", () => {
  it("refuses a 4,001-character body before writing a thread", async () => {
    const result = await sendStudentBroadcast({ ...DRAFT, body: "x".repeat(4001) });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("4,000") });
    expect(db.thread.create).not.toHaveBeenCalled();
  });
});

describe("sendStudentBroadcast: a student who blocked the tutor", () => {
  it("gets no seat and no notification, and the tutor still reads the full count", async () => {
    h.blockersAmong.mockResolvedValue(new Set(["s-2"]));

    const result = await sendStudentBroadcast(DRAFT);

    const seats = db.threadParticipant.createMany.mock.calls[0]![0].data as Array<{ userId: string }>;
    expect(seats.map((seat) => seat.userId)).toEqual(["s-1"]);
    expect(h.dispatchEvent.mock.calls[0]![0].payload.userIds).toEqual(["s-1"]);
    // Point 3: "Sent to 1" after "Send to 2" is how a block stops being silent.
    expect(result).toEqual({ ok: true, message: "Sent to 2 students in their messages. 1 emailed." });
  });

  it("asks with the tutor's User id, the id a block is stored against", async () => {
    // `UserBlock.blockedId` is a User id. Asking with the Tutor row id would
    // match no block at all and leave every blocker in.
    await sendStudentBroadcast(DRAFT);

    expect(h.blockersAmong).toHaveBeenCalledWith("u-tutor", ["s-1", "s-2"]);
  });

  it("writes and dispatches nothing when every recipient blocked the tutor", async () => {
    h.blockersAmong.mockResolvedValue(new Set(["s-1", "s-2"]));

    const result = await sendStudentBroadcast(DRAFT);

    expect(result.ok).toBe(true);
    // Point 2: dispatching with `userIds: []` would email the whole platform.
    expect(h.dispatchEvent).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("answers that tutor word for word as a real send, with an email rule or without one", async () => {
    for (const rules of [0, 1]) {
      h.blockersAmong.mockResolvedValue(new Set());
      h.dispatchEvent.mockResolvedValue({ rules, emails: 0 });
      const delivered = await sendStudentBroadcast(DRAFT);

      h.blockersAmong.mockResolvedValue(new Set(["s-1", "s-2"]));
      db.notificationRule.count.mockResolvedValue(rules);
      const blocked = await sendStudentBroadcast(DRAFT);

      expect(delivered.ok).toBe(true);
      expect(blocked).toEqual(delivered);
    }
    expect(db.notificationRule.count).toHaveBeenCalledWith({ where: { eventType: "broadcast.sent", enabled: true } });
  });
});
