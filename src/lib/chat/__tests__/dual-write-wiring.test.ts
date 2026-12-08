import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Does the dual-write actually reach the live chat path — and does its absence
 * leave that path alone?
 *
 * `dual-write.test.ts` tests the mirror functions. This tests the WIRING: that
 * `src/lib/chat/service.ts` calls them, in a transaction, and only when the
 * table is there. The two are different claims and the second one is the
 * dangerous one.
 *
 * The scenario this file exists for: Phase 7 is deployed, the migration has
 * not been applied yet, and a student sends a message. If the mirror runs
 * anyway, the `Thread` write fails, the transaction rolls back, and the
 * message is lost — messaging goes down for the whole site, caused by a
 * feature nothing is reading yet. There is no gate that catches that except a
 * test, because every type checks and every unit test of the mirror passes.
 */

type Call = { path: string; args: unknown[] };

const state = vi.hoisted(() => ({
  tableExists: true,
  // Whether the conversation's other party has blocked the sender.
  blocked: false,
  txCalls: [] as Array<{ path: string; args: unknown[] }>,
  directCalls: [] as Array<{ path: string; args: unknown[] }>,
  transactions: 0,
}));

const CONVERSATION = {
  id: "c-1",
  studentId: "u-student",
  tutorId: "u-tutor",
  status: "active",
  permanent: false,
  lastMessageAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  student: { id: "u-student", firstName: "Sam", lastName: null, email: "sam@example.com", avatarUrl: null },
  tutor: { id: "u-tutor", firstName: "Tara", lastName: null, email: "tara@example.com", avatarUrl: null },
};

const db = vi.hoisted(() => {
  function recorder(sink: Array<{ path: string; args: unknown[] }>) {
    const model = (name: string) =>
      new Proxy(
        {},
        {
          get(_t, method: string) {
            return async (...args: unknown[]) => {
              sink.push({ path: `${name}.${method}`, args });

              if (name === "conversation" && (method === "findUnique" || method === "upsert")) {
                return CONVERSATION;
              }
              if (name === "thread" && (method === "findUnique" || method === "findFirst")) {
                return { id: "t-1" };
              }
              if (name === "thread" && method === "upsert") return { id: "t-1" };
              if (name === "message" && method === "create") {
                return {
                  id: "m-1",
                  senderId: "u-student",
                  body: "hello",
                  kind: "text",
                  createdAt: new Date("2026-11-12T10:00:00.000Z"),
                  readAt: null,
                  deletedAt: null,
                  replyToId: null,
                };
              }
              if (name === "message" && method === "findFirst") return null;
              // Explicit, not the default reply below: that default is a
              // truthy row, which the block check reads as "this person has
              // been blocked" — every send in this file would be refused.
              if (name === "userBlock") return state.blocked ? { id: "b-1" } : null;
              if (name === "tutor" && method === "findMany") return [];
              return { id: "x", count: 0, status: "active" };
            };
          },
        },
      );

    return new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "$transaction") {
            return async (fn: (tx: unknown) => Promise<unknown>) => {
              state.transactions += 1;
              return fn(txClient);
            };
          }
          if (prop === "$queryRaw") {
            return async () => [{ ok: state.tableExists }];
          }
          return model(prop);
        },
      },
    );
  }

  const txClient = recorder(state.txCalls);
  const client = recorder(state.directCalls);
  return { client, txClient };
});

vi.mock("@/lib/db", () => ({ prisma: db.client, default: db.client }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/chat/presence", () => ({
  markSeen: vi.fn(async () => undefined),
  presenceOf: vi.fn(async () => new Map()),
}));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/google-calendar", () => ({ createDemoMeeting: vi.fn() }));
vi.mock("@/lib/uploads", () => ({ storeUpload: vi.fn() }));

const { openConversation, postMessage, setConversationStatus } = await import("../service");
const { resetThreadsTableCache } = await import("@/lib/threads/dual-write");

function allPaths(): string[] {
  return [...state.txCalls, ...state.directCalls].map((c: Call) => c.path);
}

function threadWrites(): string[] {
  return allPaths().filter((p) => p.startsWith("thread.") || p.startsWith("threadParticipant."));
}

beforeEach(() => {
  state.blocked = false;
  state.txCalls.length = 0;
  state.directCalls.length = 0;
  state.transactions = 0;
  state.tableExists = true;
  resetThreadsTableCache();
});

