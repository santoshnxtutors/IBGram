/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The send path of a parent-tutor thread, with the database mocked: the family
 * grant and the class history are read fresh on every message, a block stays
 * silent, and a first message opens one `family` thread for the three people.
 */

const db = vi.hoisted(() => ({
  family: { findMany: vi.fn() },
  teachingSession: { findFirst: vi.fn() },
  thread: { upsert: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  threadParticipant: { createMany: vi.fn(), update: vi.fn() },
  message: { create: vi.fn() },
  $transaction: vi.fn(),
}));
const safety = vi.hoisted(() => ({ blockRefusalAmong: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/chat/safety", () => safety);
vi.mock("@/lib/student/payments", () => ({
  canOpen: (child: { allowed: readonly string[] }, needs: readonly string[]) => needs.every((key) => child.allowed.includes(key)),
  isMissingSchema: (error: unknown) => ["P2021", "P2022"].includes((error as { code?: string })?.code ?? ""),
}));

const { NOT_OPEN, parentDesk, parentThreadId, postParentMessage } = await import("../parent-threads");

const NOW = new Date("2026-12-08T10:00:00Z");
const DAY = 86_400_000;

const household = (parentPermissions: Record<string, unknown>) => [
  {
    id: "fam-1",
    name: "The Mehtas",
    members: [
      { familyId: "fam-1", userId: "stu-1", role: "student", permissions: null, joinedAt: new Date(NOW.getTime() - 60 * DAY), leftAt: null, user: { firstName: "Aarav", lastName: "Mehta" } },
      { familyId: "fam-1", userId: "par-1", role: "parent", permissions: parentPermissions, joinedAt: new Date(NOW.getTime() - 30 * DAY), leftAt: null, user: { firstName: "Neha", lastName: "Mehta" } },
    ],
  },
];

const send = (over: Partial<Parameters<typeof postParentMessage>[0]> = {}) =>
  postParentMessage({ senderId: "par-1", side: "parent", otherId: "tut-u", childId: "stu-1", body: "Is Thursday still on?", now: NOW, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  db.family.findMany.mockResolvedValue(household({ chat: true }));
  db.teachingSession.findFirst.mockResolvedValue({ id: "s-1" });
  safety.blockRefusalAmong.mockResolvedValue(null);
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => run(db));
  db.thread.findUniqueOrThrow.mockResolvedValue({
    kind: "family",
    status: "active",
    participants: [
      { userId: "par-1", role: "parent", invisible: false, leftAt: null },
      { userId: "tut-u", role: "tutor", invisible: false, leftAt: null },
    ],
  });
  db.message.create.mockResolvedValue({ id: "msg-1" });
});

describe("postParentMessage", () => {
  it("opens one family thread for the three people and files the message", async () => {
    expect(await send()).toEqual({ ok: true, messageId: "msg-1", childId: "stu-1" });

    const id = parentThreadId({ parentId: "par-1", tutorUserId: "tut-u", childId: "stu-1" });
    expect(id).toMatch(/^ptt_[A-Za-z0-9_-]{24}$/);
    expect(db.thread.upsert).toHaveBeenCalledWith({
      where: { id },
      create: { id, kind: "family", contextType: "ParentTutor", contextId: "stu-1:tut-u:par-1" },
      update: {},
    });
    expect(db.threadParticipant.createMany).toHaveBeenCalledWith({
      data: [
        { threadId: id, userId: "par-1", role: "parent" },
        { threadId: id, userId: "tut-u", role: "tutor" },
      ],
      skipDuplicates: true,
    });
    expect(db.message.create).toHaveBeenCalledWith({
      data: { threadId: id, senderId: "par-1", body: "Is Thursday still on?", kind: "text" },
      select: { id: true },
    });
    // The tutor's answer lands in the same thread.
    await send({ senderId: "tut-u", side: "tutor", otherId: "par-1", body: "Yes, 5pm." });
    expect(db.thread.upsert.mock.calls[1]![0].where.id).toBe(id);
  });

  it("refuses a parent the child has not shared messages with, the same way as a stranger", async () => {
    db.family.findMany.mockResolvedValue(household({}));
    expect(await send()).toEqual({ ok: false, error: NOT_OPEN });

    db.family.findMany.mockResolvedValue(household({ chat: true }));
    expect(await send({ senderId: "par-404" })).toEqual({ ok: false, error: NOT_OPEN });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a tutor who has never taught the child", async () => {
    db.teachingSession.findFirst.mockResolvedValue(null);
    expect(await send({ senderId: "tut-u", side: "tutor", otherId: "par-1" })).toEqual({ ok: false, error: NOT_OPEN });
    const { where } = db.teachingSession.findFirst.mock.calls[0]![0];
    expect(where).toEqual({ studentId: "stu-1", status: { not: "cancelled" }, tutor: { userId: "tut-u", deletedAt: null } });
    expect(db.message.create).not.toHaveBeenCalled();
  });

  it("keeps a block silent and writes nothing", async () => {
    safety.blockRefusalAmong.mockResolvedValue({ error: "This message could not be delivered." });
    expect(await send()).toEqual({ ok: false, error: "This message could not be delivered." });
    expect(safety.blockRefusalAmong).toHaveBeenCalledWith("par-1", ["tut-u"]);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("takes no message into a thread operations closed", async () => {
    db.thread.findUniqueOrThrow.mockResolvedValue({ kind: "family", status: "closed", participants: [] });
    expect(await send()).toMatchObject({ ok: false, error: expect.stringMatching(/closed/) });
    expect(db.message.create).not.toHaveBeenCalled();
  });

  it("answers in words before the thread tables exist", async () => {
    db.family.findMany.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    expect(await send()).toEqual({ ok: false, error: "Messages between parents and tutors are not switched on yet." });
  });
});

describe("parentDesk", () => {
  it("reads nothing for a child whose grant lacks chat", async () => {
    expect(await parentDesk("par-1", { studentId: "stu-1", name: "Aarav", allowed: ["classes", "attendance", "money"] })).toEqual({
      state: "not-shared",
    });
    expect(db.family.findMany).not.toHaveBeenCalled();
  });
});
