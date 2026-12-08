// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Team chat's writes, and the page loader's seat check.
 *
 * Team threads linked to the read-only conversation transcript, so nobody
 * could post in one. These hold the new surface to the two things that matter:
 * only the people in a thread can read or write it (a `convos.send` holder may
 * post into any CUSTOMER thread, visibly, but a team thread is colleagues
 * talking), and a line moves the thread's clock in its own transaction, which
 * is what the live stream watches. The database is a fake: .env points at
 * production.
 */

const state = vi.hoisted(() => ({
  thread: null as Record<string, unknown> | null,
  calls: [] as Array<{ path: string; args: Record<string, unknown> }>,
  audits: [] as Array<Record<string, unknown>>,
  updatedSeats: 1,
}));

const db = vi.hoisted(() => {
  const created = new Date("2026-12-08T09:00:00.000Z");
  const client: Record<string, unknown> = {
    thread: {
      findFirst: async (args: Record<string, unknown>) => {
        state.calls.push({ path: "thread.findFirst", args });
        return state.thread;
      },
      update: async (args: Record<string, unknown>) => {
        state.calls.push({ path: "thread.update", args });
        return {};
      },
    },
    message: {
      create: async (args: { data: Record<string, unknown> }) => {
        state.calls.push({ path: "message.create", args });
        return { id: "m-new", senderId: args.data.senderId, body: args.data.body, kind: "text", createdAt: created, deletedAt: null };
      },
      findMany: async (args: Record<string, unknown>) => {
        state.calls.push({ path: "message.findMany", args });
        return [];
      },
    },
    threadParticipant: {
      updateMany: async (args: Record<string, unknown>) => {
        state.calls.push({ path: "threadParticipant.updateMany", args });
        return { count: state.updatedSeats };
      },
    },
  };
  return client;
});

