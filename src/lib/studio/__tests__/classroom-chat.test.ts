import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SEND_REFUSAL_MESSAGES } from "@/lib/threads/types";

/**
 * The in-class chat as a Phase 7 thread of kind `classroom`.
 *
 * adminplan.md Phase 11: *"In-class chat — a Phase 7 `Thread` of kind
 * `classroom`. Not a second chat stack."* The classroom had built the second
 * stack anyway — its own wire format, its own length cap, a bare text box — so
 * none of what the plan says comes free (attachments, replies, unsend, read
 * receipts) had come at all. These are the properties of the replacement that
 * no screenshot can show:
 *
 *   1. **One thread per class**, even when the tutor and the student open the
 *      room in the same second — which is not a race, it is every lesson.
 *   2. **The room's roster decides.** A stranger, a removed participant and an
 *      unknown class all get one answer, and an invisible observer is seated
 *      silent and unseen by the thread contract's own rules.
 *   3. **The lesson record survives unsend.** §5.7.8 made the chat part of what
 *      replaces a recording, so the `chat` event is written in the same
 *      transaction as the message and is never touched again.
 *   4. **An observer leaves no trace in what the room can see** — not a name
 *      in a student's payload, not a read receipt turning double.
 */

type Seat = {
  userId: string;
  role: string;
  invisible: boolean;
  removed: boolean;
  user: { id: string; firstName: string; lastName: string; email: string; avatarUrl: string | null };
};

type Row = {
  id: string;
  threadId: string;
  conversationId: string | null;
  senderId: string;
  body: string;
  kind: string;
  attachmentUrl: string | null;
  attachmentName: string | null;
  attachmentMime: string | null;
  attachmentSize: number | null;
  meta: unknown;
  replyToId: string | null;
  readAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
};

type ThreadRow = {
  id: string;
  kind: string;
  contextType: string;
  contextId: string;
  subject: string;
  status: string;
  createdAt: Date;
  lastMessageAt: Date | null;
};

function seat(userId: string, role: string, name: string, extra: Partial<Seat> = {}): Seat {
  const [firstName, lastName] = name.split(" ");
  return {
    userId,
    role,
    invisible: false,
    removed: false,
    user: { id: userId, firstName: firstName!, lastName: lastName!, email: `${userId}@example.test`, avatarUrl: null },
    ...extra,
  };
}

let clock = 0;
const tick = () => new Date(Date.parse("2026-11-30T10:00:00Z") + ++clock * 1_000);

const db = {
  room: null as null | { id: string; status: string; session: { subject: string }; participants: Seat[] },
  blocks: [] as Array<{ blockerId: string; blockedId: string }>,
  roomError: null as unknown,
  threads: [] as ThreadRow[],
  seats: [] as Array<{ threadId: string; userId: string; role: string; invisible: boolean; leftAt: Date | null }>,
  messages: [] as Row[],
  events: [] as Array<{ roomId: string; actorUserId: string; kind: string; payload: Record<string, unknown> }>,
  locks: [] as string[],
  /** Which transaction each write landed in; 0 is "outside any". */
  writes: [] as Array<{ what: string; tx: number }>,
  tx: 0,
  transactions: 0,
};

const quoted = (row: Row) => {
  const target = row.replyToId ? db.messages.find((m) => m.id === row.replyToId) : undefined;
  return {
    ...row,
    replyTo: target
      ? { id: target.id, body: target.body, kind: target.kind, senderId: target.senderId, deletedAt: target.deletedAt }
      : null,
  };
};

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown>; take?: number };

