/**
 * @vitest-environment node
 *
 * A route handler: it runs on Node in production, so it runs on Node here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/api/threads/stream/`, driven for real with the session and Prisma mocked.
 *
 * Every stream used to poll Postgres on its own timer, so the database load
 * was proportional to open tabs: a few thousand tabs, hundreds of statements a
 * second that found nothing. Each case below is a way back to that, or to a
 * stream that delivers the wrong thing, that nobody would see on screen:
 *
 *   1. **One poll per tick for the whole process**, however many streams.
 *   2. **The badge rings once per arrival**, with nothing of the message —
 *      the look-back finds the same row on several ticks.
 *   3. **An open thread gets the message whole**, never the viewer's own.
 *   4. **Another thread moving rings `activity`** beside an open thread.
 *   5. **A failing poll keeps the streams open** and backs off, instead of
 *      sending every tab back through sign-in at once.
 *   6. **A jittered `retry:`, a heartbeat, and an 8-12 minute life**, so a
 *      restart's streams do not all come back in the same second.
 */

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  threadsTableReady: vi.fn(),
  movedThreads: vi.fn(),
  movedConversations: vi.fn(),
  rows: vi.fn(),
  conversation: vi.fn(),
  seat: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/threads/dual-write", () => ({ threadsTableReady: h.threadsTableReady }));
vi.mock("@/lib/db", () => {
  const prisma = {
    thread: { findMany: h.movedThreads },
    conversation: { findMany: h.movedConversations, findFirst: h.conversation },
    message: { findMany: h.rows },
    threadParticipant: { findFirst: h.seat },
  };
  return { prisma, default: prisma };
});

const VIEWER = "viewer-1";
const OTHER = "tutor-1";
const NOW = new Date("2026-11-30T12:00:00.000Z");
const TICK_MS = 2_000;

type Frame = { event: string; data: unknown; retry?: string };

let GET: (typeof import("../route"))["GET"];
let aborts: AbortController[] = [];

