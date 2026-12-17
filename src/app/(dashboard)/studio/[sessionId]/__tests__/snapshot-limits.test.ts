// @vitest-environment node
import { gzipSync } from "node:zlib";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The saved board: a public POST that writes up to 4 MB of JSONB into the live
 * database, and a GET that hands a child's lesson back. A seat used to be all
 * the first one took, on every call, for ever. These pin who may call each,
 * how often, how much, and that what went in is what comes out.
 *
 * In node, not jsdom: jsdom's `Blob` has no `stream()`, so the browser's own
 * zipping (`save-board.ts`) can only run here.
 */

type Row = { id: string; roomId: string; actorUserId: string; kind: string; at: Date; payload?: unknown };
type Where = { id?: string; roomId?: string; actorUserId?: string; kind?: string | { in: string[] }; at?: { gte: Date }; room?: { sessionId: string } };

const db = vi.hoisted(() => ({
  user: { id: "tutor-1" } as { id: string } | null,
  seat: null as { userId: string; role: string; invisible: boolean; removed: boolean } | null,
  room: null as { id: string; sessionId: string; status: string; session: { scheduledAt: Date; durationMinutes: number } } | null,
  events: [] as Row[],
  made: 0,
}));

const matching = (where: Where) =>
  db.events.filter(
    (row) =>
      (where.id === undefined || row.id === where.id) &&
      (where.roomId === undefined || row.roomId === where.roomId) &&
      (where.actorUserId === undefined || row.actorUserId === where.actorUserId) &&
      (where.kind === undefined || (typeof where.kind === "string" ? [where.kind] : where.kind.in).includes(row.kind)) &&
      (where.at === undefined || row.at >= where.at.gte) &&
      (where.room === undefined || (row.roomId === db.room?.id && where.room.sessionId === db.room.sessionId)),
  );

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => db.user) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: async () => db.seat },
    studioRoom: {
      findUnique: async ({ where }: { where: { sessionId: string } }) =>
        db.room?.sessionId === where.sessionId ? db.room : null,
    },
    studioEvent: {
      // Newest first when asked for that way, otherwise oldest first.
      findFirst: async ({ where, orderBy }: { where: Where; orderBy?: { at: string } }) =>
        matching(where).sort((a, b) => (orderBy?.at === "desc" ? -1 : 1) * (a.at.getTime() - b.at.getTime()))[0] ?? null,
      findMany: async ({ where }: { where: Where }) => matching(where).sort((a, b) => a.at.getTime() - b.at.getTime()),
      count: async ({ where }: { where: Where }) => matching(where).length,
      create: ({ data }: { data: Partial<Row> }) => {
        const row = { at: new Date(), ...data, id: data.id ?? `ev-${(db.made += 1)}` } as Row;
        db.events.push(row);
        return Promise.resolve(row);
      },
      updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const rows = matching(where);
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    },
    $transaction: (writes: Promise<unknown>[]) => Promise.all(writes),
  },
}));

const { GET, POST } = await import("../board/route");
const { keptElements, keptPages, saveBoard } = await import("../save-board");

const at = { params: Promise.resolve({ sessionId: "session-1" }) };
const url = (query: string) => new URL(`/studio/session-1/board/${query}`, "http://localhost");

type Body = string | Uint8Array<ArrayBuffer> | ArrayBuffer;
const post = (query: Record<string, string>, body: unknown) =>
  POST(
    new NextRequest(url(`?${new URLSearchParams(query)}`), {
      method: "POST",
      body: (typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body)) as Body,
    }),
    at,
  );
const get = (query = "") => GET(new NextRequest(url(query)), at);

const drawing = [{ id: "el-1", version: 1, versionNonce: 1 }];
const more = [...drawing, { id: "el-2", version: 1, versionNonce: 2 }];

/** Ages every row, as that much teaching would. */
const later = (seconds: number) => {
  for (const row of db.events) row.at = new Date(row.at.getTime() - seconds * 1_000);
};
const stills = () => db.events.filter((row) => row.kind === "board.snapshot");
const sit = (role: string, rest: object = {}) => {
  db.user = { id: `${role}-1` };
  db.seat = { userId: `${role}-1`, role, invisible: false, removed: false, ...rest };
};
/** Keep a page and say which row it went into. */
const kept = async (query: Record<string, string>, body: unknown): Promise<string> => {
  const response = await post(query, body);
  expect(response.status).toBe(200);
  return ((await response.json()) as { still: string }).still;
};

