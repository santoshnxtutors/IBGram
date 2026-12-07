import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Report, block, and the send-path check that makes a block mean anything.
 *
 * The failures this file exists for all look fine on screen:
 *
 *   1. **The block runs the wrong way.** `UserBlock` is one-directional: A
 *      blocking B stops B reaching A. A check keyed the other way round stops
 *      the child who pressed Block from writing to anybody, and lets the tutor
 *      they blocked carry on — the exact opposite, and every type still checks.
 *   2. **A report that saved without its event.** The row would sit in a table
 *      while nobody was told, and the reporter would have been thanked for an
 *      escalation that never happened. The event is written in the same
 *      transaction as the report, and dispatched after it.
 *   3. **The abusive text copied into a notification.** Whatever is in the
 *      event payload can reach every staff inbox and an email body. The reason
 *      and a link are enough to act on; the message itself stays where it is.
 *   4. **A double tap pages the safety rota twice.** The unique keys make the
 *      second press a no-op, and a no-op must not write a second event.
 *   5. **A missing table takes messaging down.** On an environment the safety
 *      migration has not reached, nobody has blocked anybody — that is true,
 *      and the send path must keep working.
 */

const db = vi.hoisted(() => ({
  message: { findUnique: vi.fn() },
  userBlock: { findUnique: vi.fn(), findMany: vi.fn(), createMany: vi.fn() },
  messageReport: { createMany: vi.fn() },
  eventLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));
const dispatchEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent }));

const { BLOCKED_SEND, blockersAmong, blockRefusal, fileReport } = await import("../safety");

const STUDENT = "u-student";
const TUTOR = "u-tutor";
const OPS = "u-ops";
const CONVO = { studentId: STUDENT, tutorId: TUTOR };

/** A Postgres "relation does not exist", as the raw driver reports it. */
const missingTable = Object.assign(new Error("relation does not exist"), { code: "42P01" });

function message(over: Record<string, unknown> = {}) {
  return { senderId: TUTOR, kind: "text", threadId: "t-1", conversation: CONVO, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.messageReport.createMany.mockResolvedValue({ count: 1 });
  db.userBlock.createMany.mockResolvedValue({ count: 1 });
  db.eventLog.create.mockResolvedValue({ id: "ev-1" });
  db.message.findUnique.mockResolvedValue(message());
});

/* ------------------------------------------------------------ blockRefusal */

describe("blockRefusal", () => {
  it("asks whether the RECIPIENT blocked the sender, not the other way round", async () => {
    db.userBlock.findUnique.mockResolvedValue({ id: "b-1" });

    // The tutor is sending to the student; the student is the one who blocks.
    expect(await blockRefusal(TUTOR, CONVO)).toEqual({ error: BLOCKED_SEND });
    expect(db.userBlock.findUnique).toHaveBeenCalledWith({
      where: { blockerId_blockedId: { blockerId: STUDENT, blockedId: TUTOR } },
      select: { id: true },
    });
  });

  it("lets the person who blocked keep writing", async () => {
    // No row the other way round: the student blocked, the student may send.
    db.userBlock.findUnique.mockResolvedValue(null);
    expect(await blockRefusal(STUDENT, CONVO)).toBeNull();
    expect(db.userBlock.findUnique.mock.calls[0]![0].where.blockerId_blockedId).toEqual({
      blockerId: TUTOR,
      blockedId: STUDENT,
    });
  });

  it("tells the blocked sender nothing about the block", () => {
    // "They blocked you" is how a block becomes an escalation.
    expect(BLOCKED_SEND).not.toMatch(/block/i);
  });

  it("keeps messaging up where the table does not exist yet", async () => {
    db.userBlock.findUnique.mockRejectedValue(missingTable);
    expect(await blockRefusal(TUTOR, CONVO)).toBeNull();
  });

  it("does not read a database that is down as 'nobody is blocked'", async () => {
    db.userBlock.findUnique.mockRejectedValue(new Error("connection refused"));
    await expect(blockRefusal(TUTOR, CONVO)).rejects.toThrow("connection refused");
  });
});