/** Open the stream as `userId` and collect what it sends. */
async function subscribe(userId: string, query = "") {
  h.getServerUser.mockResolvedValueOnce({ id: userId });
  const abort = new AbortController();
  aborts.push(abort);
  const response = await GET({
    nextUrl: new URL(`http://localhost/api/threads/stream/${query}`),
    headers: new Headers(),
    signal: abort.signal,
  } as unknown as Parameters<typeof GET>[0]);

  const frames: Frame[] = [];
  const comments: string[] = [];
  const decoder = new TextDecoder();
  void response.body?.pipeTo(
    new WritableStream({
      write(chunk) {
        const block = decoder.decode(chunk);
        // A leading colon is the heartbeat: a comment line, not an event.
        if (block.startsWith(":")) {
          comments.push(block);
          return;
        }
        const field = (name: string) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}: `))
            ?.slice(name.length + 2);
        frames.push({ event: field("event") ?? "", data: JSON.parse(field("data") ?? "null"), retry: field("retry") });
      },
    }),
  );
  return { response, frames, comments };
}

/** Run the timers forward, then let the stream deliver what they wrote. */
async function wait(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise((resolve) => setImmediate(resolve));
}

const moved = (id: string, people: string[]) => ({ id, conversationId: `c-${id}`, participants: people.map((userId) => ({ userId })) });

const row = (id: string, thread: string, senderId: string) => ({
  id,
  threadId: thread,
  conversationId: `c-${thread}`,
  senderId,
  body: "See you at four.",
  kind: "text",
  attachmentUrl: null,
  attachmentName: null,
  attachmentMime: null,
  attachmentSize: null,
  meta: null,
  replyToId: null,
  createdAt: new Date(NOW.getTime() + 1_000),
  readAt: null,
  deletedAt: null,
});

beforeEach(async () => {
  vi.resetAllMocks();
  // A fresh poller per test: it is process state.
  vi.resetModules();
  // `setImmediate` stays real, so `wait` can let the stream's reads settle.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  h.threadsTableReady.mockResolvedValue(true);
  h.movedThreads.mockResolvedValue([]);
  h.movedConversations.mockResolvedValue([]);
  h.rows.mockResolvedValue([]);
  ({ GET } = await import("../route"));
});

afterEach(() => {
  // The route's own abort listener ends the subscription, exactly as a closed tab does.
  for (const abort of aborts) abort.abort();
  aborts = [];
  vi.useRealTimers();
});

describe("the shared poller", () => {
  it("reads the database once per tick for every stream in the process", async () => {
    for (let i = 0; i < 40; i += 1) await subscribe(`user-${i}`);
    h.conversation.mockResolvedValue({ studentId: VIEWER, tutorId: OTHER });
    for (let i = 0; i < 10; i += 1) await subscribe(VIEWER, "?c=c-t-1");

    await wait(TICK_MS);

    // Fifty open tabs, one probe. It was fifty queries, on fifty timers.
    expect(h.movedThreads).toHaveBeenCalledTimes(1);
    // Nothing moved, so nothing else is read.
    expect(h.rows).not.toHaveBeenCalled();
  });

  it("asks conversations what moved when there is no Thread table", async () => {
    h.threadsTableReady.mockResolvedValue(false);
    await subscribe(VIEWER);
    await wait(TICK_MS);

    // A query naming a missing table throws, every tick, for everybody.
    expect(h.movedThreads).not.toHaveBeenCalled();
    expect(h.movedConversations).toHaveBeenCalledTimes(1);
  });

  it("keeps the streams open when a poll fails, and waits longer before the next", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { frames } = await subscribe(VIEWER);
    h.movedThreads.mockRejectedValue(new Error("Timed out fetching a new connection from the connection pool"));

    await wait(TICK_MS);
    expect(h.movedThreads).toHaveBeenCalledTimes(1);
    // Backed off: the next tick does not ask again.
    await wait(TICK_MS);
    expect(h.movedThreads).toHaveBeenCalledTimes(1);
    await wait(TICK_MS);
    expect(h.movedThreads).toHaveBeenCalledTimes(2);

    // Nothing told the tab to give up: no fallback, no close.
    expect(frames.map((frame) => frame.event)).toEqual(["ready"]);
    quiet.mockRestore();
  });
});

describe("the viewer's own channel", () => {
  it("rings once per arrival, with nothing of what was said", async () => {
    const { frames } = await subscribe(VIEWER);
    h.movedThreads.mockResolvedValue([moved("t-1", [VIEWER, OTHER])]);
    h.rows.mockResolvedValue([row("m-1", "t-1", OTHER)]);

    await wait(TICK_MS);
    // The look-back finds the same row again on the next tick.
    await wait(TICK_MS);

    const rung = frames.filter((frame) => frame.event === "message");
    expect(rung).toHaveLength(1);
    // The badge draws a number; bodies here would ship every thread's text to every tab.
    expect(rung[0]!.data).toBeNull();
  });

  it("watches broadcasts too, so a new announcement rings its recipients", async () => {
    const { frames } = await subscribe(VIEWER);
    h.movedThreads.mockResolvedValue([moved("b-1", [VIEWER, "viewer-2"])]);
    h.rows.mockResolvedValue([row("m-b", "b-1", "staff-1")]);

    await wait(TICK_MS);

    expect(h.movedThreads.mock.calls[0]![0].where.kind.in).toEqual(expect.arrayContaining(["broadcast", "team"]));
    expect(frames.filter((frame) => frame.event === "message")).toHaveLength(1);
  });

  it("does not ring for the viewer's own message, or a thread they are not in", async () => {
    const { frames } = await subscribe(VIEWER);
    h.movedThreads.mockResolvedValue([moved("t-1", [VIEWER, OTHER]), moved("t-2", ["someone", "else"])]);
    h.rows.mockResolvedValue([row("m-1", "t-1", VIEWER), row("m-2", "t-2", "someone")]);

    await wait(TICK_MS);

    expect(frames.filter((frame) => frame.event === "message")).toEqual([]);
  });
});

describe("an open thread", () => {
  beforeEach(() => {
    h.conversation.mockResolvedValue({ studentId: VIEWER, tutorId: OTHER });
  });

  it("gets the other side's messages whole, and never its own back", async () => {
    const { frames } = await subscribe(VIEWER, "?c=c-t-1");
    h.movedThreads.mockResolvedValue([moved("t-1", [VIEWER, OTHER])]);
    h.rows.mockResolvedValue([row("m-1", "t-1", OTHER), row("m-2", "t-1", VIEWER)]);

    await wait(TICK_MS);
    await wait(TICK_MS);

    const sent = frames.filter((frame) => frame.event === "message");
    expect(sent.map((frame) => (frame.data as { id: string }).id)).toEqual(["m-1"]);
    expect(sent[0]!.data).toMatchObject({ body: "See you at four.", senderId: OTHER });
  });

  it("rings `activity` when another of the viewer's threads moves", async () => {
    const { frames } = await subscribe(VIEWER, "?c=c-t-1");
    h.movedThreads.mockResolvedValue([moved("t-2", [VIEWER, "tutor-2"])]);
    h.rows.mockResolvedValue([row("m-9", "t-2", "tutor-2")]);

    await wait(TICK_MS);

    expect(frames.filter((frame) => frame.event === "activity")).toHaveLength(1);
    expect(frames.filter((frame) => frame.event === "message")).toEqual([]);
  });

  it("opens on a broadcast its recipient holds a seat in, with nobody's presence", async () => {
    // A broadcast is read-only on the dashboard, but it still arrives live.
    h.conversation.mockResolvedValue(null);
    h.seat.mockResolvedValue({ thread: { kind: "broadcast", participants: [] } });

    const { response, frames } = await subscribe(VIEWER, "?c=b-1");
    await wait(0);

    expect(response.status).toBe(200);
    expect(h.seat.mock.calls[0]![0].where.thread.kind.in).toContain("broadcast");
    expect(frames.map((frame) => frame.event)).toEqual(["ready"]);
  });

  it("is refused, before any stream opens, to somebody not in it", async () => {
    h.conversation.mockResolvedValue(null);
    h.seat.mockResolvedValue(null);

    const { response } = await subscribe("u-stranger", "?c=c-t-1");

    expect(response.status).toBe(404);
  });
});

describe("a restart's reconnects", () => {
  it("opens with a jittered retry between 5 and 30 seconds", async () => {
    const delays: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const { frames } = await subscribe(`user-${i}`);
      await wait(0);
      delays.push(Number(frames[0]!.retry));
    }

    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(5_000);
      expect(delay).toBeLessThanOrEqual(30_000);
    }
    // Spread out, not one number for every tab.
    expect(new Set(delays).size).toBeGreaterThan(1);
  });

  it("writes a comment line when it has been quiet for 25 seconds", async () => {
    const { comments } = await subscribe(VIEWER);
    await wait(24_000);
    expect(comments).toEqual([]);
    await wait(TICK_MS);
    expect(comments).toHaveLength(1);
  });

  it("asks for a reconnect within 8 to 12 minutes", async () => {
    const { frames } = await subscribe(VIEWER);
    await wait(8 * 60_000 - TICK_MS);
    expect(frames.map((frame) => frame.event)).not.toContain("reconnect");
    await wait(4 * 60_000 + TICK_MS);
    expect(frames.map((frame) => frame.event)).toContain("reconnect");
  });
});