/** Stands in for both the Prisma client and an open transaction — same shape. */
const client = {
  studioRoom: {
    findUnique: vi.fn(async ({ where }: Args) => {
      if (db.roomError) throw db.roomError;
      return where?.sessionId === "sess-1" ? db.room : null;
    }),
  },
  thread: {
    findFirst: vi.fn(
      async ({ where }: Args) =>
        db.threads.find(
          (t) => t.kind === where?.kind && t.contextType === where?.contextType && t.contextId === where?.contextId,
        ) ?? null,
    ),
    create: vi.fn(async ({ data }: Args) => {
      const row = { id: `thread-${db.threads.length + 1}`, createdAt: tick(), lastMessageAt: null, ...data } as ThreadRow;
      db.threads.push(row);
      db.writes.push({ what: "thread.create", tx: db.tx });
      return row;
    }),
    update: vi.fn(async ({ where, data }: Args) => {
      const row = db.threads.find((t) => t.id === where?.id)!;
      Object.assign(row, data);
      db.writes.push({ what: "thread.update", tx: db.tx });
      return row;
    }),
  },
  threadParticipant: {
    findMany: vi.fn(async ({ where }: Args) => db.seats.filter((s) => s.threadId === where?.threadId)),
    createMany: vi.fn(async ({ data }: { data: Array<(typeof db.seats)[number]>; skipDuplicates: boolean }) => {
      let count = 0;
      for (const row of data) {
        if (db.seats.some((s) => s.threadId === row.threadId && s.userId === row.userId)) continue;
        db.seats.push({ ...row, leftAt: null });
        count += 1;
      }
      return { count };
    }),
    updateMany: vi.fn(async ({ where, data }: Args) => {
      const ids = (where?.userId as { in: string[] }).in;
      let count = 0;
      for (const s of db.seats) {
        if (s.threadId === where?.threadId && ids.includes(s.userId) && s.leftAt === null) {
          Object.assign(s, data);
          count += 1;
        }
      }
      return { count };
    }),
  },
  message: {
    findFirst: vi.fn(
      async ({ where }: Args) =>
        db.messages.find(
          (m) =>
            m.id === where?.id &&
            m.threadId === where?.threadId &&
            (where?.senderId === undefined || m.senderId === where.senderId),
        ) ?? null,
    ),
    findMany: vi.fn(async ({ where, take }: Args) => {
      // An incremental read: `{ createdAt | readAt | deletedAt: { gt } }`, any of them.
      const changed = where?.OR as Array<Record<string, { gt: Date }>> | undefined;
      const after = (m: Row) =>
        !changed ||
        changed.some((clause) =>
          Object.entries(clause).some(([field, test]) => {
            const value = m[field as keyof Row];
            return value instanceof Date && value > test.gt;
          }),
        );
      return db.messages
        .filter((m) => m.threadId === where?.threadId && after(m))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, take)
        .map(quoted);
    }),
    updateMany: vi.fn(async ({ where, data }: Args) => {
      const notSender = (where?.NOT as { senderId: string }).senderId;
      let count = 0;
      for (const m of db.messages) {
        if (m.threadId === where?.threadId && m.readAt === null && m.senderId !== notSender) {
          m.readAt = data?.readAt as Date;
          count += 1;
        }
      }
      return { count };
    }),
    create: vi.fn(async ({ data }: Args) => {
      const row = {
        id: `msg-${db.messages.length + 1}`,
        meta: null,
        readAt: null,
        deletedAt: null,
        createdAt: tick(),
        ...data,
      } as Row;
      db.messages.push(row);
      db.writes.push({ what: "message.create", tx: db.tx });
      return quoted(row);
    }),
  },
  studioEvent: {
    create: vi.fn(async ({ data }: Args) => {
      db.events.push(data as (typeof db.events)[number]);
      db.writes.push({ what: "studioEvent.create", tx: db.tx });
      return data;
    }),
  },
  tutor: { findMany: vi.fn(async () => []) },
  // Who has blocked whom. Empty unless a test says otherwise.
  userBlock: {
    findFirst: vi.fn(async ({ where }: Args) => {
      const w = where as { blockedId: string; blockerId: { in: string[] } };
      return db.blocks.some((b) => b.blockedId === w.blockedId && w.blockerId.in.includes(b.blockerId))
        ? { id: "b-1" }
        : null;
    }),
  },
  $executeRaw: vi.fn(async (_sql: TemplateStringsArray, ...values: unknown[]) => {
    db.locks.push(String(values[0]));
    return 1;
  }),
  $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    db.tx = ++db.transactions;
    try {
      return await work(client);
    } finally {
      db.tx = 0;
    }
  }),
};

