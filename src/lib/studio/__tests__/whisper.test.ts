// @vitest-environment node
/**
 * The named test from §T6: **a whisper message never appears in any
 * student-visible thread.**
 *
 * Written adversarially rather than happily. A test that checks one reader and
 * finds nothing proves that one reader was written correctly today; it says
 * nothing about the next reader, or about the same reader after a refactor. So
 * this file enumerates every function in `whisper.ts`, `channel.ts` and
 * `doubts.ts` that can put bytes in front of a student, and asserts each one
 * in turn.
 *
 * Three of the assertions are structural, and they are the ones worth keeping:
 *
 *   1. **The transport cannot carry a whisper.** `channel.ts`'s kind list is
 *      closed, so a forged packet is dropped by every receiver in the room —
 *      including a client that wrote it itself.
 *   2. **The source files have no send path.** This file reads `whisper.ts`,
 *      `Whisper.tsx` and `ops-actions.ts` and fails if `publishData` or a
 *      `livekit-client` import ever appears in them. That is the one assertion
 *      that catches the bug nobody would notice: a well-meaning "mirror it on
 *      the data channel so the UI feels instant", which puts the bytes on the
 *      student's machine where a devtools console reads them.
 *   3. **The body is not in the field student-visible readers read.** The
 *      prisma mock below is a *hostile* database: `findMany` ignores the `where`
 *      clause entirely and hands back every row, whispers included. The doubts
 *      readers still surface nothing, because a whisper's text lives under
 *      `payload.body` and they read `payload.text`. That is what makes the
 *      privacy survive a reader losing its filter, which an allow-list on its
 *      own cannot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  MESSAGE_KINDS,
  type OutgoingMessage,
  applyHand,
  encodeMessage,
  handQueue,
  parseMessage,
} from "../channel";
import { doubtsForSession, doubtsForSessions, homeworkFrom } from "../doubts";
import {
  MAX_WHISPER_LENGTH,
  WHISPER_BODY_KEY,
  WHISPER_KIND,
  WHISPER_PAGE_LIMIT,
  isStudentVisibleKind,
  isWhisperKind,
  mayWhisper,
  normaliseWhisper,
  whisperLineFrom,
  whisperPayload,
  withoutWhispers,
} from "../whisper";

type Row = { id: string; roomId: string; kind: string; payload: unknown; at: Date };

const db = {
  user: null as { id: string } | null,
  participants: [] as Array<{
    roomId: string;
    userId: string;
    role: string;
    invisible: boolean;
  }>,
  events: [] as Row[],
  created: [] as Array<Record<string, unknown>>,
  accessLogs: [] as Array<Record<string, unknown>>,
  /** Every `where` the module sent, so the allow-lists can be inspected. */
  queries: [] as Array<Record<string, unknown>>,
  /** Staff seats in the room right now, as `routeWhisper` counts them. */
  staffInRoom: 0,
  /** Invisible observers in the room, which the tutor's answer must not reveal. */
  invisibleStaffInRoom: 0,
  workItems: [] as Array<Record<string, unknown>>,
};

/**
 * Called = a `StudioEvent` was mutated, which the Studio never does.
 *
 * `vi.hoisted` rather than a plain `const`. `vi.mock` is hoisted to the very
 * top of the file, and the factory below SPREADS this object — so with a plain
 * const the spread runs before the declaration is initialised and the whole
 * suite dies with "Cannot access 'forbidden' before initialization". `db`
 * escapes that only because it is read inside async functions that run later;
 * this one is read immediately.
 */
const forbidden = vi.hoisted(() => ({
  update: vi.fn(),
  updateMany: vi.fn(),
  delete: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findUnique: vi.fn(async () => ({ id: "room-1", sessionId: "session-1", session: { subject: "Maths AA HL" } })),
      findMany: vi.fn(async () => [{ id: "room-1", sessionId: "session-1" }]),
    },
    studioParticipant: {
      findUnique: vi.fn(async (args: { where: { roomId_userId: { roomId: string; userId: string } } }) => {
        const { roomId, userId } = args.where.roomId_userId;
        return (
          db.participants.find((p) => p.roomId === roomId && p.userId === userId) ?? null
        );
      }),
      count: vi.fn(async (args?: { where?: { invisible?: boolean } }) =>
        args?.where?.invisible === false ? db.staffInRoom : db.staffInRoom + db.invisibleStaffInRoom,
      ),
    },
    workItem: {
      findFirst: vi.fn(async () => (db.workItems.find((item) => item.status === "open") ?? null)),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.workItems.push(args.data);
        return args.data;
      }),
    },
    studioEvent: {
      /**
       * A hostile database: the `where` clause is recorded and then ignored.
       *
       * Every reader gets every row. A reader that relies on SQL alone to keep
       * a whisper out of a student's screen fails here, which is the point —
       * the filter is evidence, not the mechanism.
       */
      findMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
        db.queries.push(args.where);
        return db.events;
      }),
      /** The door's question about one person, answered the same hostile way. */
      findFirst: vi.fn(async () => db.events[0] ?? null),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.created.push(args.data);
        return args.data;
      }),
      ...forbidden,
    },
    accessLog: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.accessLogs.push(args.data);
        return args.data;
      }),
    },
  },
}));