beforeEach(() => {
  db.events = [];
  db.room = { id: "room-1", sessionId: "session-1", status: "live", session: { scheduledAt: new Date(), durationMinutes: 60 } };
  sit("tutor");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("keeping a page", () => {
  it("makes a row for it, says which, and notes the page it is of", async () => {
    const still = await kept({ page: "page-2" }, drawing);

    expect(stills()).toMatchObject([{ id: still, actorUserId: "tutor-1", payload: { count: 1, elements: drawing } }]);
    expect(db.events.find((row) => row.kind === "page.still")?.payload).toEqual({ pageId: "page-2", stillId: still });
  });

  it("writes the same row again while nothing could have picked it, instead of adding a copy", async () => {
    // Every still is a whole page, so a row per save made an hour of drawing
    // store the board a hundred and twenty times over.
    const still = await kept({ page: "page-1" }, drawing);
    later(20);

    expect(await kept({ page: "page-1", still }, more)).toBe(still);
    expect(stills()).toMatchObject([{ id: still, payload: { count: 2, elements: more } }]);
  });

  it("leaves the still a pinned doubt points at, and goes on in a new row", async () => {
    // `doubts.ts` attaches a doubt to the newest still at or before it.
    const still = await kept({ page: "page-1" }, drawing);
    later(20);
    db.events.push({ id: "pin-1", roomId: "room-1", actorUserId: "student-1", kind: "doubt.pin", at: new Date() });

    const next = await kept({ page: "page-1", still }, more);
    expect(next).not.toBe(still);
    expect(stills()).toMatchObject([
      { id: still, payload: { elements: drawing } },
      { id: next, payload: { elements: more } },
    ]);
  });

  it("keeps the board's own pace, and lets a save that cannot wait in after a second", async () => {
    const still = await kept({ page: "page-1" }, drawing);
    expect((await post({ page: "page-1", still, final: "1" }, more)).status).toBe(429);

    later(2);
    expect((await post({ page: "page-1", still }, more)).status).toBe(429);
    await kept({ page: "page-1", still, final: "1" }, more);
    // Not a way round the limit: a second one at once is refused, and so is a new row.
    expect((await post({ page: "page-1", still, final: "1" }, more)).status).toBe(429);
    expect((await post({ page: "page-3" }, more)).status).toBe(429);

    // Nor is a page turned to a moment later held for fifteen seconds.
    later(2);
    await kept({ page: "page-3" }, more);
    expect(stills()).toHaveLength(2);
  });

  it("takes a last save that starts a row at once, so End class keeps every page an import made", async () => {
    await kept({ page: "page-1" }, drawing);
    for (const page of ["pdf-1", "pdf-2", "pdf-3"]) await kept({ page, final: "1" }, drawing);
    // The pace still holds for a save that is not the last, and for a row being written over.
    expect((await post({ page: "pdf-4" }, drawing)).status).toBe(429);
    const [first] = stills();
    expect((await post({ page: "page-1", still: first!.id, final: "1" }, more)).status).toBe(429);
    expect(stills()).toHaveLength(4);
  });

  it("holds only so many rows for one class", async () => {
    for (let n = 0; n < 200; n += 1) {
      db.events.push({ id: `s-${n}`, roomId: "room-1", actorUserId: "tutor-1", kind: "board.snapshot", at: new Date(0) });
    }
    expect((await post({ page: "page-9" }, drawing)).status).toBe(429);
    expect((await post({ page: "page-9", final: "1" }, drawing)).status).toBe(429);
    // The ones there are can still be written.
    expect(await kept({ page: "page-1", still: "s-7" }, drawing)).toBe("s-7");
    expect(stills()).toHaveLength(200);
  });
});

describe("what is refused", () => {
  it("writes nothing once the class has ended, or its window has closed", async () => {
    db.room!.status = "ended";
    expect((await post({ page: "page-1" }, drawing)).status).toBe(409);

    db.room!.status = "live";
    // A 60-minute class that started three hours ago.
    db.room!.session.scheduledAt = new Date(Date.now() - 3 * 3_600_000);
    expect((await post({ page: "page-1" }, drawing)).status).toBe(409);
    expect(db.events).toEqual([]);
  });

  it("gives everybody but the visible tutor the answer a class that is not there gets", async () => {
    const answers: number[] = [];
    const ask = async () => answers.push((await post({ page: "page-1" }, drawing)).status);

    sit("student");
    await ask();
    sit("parent");
    await ask();
    sit("staff", { invisible: true });
    await ask();
    // Removed by ops, whose erase this would otherwise undo.
    sit("tutor", { removed: true });
    await ask();
    db.seat = null;
    await ask();
    db.user = null;
    await ask();
    db.room = null;
    await ask();

    expect(answers).toEqual([404, 404, 404, 404, 404, 404, 404]);
    expect(db.events).toEqual([]);
  });

  it("never writes over a row that is not this tutor's own page in this class", async () => {
    const theirs = { roomId: "room-1", at: new Date(0), payload: { count: 1, elements: drawing } };
    db.events.push(
      { ...theirs, id: "other-tutor", actorUserId: "tutor-2", kind: "board.snapshot" },
      { ...theirs, id: "other-room", roomId: "room-2", actorUserId: "tutor-1", kind: "board.snapshot" },
      { ...theirs, id: "a-doubt", actorUserId: "tutor-1", kind: "doubt.pin" },
    );
    for (const still of ["other-tutor", "other-room", "a-doubt", "never-was"]) {
      expect((await post({ page: "page-1", still, final: "1" }, more)).status).toBe(409);
    }
    expect(db.events.map((row) => row.payload)).toEqual(Array(3).fill(theirs.payload));
  });

  it("does not write back a board an operator erased while the save was on its way", async () => {
    const still = await kept({ page: "page-1" }, drawing);
    later(20);
    // The rows go while the page is still being uploaded.
    const slow = new ReadableStream<Uint8Array>({
      pull(stream) {
        db.events = [];
        stream.enqueue(new TextEncoder().encode(JSON.stringify(more)));
        stream.close();
      },
    });
    const request = new NextRequest(url(`?page=page-1&still=${still}`), { method: "POST", body: slow, duplex: "half" } as never);

    expect((await POST(request, at)).status).toBe(409);
    expect(stills()).toEqual([]);
  });

  it("takes no more than a page can be, zipped or not", async () => {
    const tooMany = Array.from({ length: 5_001 }, (_, n) => ({ id: `e-${n}`, version: 1, versionNonce: 1 }));
    const tooLong = JSON.stringify([{ ...drawing[0], text: "x".repeat(4_000_000) }]);
    expect((await post({ page: "page-1" }, tooMany)).status).toBe(413);
    expect((await post({ page: "page-1" }, tooLong)).status).toBe(413);
    // Four kilobytes on the wire that unzip into four megabytes.
    const bomb = gzipSync(tooLong);
    expect(bomb.byteLength).toBeLessThan(10_000);
    expect((await post({ page: "page-1" }, new Uint8Array(bomb))).status).toBe(413);
    expect(db.events).toEqual([]);
  });

  it("reads nothing that is not a list of elements, or that names no page", async () => {
    for (const body of ["", "{", '{"elements":[]}', "null", new Uint8Array([0x1f, 0x8b, 1, 2, 3])]) {
      expect((await post({ page: "page-1" }, body)).status).toBe(400);
    }
    expect((await post({}, drawing)).status).toBe(400);
    expect((await post({ page: "p".repeat(65) }, drawing)).status).toBe(400);
    expect(db.events).toEqual([]);
  });
});

describe("reading the board back", () => {
  it("is for the tutor and for the team, and for nobody else in the class", async () => {
    const still = await kept({ page: "page-1" }, drawing);

    for (const [role, rest, status] of [
      ["tutor", {}, 200],
      ["staff", { invisible: true }, 200],
      ["student", {}, 404],
      ["parent", {}, 404],
      ["tutor", { removed: true }, 404],
    ] as const) {
      sit(role, rest);
      expect((await get()).status, role).toBe(status);
      expect((await get(`?still=${still}`)).status, role).toBe(status);
    }
  });

  it("lists the pages in order, with the newest still of each, and is kept by no cache", async () => {
    const add = (pageId: string, seq: number) =>
      db.events.push({ id: pageId, roomId: "room-1", actorUserId: "tutor-1", kind: "page.add", at: new Date(), payload: { pageId, seq } });
    add("p-b", 2);
    add("p-c", 3);
    const first = await kept({ page: "p-b" }, drawing);
    later(2);
    const second = await kept({ page: "p-b" }, more);
    later(2);
    const third = await kept({ page: "page-1" }, drawing);

    const response = await get();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { pages } = (await response.json()) as { pages: { pageId: string; still?: string }[] };
    expect(pages.map(({ pageId, still }) => [pageId, still])).toEqual([["page-1", third], ["p-b", second], ["p-c", undefined]]);
    expect(first).not.toBe(second);
  });

  it("finds the board of a class that was under way before a still said which page it is of", async () => {
    db.events.push({
      id: "old-still", roomId: "room-1", actorUserId: "tutor-1", kind: "board.snapshot", at: new Date(), payload: { count: 1, elements: drawing },
    });
    expect(await (await get()).json()).toEqual({
      pages: [{ pageId: "page-1", tag: { subject: "", reference: "" }, still: "old-still" }],
    });
  });

  it("gives back no other class's board, and nothing that runs a script", async () => {
    const still = await kept({ page: "page-1" }, [...drawing, { id: "x", version: 1, versionNonce: 1, type: "iframe" }]);
    expect(await (await get(`?still=${still}`)).json()).toEqual({ elements: drawing });

    stills()[0]!.roomId = "room-2";
    expect((await get(`?still=${still}`)).status).toBe(404);
  });
});

describe("the browser's half", () => {
  const sent: { zipped: boolean; bytes: number; keepalive: boolean }[] = [];

  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      const request = new NextRequest(new URL(path, "http://localhost"), init as never);
      if (init?.method !== "POST") return GET(request, at);
      const bytes = new Uint8Array(await request.clone().arrayBuffer());
      sent.push({ zipped: bytes[0] === 0x1f && bytes[1] === 0x8b, bytes: bytes.byteLength, keepalive: Boolean(init.keepalive) });
      return POST(request, at);
    });
  });

  const save = (elements: object[], rest: object = {}) =>
    saveBoard({ sessionId: "session-1", page: "page-1", elements: elements as never, final: false, ...rest });

  /** A page of handwriting: 500 strokes, over a megabyte as Excalidraw writes it. */
  const handwriting = Array.from({ length: 500 }, (_, n) => ({
    id: `stroke-${n}`,
    version: 1,
    versionNonce: n,
    type: "freedraw",
    points: Array.from({ length: 50 }, (_, p) => [p * 3.123456789 + n, Math.sin(p) * 40.987654321]),
    pressures: [],
  }));

  it("keeps a whole page of handwriting, zipped, and reads back every stroke of it", async () => {
    expect(JSON.stringify(handwriting).length).toBeGreaterThan(900_000);
    const answer = await save(handwriting);
    expect(sent).toMatchObject([{ zipped: true, keepalive: false }]);
    expect(sent[0]!.bytes).toBeLessThan(300_000);

    const [page] = await keptPages("session-1");
    expect(page).toMatchObject({ pageId: "page-1", still: (answer as { still: string }).still });
    const back = (await keptElements("session-1", page!.still!)) as typeof handwriting;
    expect(back).toHaveLength(500);
    expect(back[7]).toMatchObject({ id: "stroke-7", type: "freedraw" });
    expect(back[7]!.points[1]).toEqual([10.12, 34.49]);
  });

  it("sends a small page as it is, and as a request that outlives the tab when it is the last one", async () => {
    await save(drawing, { final: true });
    later(2);
    await save(handwriting, { page: "page-2", final: true });
    // The browser refuses a large one, so it goes as an ordinary request.
    expect(sent).toMatchObject([{ zipped: false, keepalive: true }, { zipped: true, keepalive: false }]);
  });

  it("says why when it was not kept", async () => {
    await save(drawing);
    expect(await save(drawing)).toEqual({ status: 429 });
    sit("student");
    expect(await keptPages("session-1")).toEqual([]);
    expect(await keptElements("session-1", "ev-1")).toBeNull();
  });

  it("is readable without the browser's zipper, which older Safari does not have", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    await save(handwriting);
    expect(sent).toMatchObject([{ zipped: false }]);
    expect((stills()[0]!.payload as { count: number }).count).toBe(500);
  });
});