const shared = vi.hoisted(() => ({
  deleteMessage: vi.fn(async (): Promise<{ ok: true } | { error: string }> => ({ ok: true })),
  storeUpload: vi.fn(async () => ({ provider: "local", key: "chat/x/photo.png", url: "/api/media/chat/x/photo.png" })),
}));

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({ prisma: client }));
// The shared chat service is not under test here; its unsend is, by its own tests.
vi.mock("@/lib/chat/service", () => ({
  MESSAGE_MAX: 4000,
  ATTACHMENT_MAX_BYTES: 25 * 1024 * 1024,
  deleteMessage: shared.deleteMessage,
}));
vi.mock("@/lib/uploads", () => ({ storeUpload: shared.storeUpload }));

const { loadClassroomChat, postClassroomMessage, unsendClassroomMessage } = await import("../classroom-chat");

const TUTOR = "u-tutor";
const STUDENT = "u-student";
const OBSERVER = "u-ops";

beforeEach(() => {
  vi.clearAllMocks();
  clock = 0;
  db.room = {
    id: "room-1",
    status: "live",
    session: { subject: "Maths AA HL" },
    participants: [
      seat(TUTOR, "tutor", "Vikram Mehta"),
      seat(STUDENT, "student", "Asha Rao"),
      seat(OBSERVER, "staff", "Ops Desk", { invisible: true }),
    ],
  };
  db.roomError = null;
  db.threads = [];
  db.seats = [];
  db.messages = [];
  db.events = [];
  db.locks = [];
  db.writes = [];
  db.blocks = [];
  db.tx = 0;
  db.transactions = 0;
});

/** The class thread's id, opening it first if nobody has yet. */
async function openThread(): Promise<string> {
  await loadClassroomChat("sess-1", TUTOR, { markRead: false });
  return db.threads[0]!.id;
}

function seedMessage(threadId: string, senderId: string, body = "hello"): Row {
  const row: Row = {
    id: `seed-${db.messages.length + 1}`,
    threadId,
    conversationId: null,
    senderId,
    body,
    kind: "text",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    replyToId: null,
    readAt: null,
    deletedAt: null,
    createdAt: tick(),
  };
  db.messages.push(row);
  return row;
}

describe("the class thread", () => {
  it("is created once, under the room's lock, as a classroom thread keyed to the room", async () => {
    /**
     * `Thread` has no unique key on its context, so there is nothing to upsert
     * against. Without the lock, the tutor and the student arriving together
     * would each create one and the lesson would be split across two chats —
     * each of them talking into a thread the other is not reading.
     */
    await loadClassroomChat("sess-1", TUTOR, { markRead: false });
    await loadClassroomChat("sess-1", STUDENT, { markRead: false });

    expect(db.threads).toHaveLength(1);
    expect(db.threads[0]).toMatchObject({
      kind: "classroom",
      contextType: "StudioRoom",
      contextId: "room-1",
      subject: "Maths AA HL class",
    });
    // Taken for the create only; the second arrival found the row without it.
    expect(db.locks).toEqual(["classroom-thread:room-1"]);
  });

  it("seats the roster, with an invisible observer as an invisible observer", async () => {
    /**
     * `observer` + `invisible` is what the thread contract already reads:
     * `sendRefusal` silences it and `visibleParticipants` hides it. Seating
     * the observer as plain `staff` would make them a visible poster in a
     * child's lesson the moment anything read the thread's own rows.
     */
    await openThread();

    expect(db.seats.map(({ userId, role, invisible }) => ({ userId, role, invisible }))).toEqual([
      { userId: TUTOR, role: "tutor", invisible: false },
      { userId: STUDENT, role: "student", invisible: false },
      { userId: OBSERVER, role: "observer", invisible: true },
    ]);
  });

  it("answers a removed participant exactly as it answers a stranger, and takes their seat", async () => {
    /**
     * `removed` is a moderator's decision and sticks; `leftAt` is somebody who
     * pressed Leave and may come straight back. Refusing on the second would
     * lock a student out of the chat of a lesson they had only stepped out of.
     */
    await openThread();
    db.room!.participants[1]!.removed = true;

    const removed = await loadClassroomChat("sess-1", STUDENT, { markRead: false });
    const stranger = await loadClassroomChat("sess-1", "u-stranger", { markRead: false });
    const unknown = await loadClassroomChat("sess-404", TUTOR, { markRead: false });

    expect(removed).toEqual(stranger);
    expect(stranger).toEqual(unknown);
    expect(removed).toMatchObject({ ok: false, status: 404 });

    await loadClassroomChat("sess-1", TUTOR, { markRead: false });
    expect(db.seats.find((s) => s.userId === STUDENT)?.leftAt).toBeInstanceOf(Date);
  });
});