vi.mock("@/lib/auth/server", () => ({
  getServerUser: vi.fn(async () => db.user),
}));

const { readWhispersAction, sendWhisperAction } = await import(
  "@/app/(dashboard)/studio/[sessionId]/ops-actions"
);
const { prisma } = await import("@/lib/db");

const WHISPER_ROW: Row = {
  id: "event-whisper",
  roomId: "room-1",
  kind: WHISPER_KIND,
  payload: whisperPayload("Parent is asking about the refund — can someone call?", "tutor"),
  at: new Date("2026-11-14T10:05:00.000Z"),
};

const DOUBT_ROW: Row = {
  id: "event-doubt",
  roomId: "room-1",
  kind: "doubt.pin",
  payload: { text: "I did not follow the substitution step" },
  at: new Date("2026-11-14T10:06:00.000Z"),
};

function signIn(role: string, options: { invisible?: boolean } = {}) {
  db.user = { id: "user-1" };
  db.participants = [
    { roomId: "room-1", userId: "user-1", role, invisible: options.invisible ?? false },
  ];
}

/**
 * A file's CODE, with comments stripped.
 *
 * The assertions below are about what the file *does*, and every one of these
 * files carries a doc comment explaining that it must never call
 * `publishData`. Matching the raw text makes the explanation itself fail the
 * test — so the rule would be enforced by deleting the paragraph that states
 * it, which is precisely backwards.
 *
 * Block comments first, then line comments, so a `//` inside a `/* *\/` block
 * is not mistaken for the start of one.
 */