describe("with the migration applied", () => {
  it("postMessage writes the message and its mirror in ONE transaction", async () => {
    const result = await postMessage("u-student", "c-1", "hello");

    expect("message" in result, "the message was not created").toBe(true);
    expect(state.transactions).toBe(1);

    // Every write — the message, the conversation clock, the thread link —
    // went through the transaction client. Nothing escaped to the top-level
    // client, where it could commit separately.
    expect(state.txCalls.map((c: Call) => c.path)).toEqual([
      "message.create",
      "conversation.update",
      "thread.findUnique",
      "message.update",
      "thread.update",
    ]);
  });

  it("openConversation creates the thread in the same transaction", async () => {
    await openConversation("u-student", "u-tutor");

    expect(state.transactions).toBe(1);
    expect(state.txCalls.map((c: Call) => c.path)).toEqual([
      "conversation.upsert",
      "thread.upsert",
      "threadParticipant.upsert",
      "threadParticipant.upsert",
    ]);
  });

  it("setConversationStatus mirrors the status", async () => {
    await setConversationStatus("u-tutor", "c-1", "closed");

    expect(state.txCalls.map((c: Call) => c.path)).toEqual([
      "conversation.update",
      "thread.updateMany",
    ]);
  });

  it("openConversation joins a caller's transaction instead of opening its own", async () => {
    // The admin's pairing route runs it inside the audit transaction, so the
    // conversation, its thread and the audit row commit or roll back together.
    await openConversation("u-student", "u-tutor", true, db.txClient as unknown as Parameters<typeof openConversation>[3]);

    expect(state.transactions).toBe(0);
    expect(state.txCalls.map((c: Call) => c.path)).toEqual([
      "conversation.upsert",
      "thread.upsert",
      "threadParticipant.upsert",
      "threadParticipant.upsert",
    ]);
    expect(state.directCalls.map((c: Call) => c.path)).toEqual([]);
  });
});

describe("with the migration NOT applied", () => {
  beforeEach(() => {
    state.tableExists = false;
    resetThreadsTableCache();
  });

  /**
   * The test this file was written for.
   *
   * If any of these three start touching `Thread` when the table is absent,
   * the transaction aborts and the user's message is lost. That is a site-wide
   * messaging outage introduced by a migration nobody has run yet, and it
   * would ship green: the types are fine, and every unit test of the mirror
   * passes because the mirror itself is correct.
   */
  it("postMessage still delivers the message and touches no thread table", async () => {
    const result = await postMessage("u-student", "c-1", "hello");

    expect("message" in result, "the message was lost when Thread was absent").toBe(true);
    expect(allPaths()).toContain("message.create");
    expect(threadWrites(), "a thread write was attempted with no Thread table").toEqual([]);
  });

  it("openConversation still opens the conversation", async () => {
    await openConversation("u-student", "u-tutor");

    expect(allPaths()).toContain("conversation.upsert");
    expect(threadWrites()).toEqual([]);
  });

  it("setConversationStatus still closes the thread", async () => {
    const result = await setConversationStatus("u-tutor", "c-1", "closed");

    expect(result, "closing a conversation failed when Thread was absent").not.toBeNull();
    expect(allPaths()).toContain("conversation.update");
    expect(threadWrites()).toEqual([]);
  });
});

describe("a block is enforced on the send path, not just recorded", () => {
  /**
   * The safety report flow tells a child "Reported and blocked. The tutor can
   * no longer message you here." For a while that sentence was shown and the
   * tutor COULD still message them: `blockRefusal` existed and was tested,
   * and nothing called it. A helper with its own passing test is exactly how
   * that ships. This test goes through `postMessage` itself.
   */
  it("refuses a message to someone who has blocked the sender, and writes nothing", async () => {
    state.blocked = true;
    const { BLOCKED_SEND } = await import("../safety");

    const result = await postMessage("u-tutor", "c-1", "hello again");

    expect(result).toEqual({ error: BLOCKED_SEND });
    expect(state.transactions, "a transaction ran for a refused message").toBe(0);
    expect(
      [...state.txCalls, ...state.directCalls].some((c: Call) => c.path === "message.create"),
      "the message was written despite the block",
    ).toBe(false);
  });

  it("does not tell the blocked person they were blocked", async () => {
    // Telling them is how a block turns into a confrontation with a child.
    state.blocked = true;
    const result = await postMessage("u-tutor", "c-1", "hello again");
    const text = "error" in result ? String(result.error) : "";
    expect(text).not.toMatch(/block/i);
  });

  it("still delivers when nobody is blocked", async () => {
    state.blocked = false;
    const result = await postMessage("u-student", "c-1", "hello");
    expect("message" in result).toBe(true);
  });
});