describe("reading again, which every browser does on every line", () => {
  it("brings back only what changed since its cursor: a new line and a receipt, not the transcript", async () => {
    const threadId = await openThread();
    seedMessage(threadId, STUDENT, "an old line nobody touched");
    const answered = seedMessage(threadId, TUTOR, "read since");

    const first = await loadClassroomChat("sess-1", TUTOR, { markRead: false });
    if (!first.ok) throw new Error("the first read should succeed");
    const since = new Date(first.cursor);

    answered.readAt = new Date(since.getTime() + 1_000);
    const fresh = seedMessage(threadId, STUDENT, "a new line");
    fresh.createdAt = new Date(since.getTime() + 2_000);

    const next = await loadClassroomChat("sess-1", TUTOR, { markRead: false, since });
    if (!next.ok) throw new Error("the second read should succeed");
    expect(next.thread.messages.map((m) => m.body)).toEqual(["read since", "a new line"]);
    expect(Date.parse(next.cursor)).toBeGreaterThanOrEqual(since.getTime());
  });

  it("writes no seats on a read when the roster has not changed", async () => {
    await openThread();
    await loadClassroomChat("sess-1", STUDENT, { markRead: false });
    await loadClassroomChat("sess-1", TUTOR, { markRead: false });

    // Once, when the thread was opened — not once per read.
    expect(client.threadParticipant.createMany).toHaveBeenCalledTimes(1);
    expect(client.threadParticipant.updateMany).not.toHaveBeenCalled();
  });
});