/* ----------------------------------------------------------- blockersAmong */

describe("blockersAmong", () => {
  it("names the readers who blocked the sender, asking in the same direction as blockRefusal", async () => {
    db.userBlock.findMany.mockResolvedValue([{ blockerId: STUDENT }]);

    const blockers = await blockersAmong(TUTOR, [STUDENT, "u-other"]);

    expect([...blockers]).toEqual([STUDENT]);
    expect(db.userBlock.findMany).toHaveBeenCalledWith({
      where: { blockedId: TUTOR, blockerId: { in: [STUDENT, "u-other"] } },
      select: { blockerId: true },
    });
  });

  it("never asks about the sender themself, and skips the query when nobody else is left", async () => {
    expect((await blockersAmong(TUTOR, [TUTOR, ""])).size).toBe(0);
    expect(db.userBlock.findMany).not.toHaveBeenCalled();
  });

  it("reads a missing table as nobody having blocked anybody", async () => {
    db.userBlock.findMany.mockRejectedValue(missingTable);
    expect((await blockersAmong(TUTOR, [STUDENT])).size).toBe(0);
  });

  it("does not read a database that is down as 'nobody is blocked'", async () => {
    db.userBlock.findMany.mockRejectedValue(new Error("connection refused"));
    await expect(blockersAmong(TUTOR, [STUDENT])).rejects.toThrow("connection refused");
  });
});

/* -------------------------------------------------------------- fileReport */

describe("fileReport — who may report what", () => {
  it("gives a stranger the same answer as a message that does not exist", async () => {
    db.message.findUnique.mockResolvedValueOnce(null);
    const missing = await fileReport("u-stranger", { messageId: "m-1", reason: "spam" });

    db.message.findUnique.mockResolvedValueOnce(message());
    const notYours = await fileReport("u-stranger", { messageId: "m-1", reason: "spam" });

    // Distinguishable answers would let an id be used to learn a conversation exists.
    expect(missing).toEqual(notYours);
    expect(missing.ok).toBe(false);
    expect(db.messageReport.createMany).not.toHaveBeenCalled();
  });

  it("refuses a message in a support thread, which has no conversation behind it", async () => {
    db.message.findUnique.mockResolvedValue(message({ conversation: null, threadId: "t-support" }));
    expect((await fileReport(STUDENT, { messageId: "m-1", reason: "spam" })).ok).toBe(false);
  });

  it("refuses your own message and a system line", async () => {
    db.message.findUnique.mockResolvedValueOnce(message({ senderId: STUDENT }));
    expect((await fileReport(STUDENT, { messageId: "m-1", reason: "spam" })).ok).toBe(false);

    db.message.findUnique.mockResolvedValueOnce(message({ kind: "system" }));
    expect((await fileReport(STUDENT, { messageId: "m-1", reason: "spam" })).ok).toBe(false);
    expect(db.messageReport.createMany).not.toHaveBeenCalled();
  });

  it("checks the form before it reads anything", async () => {
    // "Other" with nothing said fails the CHECK; it must fail here first.
    const result = await fileReport(STUDENT, { messageId: "m-1", reason: "other", note: " " });
    expect(result.ok).toBe(false);
    expect(db.message.findUnique).not.toHaveBeenCalled();
  });
});

