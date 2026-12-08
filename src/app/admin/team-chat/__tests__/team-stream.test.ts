/**
 * @vitest-environment node
 *
 * A route handler: it runs on Node in production, so it runs on Node here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/admin/team-chat/stream/`: team chat, live.
 *
 * The admin session cookie is scoped to `/admin`, so team chat cannot use the
 * dashboards' `/api/threads/stream`, and before this nothing in the console
 * opened an EventSource at all: a line in a team thread appeared on the next
 * page load. Driven for real with the session, the capability and Prisma
 * mocked, and the shared hub left real, because "does a team line reach the
 * colleague with the thread open" is a question about the hub's filter too.
 */

const h = vi.hoisted(() => ({
  session: true,
  denied: false,
  seat: vi.fn(),
  movedThreads: vi.fn(),
  rows: vi.fn(),
}));

vi.mock("../../_lib/admin-auth", () => ({
  requireAdminRequest: () =>
    h.session ? { username: "priya" } : Response.json({ error: "Admin session required." }, { status: 401 }),
}));
vi.mock("../../_lib/access", () => ({
  requireCapabilityForApi: vi.fn(async () =>
    h.denied ? Response.json({ error: "Not found." }, { status: 404 }) : { userId: "u-priya", staffId: "s-1" },
  ),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../_lib/threads", () => ({
  TEAM_DIRECT: "TeamDirect",
  isPlaceholderUserId: (id: string) => id.startsWith("env:"),
}));
vi.mock("@/lib/threads/dual-write", () => ({ threadsTableReady: async () => true }));
vi.mock("@/lib/db", () => {
  const prisma = {
    threadParticipant: { findFirst: h.seat },
    thread: { findMany: h.movedThreads },
    conversation: { findMany: vi.fn(async () => []) },
    message: { findMany: h.rows },
  };
  return { prisma, default: prisma };
});

const NOW = new Date("2026-12-08T09:00:00.000Z");
const TICK_MS = 2_000;

type Frame = { event: string; data: unknown };

let GET: (typeof import("../stream/route"))["GET"];
let markTyping: (typeof import("@/lib/chat/presence"))["markTyping"];
let aborts: AbortController[] = [];

async function open(query = "") {
  const abort = new AbortController();
  aborts.push(abort);
  const response = await GET({
    nextUrl: new URL(`http://localhost/admin/team-chat/stream/${query}`),
    headers: new Headers(),
    signal: abort.signal,
  } as unknown as Parameters<typeof GET>[0]);

  const frames: Frame[] = [];
  const decoder = new TextDecoder();
  void response.body?.pipeTo(
    new WritableStream({
      write(chunk) {
        const block = decoder.decode(chunk);
        if (block.startsWith(":")) return;
        const field = (name: string) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}: `))
            ?.slice(name.length + 2);
        frames.push({ event: field("event") ?? "", data: JSON.parse(field("data") ?? "null") });
      },
    }),
  );
  return { response, frames };
}

async function wait(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise((resolve) => setImmediate(resolve));
}

const directSeat = { thread: { contextType: "TeamDirect", participants: [{ userId: "u-anil" }] } };

beforeEach(async () => {
  vi.resetModules();
  h.seat.mockReset();
  h.movedThreads.mockReset().mockResolvedValue([]);
  h.rows.mockReset().mockResolvedValue([]);
  h.session = true;
  h.denied = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  ({ GET } = await import("../stream/route"));
  ({ markTyping } = await import("@/lib/chat/presence"));
});

afterEach(() => {
  for (const abort of aborts) abort.abort();
  aborts = [];
  vi.useRealTimers();
});

describe("who may open it", () => {
  it("needs an admin session", async () => {
    h.session = false;
    const { response } = await open("?c=t-1");
    expect(response.status).toBe(401);
  });

  it("needs convos.send, answered as a 404", async () => {
    h.denied = true;
    const { response } = await open("?c=t-1");
    expect(response.status).toBe(404);
  });

  it("refuses a team thread the viewer is not in, before any stream opens", async () => {
    h.seat.mockResolvedValue(null);

    const { response } = await open("?c=t-someone-elses");

    expect(response.status).toBe(404);
    // The seat lookup is the viewer's own, in a team thread, still seated.
    expect(h.seat.mock.calls[0]![0].where).toMatchObject({
      threadId: "t-someone-elses",
      userId: "u-priya",
      leftAt: null,
      thread: { kind: "team" },
    });
  });
});

describe("an open team thread", () => {
  it("streams a colleague's line whole, through the shared poller", async () => {
    h.seat.mockResolvedValue(directSeat);
    const { response, frames } = await open("?c=t-1");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");

    h.movedThreads.mockResolvedValue([{ id: "t-1", conversationId: null, participants: [{ userId: "u-priya" }, { userId: "u-anil" }] }]);
    h.rows.mockResolvedValue([
      {
        id: "m-1",
        threadId: "t-1",
        conversationId: null,
        senderId: "u-anil",
        body: "Can you take the 4pm call?",
        kind: "text",
        attachmentUrl: null,
        attachmentName: null,
        attachmentMime: null,
        attachmentSize: null,
        meta: null,
        replyToId: null,
        createdAt: new Date(NOW.getTime() + 500),
        readAt: null,
        deletedAt: null,
      },
    ]);

    await wait(TICK_MS);

    // The hub watches team threads; without "team" in its kinds this line never moves.
    expect(h.movedThreads.mock.calls[0]![0].where.kind.in).toContain("team");
    const lines = frames.filter((frame) => frame.event === "message");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.data).toMatchObject({ id: "m-1", senderId: "u-anil", body: "Can you take the 4pm call?" });
  });

  it("reports the colleague typing in a direct thread", async () => {
    h.seat.mockResolvedValue(directSeat);
    const { frames } = await open("?c=t-1");

    markTyping("u-anil", "t-1");
    await wait(TICK_MS);

    const presence = frames.filter((frame) => frame.event === "presence").map((frame) => frame.data);
    expect(presence).toContainEqual({ online: true, typing: true });
  });

  it("reports nobody's presence in a group", async () => {
    h.seat.mockResolvedValue({ thread: { contextType: null, participants: [{ userId: "u-anil" }] } });
    const { frames } = await open("?c=t-group");

    markTyping("u-anil", "t-group");
    await wait(TICK_MS);

    expect(frames.filter((frame) => frame.event === "presence")).toEqual([]);
  });
});