describe("what the room can see", () => {
  it("never sends an invisible observer's seat to a student's browser", async () => {
    /**
     * `ThreadView` hides the observer from the header either way, but this is
     * a JSON payload: anything in it is in the student's devtools whatever the
     * header draws. The filter has to happen before it leaves the server.
     */
    const result = await loadClassroomChat("sess-1", STUDENT, { markRead: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.thread.participants.map((p) => p.userId)).toEqual([TUTOR, STUDENT]);
    expect(JSON.stringify(result)).not.toContain("Ops Desk");
    expect(JSON.stringify(result)).not.toContain(OBSERVER);
  });

  it("lets the observer read, but never marks a line read for them", async () => {
    /**
     * A tick turning double while both people in the lesson were busy would
     * tell them a third person was reading — the one thing an observer must
     * not announce.
     */
    const threadId = await openThread();
    const line = seedMessage(threadId, TUTOR, "open the past paper");

    const watched = await loadClassroomChat("sess-1", OBSERVER, { markRead: true });
    expect(watched).toMatchObject({ ok: true, marked: 0 });
    expect(line.readAt).toBeNull();

    const read = await loadClassroomChat("sess-1", STUDENT, { markRead: true });
    expect(read).toMatchObject({ ok: true, marked: 1 });
    expect(line.readAt).toBeInstanceOf(Date);
  });

  it("marks nothing read when the browser has not said the chat is on screen", async () => {
    // The panel stays mounted behind other rails so no line is missed, so a
    // read is not a sighting unless the browser says it is.
    const threadId = await openThread();
    const line = seedMessage(threadId, TUTOR);

    expect(await loadClassroomChat("sess-1", STUDENT, { markRead: false })).toMatchObject({ marked: 0 });
    expect(line.readAt).toBeNull();
  });
});

describe("sending", () => {
  it("writes the message, the thread's clock and the lesson-record event in one transaction", async () => {
    /**
     * A message with no `chat` event is a line the lesson record cannot show;
     * an event with no message is a line in the record nobody saw. Either is
     * a dispute settled on the wrong evidence.
     */
    const result = await postClassroomMessage("sess-1", STUDENT, { body: "  is it the chain rule?  " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(db.messages).toHaveLength(1);
    expect(db.messages[0]).toMatchObject({
      threadId: db.threads[0]!.id,
      conversationId: null,
      senderId: STUDENT,
      body: "is it the chain rule?",
      kind: "text",
    });
    expect(db.threads[0]!.lastMessageAt).toEqual(db.messages[0]!.createdAt);
    expect(db.events).toEqual([
      {
        roomId: "room-1",
        actorUserId: STUDENT,
        kind: "chat",
        payload: { text: "is it the chain rule?", role: "student", messageId: db.messages[0]!.id },
      },
    ]);

    const written = db.writes.filter((w) => w.what !== "thread.create");
    expect(new Set(written.map((w) => w.tx)).size).toBe(1);
    expect(written[0]!.tx).toBeGreaterThan(0);
    expect(result.message).toMatchObject({ body: "is it the chain rule?", mine: true });
  });

  it("refuses an invisible observer in the contract's own words, and writes nothing", async () => {
    const result = await postClassroomMessage("sess-1", OBSERVER, { body: "hello?" });

    expect(result).toEqual({ ok: false, status: 403, error: SEND_REFUSAL_MESSAGES["observer-cannot-send"] });
    expect(db.messages).toEqual([]);
    expect(db.events).toEqual([]);
  });

  it("refuses once the class has ended, so the record of the lesson stops with the lesson", async () => {
    db.room!.status = "ended";

    expect(await postClassroomMessage("sess-1", TUTOR, { body: "one more thing" })).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(db.messages).toEqual([]);
  });

  it("quotes only a message from this same thread", async () => {
    // An id lifted from somebody else's conversation would put its words —
    // shown as a quote — into this lesson's chat.
    const threadId = await openThread();
    const elsewhere = seedMessage("some-other-thread", TUTOR, "private");
    const here = seedMessage(threadId, TUTOR, "question 4");

    await postClassroomMessage("sess-1", STUDENT, { body: "this one?", replyToId: elsewhere.id });
    await postClassroomMessage("sess-1", STUDENT, { body: "and this", replyToId: here.id });

    const [first, second] = db.messages.filter((m) => m.senderId === STUDENT);
    expect(first!.replyToId).toBeNull();
    expect(second!.replyToId).toBe(here.id);
  });

  it("refuses a file the browser would run before anything is stored", async () => {
    const page = new File(["<script>"], "notes.html", { type: "text/html" });

    expect(await postClassroomMessage("sess-1", STUDENT, { body: "", file: page })).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(shared.storeUpload).not.toHaveBeenCalled();
  });

  it("files a photo as a photo, and keeps where it went in the lesson record", async () => {
    /**
     * Unsend blanks the message's attachment URL, so the event is the only
     * place left that says a file was shared, what it was, and where it is.
     */
    const photo = new File(["png"], "working.png", { type: "image/png" });
    const result = await postClassroomMessage("sess-1", STUDENT, { body: "my working", file: photo });

    expect(result).toMatchObject({ ok: true, message: { kind: "image", attachmentUrl: "/api/media/chat/x/photo.png" } });
    expect(db.events[0]!.payload).toMatchObject({
      text: "my working",
      attachment: { url: "/api/media/chat/x/photo.png", name: "working.png", mime: "image/png", size: 3 },
    });
  });
});

describe("unsending", () => {
  it("unsends only your own line in this class, through the shared unsend, and leaves the record alone", async () => {
    /**
     * The shared `deleteMessage` blanks the message exactly as any thread's.
     * The `chat` event is deliberately not touched: a record its author can
     * edit after the fact is not a record.
     */
    await postClassroomMessage("sess-1", TUTOR, { body: "the answer is 42" });
    const line = db.messages[0]!;

    expect(await unsendClassroomMessage("sess-1", STUDENT, line.id)).toMatchObject({ ok: false, status: 403 });
    expect(shared.deleteMessage).not.toHaveBeenCalled();

    expect(await unsendClassroomMessage("sess-1", TUTOR, line.id)).toEqual({ ok: true });
    expect(shared.deleteMessage).toHaveBeenCalledWith(TUTOR, line.id);
    expect(db.events).toHaveLength(1);
    expect(db.events[0]!.payload).toMatchObject({ text: "the answer is 42" });
  });
});

describe("a database without the Studio tables", () => {
  it("says the chat is not switched on, rather than a 500 in the middle of a lesson", async () => {
    // Matched by code, never by message — Prisma rewords its messages.
    db.roomError = Object.assign(new Error("ignored"), { code: "P2021" });

    expect(await loadClassroomChat("sess-1", STUDENT, { markRead: false })).toMatchObject({
      ok: false,
      status: 503,
    });
  });
});

describe("the attachment rules", () => {
  it("refuse every page type the old block-list missed, before anything is stored", async () => {
    /**
     * A chat file on disk sits under public/uploads, which Next serves from
     * our own origin by extension. The block-list stopped .html and .svg but
     * not .shtml, .xhtml or .svgz, and a browser runs each of those as a page.
     */
    for (const name of ["a.shtml", "a.xhtml", "a.svgz"]) {
      const page = new File(["<script>alert(1)</script>"], name, { type: "application/octet-stream" });
      expect(await postClassroomMessage("sess-1", STUDENT, { body: "", file: page }), name).toMatchObject({
        ok: false,
        status: 415,
      });
    }
    expect(shared.storeUpload).not.toHaveBeenCalled();
  });

  it("are the tutoring chat's rules, imported rather than restated", () => {
    // A restated copy is how this list fell behind before: one file fixed, one not.
    const read = (...parts: string[]) => readFileSync(path.join(process.cwd(), "src", "lib", ...parts), "utf8");
    for (const source of [read("chat", "service.ts"), read("studio", "classroom-chat.ts")]) {
      expect(source).toContain('from "@/lib/chat/attachments"');
      expect(source).not.toMatch(/const (IMAGE_MIME|AUDIO_MIME|BLOCKED_EXT|ATTACHMENT_EXT) =/);
    }
  });
});

describe("a block reaches the classroom chat too", () => {
  /**
   * "The tutor can no longer message you" is a promise about the person, not
   * about one screen. A child who blocked their tutor and then sits in that
   * tutor's lesson must not get the tutor's chat lines there either.
   */
  it("refuses a line from someone a person in the room has blocked, and writes nothing", async () => {
    db.blocks.push({ blockerId: STUDENT, blockedId: TUTOR });
    const { BLOCKED_SEND } = await import("@/lib/chat/safety");

    const result = await postClassroomMessage("sess-1", TUTOR, { body: "see you in class" });

    expect(result).toMatchObject({ ok: false, status: 403, error: BLOCKED_SEND });
    expect(db.messages, "a chat line was written despite the block").toHaveLength(0);
    expect(db.events, "a lesson-record event was written despite the block").toHaveLength(0);
  });

  it("is one-directional: the person who blocked can still write", async () => {
    db.blocks.push({ blockerId: STUDENT, blockedId: TUTOR });
    const result = await postClassroomMessage("sess-1", STUDENT, { body: "I have a question" });
    expect(result.ok).toBe(true);
  });

  it("delivers as normal when nobody is blocked", async () => {
    const result = await postClassroomMessage("sess-1", TUTOR, { body: "hello" });
    expect(result.ok).toBe(true);
  });
});