describe("fileReport — the report and its escalation", () => {
  it("writes the report and its event in one transaction, then dispatches", async () => {
    const result = await fileReport(STUDENT, { messageId: "m-1", reason: "harassment", note: "" });

    expect(result.ok).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.messageReport.createMany).toHaveBeenCalledWith({
      data: [{ messageId: "m-1", reporterId: STUDENT, reason: "harassment", note: null }],
      skipDuplicates: true,
    });
    expect(db.eventLog.create.mock.calls[0]![0].data).toMatchObject({
      type: "message.reported",
      actorType: "user",
      actorId: STUDENT,
      subjectType: "Message",
      subjectId: "m-1",
    });
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ev-1", type: "message.reported", subjectId: "m-1" }),
    );
  });

  it("tells operations where to look, and never repeats the message itself", async () => {
    await fileReport(STUDENT, { messageId: "m-1", reason: "harassment" });
    const payload = db.eventLog.create.mock.calls[0]![0].data.payload as Record<string, unknown>;

    expect(payload.href).toBe("/admin/conversations/t-1");
    expect(String(payload.ctaHref)).toMatch(/\/admin\/conversations\/t-1$/);
    // The body is never even read, so it cannot end up in what fans out to
    // staff inboxes. Adding it to the select "for context" fails here.
    expect(db.message.findUnique.mock.calls[0]![0].select).not.toHaveProperty("body");
    // `userId` keys narrow the audience to the people they name, and the
    // reporter is not who this event is for.
    for (const key of ["userId", "userIds", "recipientUserId", "recipientUserIds"]) {
      expect(payload).not.toHaveProperty(key);
    }
  });

  it("still gives staff somewhere to go for a message from before threads existed", async () => {
    // A pre-mirror message has no threadId. Its report used to reach staff
    // with no link at all — filed, notified, and impossible to follow.
    db.message.findUnique.mockResolvedValue(message({ threadId: null }));
    await fileReport(STUDENT, { messageId: "m-1", reason: "harassment" });
    const payload = db.eventLog.create.mock.calls[0]![0].data.payload as Record<string, unknown>;

    expect(payload.href).toBe("/admin/conversations/reports");
    expect(String(payload.ctaHref)).toMatch(/\/admin\/conversations\/reports$/);
  });

  it("names no audience itself — the rules decide who in ops hears", async () => {
    await fileReport(STUDENT, { messageId: "m-1", reason: "spam" });
    const sent = dispatchEvent.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(["id", "payload", "subjectId", "subjectType", "type"]);
  });

  it("does not escalate a second press of the same report", async () => {
    db.messageReport.createMany.mockResolvedValue({ count: 0 });
    const result = await fileReport(STUDENT, { messageId: "m-1", reason: "spam" });

    expect(result.ok).toBe(true);
    expect(db.eventLog.create).not.toHaveBeenCalled();
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("answers in a sentence where the safety tables are missing", async () => {
    db.$transaction.mockRejectedValue(missingTable);
    const result = await fileReport(STUDENT, { messageId: "m-1", reason: "spam" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/not switched on/);
  });
});

describe("fileReport — block", () => {
  it("lets a student block their own current tutor, and still files the report", async () => {
    const result = await fileReport(STUDENT, { messageId: "m-1", reason: "harassment", block: true });

    expect(result.ok).toBe(true);
    expect(db.userBlock.createMany).toHaveBeenCalledWith({
      data: [{ blockerId: STUDENT, blockedId: TUTOR, reason: "harassment" }],
      skipDuplicates: true,
    });
    // A block never happens without operations hearing about it.
    expect(db.messageReport.createMany).toHaveBeenCalled();
    expect(db.eventLog.create.mock.calls[0]![0].data.payload).toMatchObject({ blocked: true });
  });

  it("escalates a new block on a message that was already reported", async () => {
    db.messageReport.createMany.mockResolvedValue({ count: 0 });
    await fileReport(STUDENT, { messageId: "m-1", reason: "harassment", block: true });
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("reports an operations line in a tutoring thread but does not block staff", async () => {
    db.message.findUnique.mockResolvedValue(message({ senderId: OPS }));

    expect((await fileReport(STUDENT, { messageId: "m-1", reason: "spam", block: true })).ok).toBe(false);
    expect(db.userBlock.createMany).not.toHaveBeenCalled();

    expect((await fileReport(STUDENT, { messageId: "m-1", reason: "spam" })).ok).toBe(true);
  });

  it("only blocks when asked in so many words", async () => {
    await fileReport(STUDENT, { messageId: "m-1", reason: "spam", block: "yes" });
    expect(db.userBlock.createMany).not.toHaveBeenCalled();
  });
});