function source(...parts: string[]): string {
  return readFileSync(path.resolve(process.cwd(), ...parts), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

beforeEach(() => {
  db.user = null;
  db.participants = [];
  db.events = [];
  db.created = [];
  db.accessLogs = [];
  db.queries = [];
  db.staffInRoom = 0;
  db.invisibleStaffInRoom = 0;
  db.workItems = [];
  for (const fn of Object.values(forbidden)) fn.mockClear();
});

/* ------------------------------------------------------------------------- */

describe("the room's data channel cannot carry a whisper", () => {
  it("drops a forged whisper packet instead of rendering it", () => {
    // What a malicious client would actually send. Every browser in the room
    // receives this, so the receiver is the only place it can be stopped.
    expect(parseMessage({ kind: WHISPER_KIND, id: "x", text: "help" })).toBeNull();
    expect(parseMessage({ kind: WHISPER_KIND, id: "x", body: "help" })).toBeNull();
    expect(parseMessage({ kind: "chat", id: "x", text: "ok", whisper: true })).toEqual(
      expect.objectContaining({ kind: "chat" }),
    );
  });

  it("does not list whisper among the kinds the channel knows", () => {
    expect(MESSAGE_KINDS as readonly string[]).not.toContain(WHISPER_KIND);
    expect(isStudentVisibleKind(WHISPER_KIND)).toBe(false);
    // And the inverse, so the predicate is not vacuously false for everything.
    for (const kind of MESSAGE_KINDS) expect(isStudentVisibleKind(kind)).toBe(true);
  });

  it("cannot encode one: nothing the sender can express round-trips into a whisper", () => {
    const every: OutgoingMessage[] = [
      { kind: "chat", id: "1", text: "hello" },
      { kind: "doubt.pin", id: "2", text: "lost me" },
      { kind: "hand.raise", id: "3" },
      { kind: "hand.lower", id: "4" },
    ];
    for (const message of every) {
      const wire = JSON.parse(encodeMessage(message)) as { kind: string };
      expect(wire.kind).not.toBe(WHISPER_KIND);
      expect(parseMessage(wire)?.kind).not.toBe(WHISPER_KIND);
    }
  });

  it("cannot be mistaken for a raised hand", () => {
    const hands = applyHand(new Map(), "user-1", {
      kind: WHISPER_KIND as never,
      at: 1,
    });
    expect(hands.size).toBe(0);
    expect(handQueue(hands)).toEqual([]);
  });
});

describe("the whisper code has no send path at all", () => {
  /**
   * The assertion that catches the plausible mistake.
   *
   * "Mirror it over the data channel so the panel feels instant" is a one-line
   * change that looks like a performance improvement and is a total loss of
   * the feature: the SFU broadcasts, so the student's browser receives the
   * bytes and only a React condition hides them.
   */
  it("never publishes to the room from whisper.ts", () => {
    const code = source("src", "lib", "studio", "whisper.ts");
    expect(code).not.toMatch(/publishData/);
    expect(code).not.toMatch(/from "livekit/);
  });

  it("never publishes to the room from the panel", () => {
    const code = source("src", "app", "(dashboard)", "studio", "[sessionId]", "Whisper.tsx");
    expect(code).not.toMatch(/publishData/);
    expect(code).not.toMatch(/livekit-client/);
  });

  it("never publishes to the room from the server action", () => {
    const code = source("src", "app", "(dashboard)", "studio", "[sessionId]", "ops-actions.ts");
    expect(code).not.toMatch(/publishData/);
    expect(code).not.toMatch(/livekit-client/);
  });
});

describe("every student-visible reader of the event stream", () => {
  it("never turns a whisper into a pinned doubt, even from a database that ignores the query", async () => {
    db.events = [WHISPER_ROW];
    expect(await doubtsForSession("session-1")).toEqual([]);
  });

  it("keeps the real doubt and drops the whisper beside it", async () => {
    db.events = [DOUBT_ROW, WHISPER_ROW];
    const doubts = await doubtsForSession("session-1");
    expect(doubts.map((doubt) => doubt.id)).toEqual(["event-doubt"]);
  });

  it("never puts a whisper in the homework the family reads", async () => {
    db.events = [WHISPER_ROW];
    expect(homeworkFrom(await doubtsForSession("session-1"))).toBe("");

    db.events = [DOUBT_ROW, WHISPER_ROW];
    const homework = homeworkFrom(await doubtsForSession("session-1"));
    expect(homework).toContain("substitution");
    expect(homework).not.toContain("refund");
  });

  it("is no different when the lesson-note desk reads many classes at once", async () => {
    db.events = [{ ...WHISPER_ROW }, { ...DOUBT_ROW }];
    const bySession = await doubtsForSessions(["session-1"]);
    const texts = (bySession.get("session-1") ?? []).map((doubt) => doubt.text);
    expect(texts).toEqual(["I did not follow the substitution step"]);
  });

  it("keeps out a whisper even when its payload looks exactly like a doubt", async () => {
    // The other cases pass partly because a whisper's payload has no `text`.
    // This one does, so only an explicit kind check can keep it out — on the
    // single-class read and the many-class read alike.
    const lookalike = { ...WHISPER_ROW, id: "event-whisper-text", payload: { text: "Parent owes the refund" } };
    db.events = [lookalike, { ...DOUBT_ROW }];
    const one = await doubtsForSession("session-1");
    const many = await doubtsForSessions(["session-1"]);
    for (const doubts of [one, many.get("session-1") ?? []]) {
      expect(doubts.map((doubt) => doubt.text)).not.toContain("Parent owes the refund");
    }
  });

  it("asks the database for an allow-list of kinds that excludes whisper", async () => {
    db.events = [WHISPER_ROW];
    await doubtsForSession("session-1");
    await doubtsForSessions(["session-1"]);
    expect(db.queries.length).toBeGreaterThanOrEqual(2);
    for (const where of db.queries) {
      // An allow-list either way: one exact kind, or an `in` list. What may
      // never happen is no kind at all, which would ask for every row.
      const kind = where.kind as string | { in?: string[] } | undefined;
      const allowed = typeof kind === "string" ? [kind] : kind?.in;
      // Belt: the rows never leave the database. The braces above are what
      // holds if this ever becomes `kind: undefined`.
      expect(allowed, "a student-visible read asked for every kind").toBeDefined();
      expect(allowed).not.toContain(WHISPER_KIND);
    }
  });

  it("strips whispers for a reader that does not filter in SQL at all", () => {
    const mixed = [DOUBT_ROW, WHISPER_ROW, { ...DOUBT_ROW, id: "event-doubt-2" }];
    expect(withoutWhispers(mixed).map((row) => row.id)).toEqual([
      "event-doubt",
      "event-doubt-2",
    ]);
    expect(withoutWhispers([])).toEqual([]);
  });

  it("stores the body away from the key those readers read", () => {
    const payload = whisperPayload("call the parent", "tutor") as Record<string, unknown>;
    expect(WHISPER_BODY_KEY).not.toBe("text");
    expect(payload[WHISPER_BODY_KEY]).toBe("call the parent");
    expect(payload.text).toBeUndefined();
  });
});

describe("who may use the private channel", () => {
  it("is the tutor and staff, and nobody in the family", () => {
    expect(mayWhisper("tutor")).toBe(true);
    expect(mayWhisper("staff")).toBe(true);
    for (const role of ["student", "parent", "", "Tutor", "admin", null, undefined]) {
      expect(mayWhisper(role)).toBe(false);
    }
  });

  it("refuses a student's write silently, and writes nothing", async () => {
    signIn("student");
    await sendWhisperAction({ roomId: "room-1", text: "let me see ops" });
    expect(db.created).toEqual([]);
  });

  it("refuses a parent's write", async () => {
    signIn("parent");
    await sendWhisperAction({ roomId: "room-1", text: "what are they saying" });
    expect(db.created).toEqual([]);
  });

  it("refuses somebody who is not in the room, and somebody not signed in", async () => {
    db.user = { id: "stranger" };
    db.participants = [];
    await sendWhisperAction({ roomId: "room-1", text: "hello" });

    db.user = null;
    await sendWhisperAction({ roomId: "room-1", text: "hello" });
    expect(db.created).toEqual([]);
  });

  it("records a tutor's whisper as an append-only event with the role stamped in", async () => {
    signIn("tutor");
    await sendWhisperAction({ roomId: "room-1", text: "  Parent needs a call  " });
    expect(db.created).toHaveLength(1);
    const row = db.created[0] as { kind: string; payload: Record<string, unknown>; actorUserId: string };
    expect(row.kind).toBe(WHISPER_KIND);
    expect(row.payload[WHISPER_BODY_KEY]).toBe("Parent needs a call");
    expect(row.payload.from).toBe("tutor");
    expect(row.actorUserId).toBe("user-1");
  });

  it("lets an invisible ops observer answer, because a whisper never reaches the room", async () => {
    signIn("staff", { invisible: true });
    await sendWhisperAction({ roomId: "room-1", text: "On it — calling now" });
    expect(db.created).toHaveLength(1);
  });

  it("never updates or deletes a whisper once written", async () => {
    signIn("tutor");
    await sendWhisperAction({ roomId: "room-1", text: "something" });
    await readWhispersAction({ roomId: "room-1" });
    for (const fn of Object.values(forbidden)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("reading the channel back", () => {
  it("gives a student nothing, though the rows are right there", async () => {
    db.events = [WHISPER_ROW];
    signIn("student");
    expect(await readWhispersAction({ roomId: "room-1" })).toEqual([]);
  });

  it("gives a parent nothing", async () => {
    db.events = [WHISPER_ROW];
    signIn("parent");
    expect(await readWhispersAction({ roomId: "room-1" })).toEqual([]);
  });

  it("gives the tutor their own channel", async () => {
    db.events = [WHISPER_ROW, DOUBT_ROW];
    signIn("tutor");
    const lines = await readWhispersAction({ roomId: "room-1" });
    expect(lines).toHaveLength(1);
    expect(lines[0].body).toContain("refund");
    expect(lines[0].from).toBe("tutor");
  });

  it("logs a staff read, the same obligation an invisible observer carries", async () => {
    db.events = [WHISPER_ROW];
    signIn("staff");
    await readWhispersAction({ roomId: "room-1" });
    expect(db.accessLogs).toHaveLength(1);
    expect(db.accessLogs[0]).toEqual(
      expect.objectContaining({ kind: "thread.read", outcome: "ok" }),
    );
  });

  it("does not log a tutor reading their own channel", async () => {
    db.events = [WHISPER_ROW];
    signIn("tutor");
    await readWhispersAction({ roomId: "room-1" });
    expect(db.accessLogs).toEqual([]);
  });

  it("shows the newest ones past its ceiling, in the order they were sent", async () => {
    db.events = Array.from({ length: WHISPER_PAGE_LIMIT + 5 }, (_, index) => ({
      ...WHISPER_ROW,
      id: `event-${index}`,
      at: new Date(WHISPER_ROW.at.getTime() + index * 1_000),
    }));
    // The order and the ceiling are the database's work, so here it does them.
    vi.mocked(prisma.studioEvent.findMany).mockImplementationOnce(((args: { orderBy: { at: "asc" | "desc" }; take: number }) => {
      const rows = args.orderBy.at === "asc" ? [...db.events] : [...db.events].reverse();
      return Promise.resolve(rows.slice(0, args.take));
    }) as never);
    signIn("tutor");

    const lines = await readWhispersAction({ roomId: "room-1" });
    expect(lines.map((line) => line.id)).toEqual(db.events.slice(5).map((row) => row.id));
  });

  it("skips a row it cannot read rather than blanking the panel", async () => {
    db.events = [
      { ...WHISPER_ROW, id: "bad-1", payload: null },
      { ...WHISPER_ROW, id: "bad-2", payload: { body: "   " } },
      { ...WHISPER_ROW, id: "bad-3", payload: ["body"] },
      WHISPER_ROW,
    ];
    signIn("staff");
    const lines = await readWhispersAction({ roomId: "room-1" });
    expect(lines.map((line) => line.id)).toEqual(["event-whisper"]);
  });
});

describe("the body itself", () => {
  it("is trimmed, capped and required", () => {
    expect(normaliseWhisper("  help  ")).toBe("help");
    expect(normaliseWhisper("")).toBeNull();
    expect(normaliseWhisper("   ")).toBeNull();
    expect(normaliseWhisper(null)).toBeNull();
    expect(normaliseWhisper(42)).toBeNull();
    expect(normaliseWhisper({ body: "help" })).toBeNull();
    expect(normaliseWhisper("x".repeat(5_000))).toHaveLength(MAX_WHISPER_LENGTH);
  });

  it("reads back only as a whisper, never as another kind", () => {
    expect(isWhisperKind(WHISPER_KIND)).toBe(true);
    expect(isWhisperKind("chat")).toBe(false);
    expect(whisperLineFrom({ ...DOUBT_ROW })).toBeNull();
    expect(whisperLineFrom({ ...WHISPER_ROW })?.from).toBe("tutor");
    // A role nobody should be able to claim falls back rather than being trusted.
    expect(
      whisperLineFrom({ ...WHISPER_ROW, payload: { body: "x", from: "student" } })?.from,
    ).toBe("unknown");
  });
});

describe("a whisper nobody from the team is in the room to read", () => {
  /**
   * The panel used to say "Sent to the team" while the row sat in a table
   * nobody looked at. Now the tutor's request reaches the operations queue,
   * once per class, and the panel says which of the two happened.
   */
  it("raises one help request on the class, however many whispers follow", async () => {
    signIn("tutor");
    expect(await sendWhisperAction({ roomId: "room-1", text: "The student's mic is dead" })).toBe("queued");
    expect(await sendWhisperAction({ roomId: "room-1", text: "Still dead" })).toBe("queued");

    expect(db.workItems).toHaveLength(1);
    expect(db.workItems[0]).toMatchObject({
      type: "problem",
      subjectType: "TeachingSession",
      subjectId: "session-1",
      status: "open",
      priority: 1,
    });
    // The words stay in the channel, where a staff read is logged.
    expect(JSON.stringify(db.workItems[0])).not.toContain("mic is dead");
  });

  it("raises nothing when somebody from the team is already in the room", async () => {
    signIn("tutor");
    db.staffInRoom = 1;
    expect(await sendWhisperAction({ roomId: "room-1", text: "Can you call the parent?" })).toBe("in-room");
    expect(db.workItems).toEqual([]);
  });

  it("answers as if the room were empty when the only staff present is an invisible observer", async () => {
    // Otherwise any whisper tells the tutor they are being watched.
    signIn("tutor");
    db.invisibleStaffInRoom = 1;
    expect(await sendWhisperAction({ roomId: "room-1", text: "Is anyone there?" })).toBe("queued");
  });

  it("raises nothing for the team's own reply, and says a refusal was not sent", async () => {
    signIn("staff", { invisible: true });
    expect(await sendWhisperAction({ roomId: "room-1", text: "Calling now" })).toBe("sent");
    signIn("student");
    expect(await sendWhisperAction({ roomId: "room-1", text: "hello" })).toBe("not-sent");
    expect(db.workItems).toEqual([]);
  });
});