const auth = vi.hoisted(() => ({
  ctx: { staffId: "s-1", userId: "u-priya", username: "priya", level: "lead", capabilities: new Set(["convos.send"]) },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("../../_lib/access", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../_lib/access");
  return { ...actual, requireCapability: vi.fn(async () => auth.ctx) };
});
vi.mock("../../_lib/audit", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../_lib/audit");
  return {
    ...actual,
    mutateAs: vi.fn(async (_ctx: unknown, options: Record<string, unknown> & { run: (tx: unknown) => Promise<unknown> }) => {
      state.audits.push(options);
      return options.run(db);
    }),
  };
});

const { postTeamMessageAction, markTeamThreadReadAction, teamTypingAction } = await import("../actions");
const { loadTeamThread } = await import("../team-thread");
const { presenceOf } = await import("@/lib/chat/presence");

const seat = (userId: string, extra: Record<string, unknown> = {}) => ({
  userId,
  role: "staff",
  invisible: false,
  leftAt: null,
  ...extra,
});

const TEAM_THREAD = {
  id: "t-1",
  kind: "team",
  status: "active",
  participants: [seat("u-priya"), seat("u-anil")],
};

beforeEach(() => {
  state.thread = structuredClone(TEAM_THREAD);
  state.calls = [];
  state.audits = [];
  state.updatedSeats = 1;
});

describe("postTeamMessageAction", () => {
  it("posts the line, moves the thread's clock and reads it for the sender, in one audited write", async () => {
    const result = await postTeamMessageAction({ threadId: "t-1", body: "  Can you take the 4pm call?  " });

    expect(result).toEqual({
      ok: true,
      message: {
        id: "m-new",
        senderId: "u-priya",
        body: "Can you take the 4pm call?",
        kind: "text",
        createdAt: "2026-12-08T09:00:00.000Z",
        deletedAt: null,
      },
    });
    expect(state.calls.find((c) => c.path === "message.create")!.args.data).toEqual({
      threadId: "t-1",
      senderId: "u-priya",
      kind: "text",
      body: "Can you take the 4pm call?",
    });
    expect(state.calls.find((c) => c.path === "thread.update")!.args).toEqual({
      where: { id: "t-1" },
      data: { lastMessageAt: new Date("2026-12-08T09:00:00.000Z") },
    });
    expect(state.calls.find((c) => c.path === "threadParticipant.updateMany")!.args).toEqual({
      where: { threadId: "t-1", userId: "u-priya" },
      data: { lastReadAt: new Date("2026-12-08T09:00:00.000Z") },
    });
    // Audited, without a second copy of the words.
    expect(state.audits[0]).toMatchObject({ action: "thread.team.message", entityId: "t-1", after: { characters: 26 } });
    expect(JSON.stringify(state.audits[0]!.after)).not.toContain("4pm");
  });

  it("only looks for team threads", async () => {
    await postTeamMessageAction({ threadId: "t-1", body: "Hello" });
    expect(state.calls[0]!.args.where).toEqual({ id: "t-1", kind: "team" });
  });

  it("refuses a thread the sender is not in, even with convos.send", async () => {
    state.thread = { ...TEAM_THREAD, participants: [seat("u-anil"), seat("u-meera")] };

    const result = await postTeamMessageAction({ threadId: "t-1", body: "Hello" });

    expect(result).toEqual({ ok: false, error: "That thread is not one of yours." });
    expect(state.calls.some((c) => c.path === "message.create")).toBe(false);
  });

  it("refuses somebody who left, and a thread that does not exist, with the same words", async () => {
    state.thread = { ...TEAM_THREAD, participants: [seat("u-priya", { leftAt: new Date() }), seat("u-anil")] };
    const left = await postTeamMessageAction({ threadId: "t-1", body: "Hello" });

    state.thread = null;
    const missing = await postTeamMessageAction({ threadId: "t-404", body: "Hello" });

    expect(left).toEqual(missing);
    expect(left.ok).toBe(false);
  });

  it("refuses a closed thread in the contract's words", async () => {
    state.thread = { ...TEAM_THREAD, status: "closed" };

    const result = await postTeamMessageAction({ threadId: "t-1", body: "Hello" });

    expect(result).toEqual({ ok: false, error: "This conversation is closed. Reopen it to send a message." });
  });

  it("says what is wrong with the body", async () => {
    expect(await postTeamMessageAction({ threadId: "t-1", body: "   " })).toEqual({
      ok: false,
      error: "Write a message before sending.",
    });
    expect(await postTeamMessageAction({ threadId: "t-1", body: "x".repeat(4001) })).toEqual({
      ok: false,
      error: "Keep a message under 4,000 characters.",
    });
    expect(state.calls).toEqual([]);
  });
});

describe("markTeamThreadReadAction", () => {
  it("marks the caller's own seat in a team thread, and nobody else's", async () => {
    const result = await markTeamThreadReadAction("t-1");

    expect(result).toEqual({ ok: true });
    expect(state.calls[0]!.args).toEqual({
      where: { threadId: "t-1", userId: "u-priya", leftAt: null, thread: { kind: "team" } },
      data: { lastReadAt: expect.any(Date) },
    });
  });

  it("says no when there is no such seat", async () => {
    state.updatedSeats = 0;
    expect(await markTeamThreadReadAction("t-not-mine")).toEqual({ ok: false });
  });
});

describe("teamTypingAction", () => {
  it("marks the caller typing in that thread, for a few seconds", async () => {
    await teamTypingAction("t-typing");
    expect(presenceOf("u-priya", "t-typing")).toEqual({ online: true, typing: true });
  });
});

describe("loadTeamThread", () => {
  it("answers null for a thread the viewer holds no seat in", async () => {
    state.thread = null;

    const loaded = await loadTeamThread("t-1", "u-stranger");

    expect(loaded).toEqual({ thread: null, error: null });
    expect(state.calls[0]!.args.where).toEqual({
      id: "t-1",
      kind: "team",
      participants: { some: { userId: "u-stranger", leftAt: null } },
    });
  });

  it("names the colleague on the other side of a direct thread", async () => {
    state.thread = {
      id: "t-1",
      subject: null,
      status: "active",
      contextType: "TeamDirect",
      participants: [
        { userId: "u-priya", user: { firstName: "Priya", lastName: "N", username: "priya" } },
        { userId: "u-anil", user: { firstName: "Anil", lastName: null, username: "anil" } },
      ],
    };

    const { thread } = await loadTeamThread("t-1", "u-priya");

    expect(thread).toMatchObject({
      title: "Anil",
      direct: true,
      counterpart: { id: "u-anil", name: "Anil" },
      names: { "u-priya": "Priya N", "u-anil": "Anil" },
      messages: [],
      hasOlder: false,
    });
    // The window is its own query, with a limit.
    expect(state.calls.find((c) => c.path === "message.findMany")!.args).toMatchObject({ where: { threadId: "t-1" }, take: 51 });
  });
});
