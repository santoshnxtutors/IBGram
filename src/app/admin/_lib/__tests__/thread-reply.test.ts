import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The staff reply, and the SLA clock it stops.
 *
 * This exists because of a gap that no type, lint rule or other test could
 * have caught: `Thread.firstStaffReplyAt` was READ in six places — the SLA
 * badge, the "waiting longest first" sort, the breach filter,
 * `unansweredMinutes()` — and WRITTEN in none.
 *
 * The consequence was not a crash. Every support thread simply reported itself
 * unanswered for ever: answer a family in two minutes and the inbox would
 * still show that thread reddening through "due" into "breached", and the
 * queue would keep sorting answered threads above waiting ones. The inbox's
 * headline feature was wrong in the one direction nobody questions, because a
 * queue that says work is overdue is never suspected of lying.
 *
 * So the assertions here are about the WRITE, and specifically about it
 * happening exactly once.
 */

const state = vi.hoisted(() => ({
  thread: null as Record<string, unknown> | null,
  /** Every write the transaction performed, in order. */
  calls: [] as Array<{ path: string; args: Record<string, unknown> }>,
  /** What `thread.updateMany` should report as matched. */
  updateManyCount: 1,
}));

const db = vi.hoisted(() => {
  const record = (path: string, result: unknown) => async (args: Record<string, unknown>) => {
    state.calls.push({ path, args });
    return result;
  };

  const client: Record<string, unknown> = {
    thread: {
      findUnique: async () => state.thread,
      update: record("thread.update", { id: "t-1" }),
      updateMany: async (args: Record<string, unknown>) => {
        state.calls.push({ path: "thread.updateMany", args });
        return { count: state.updateManyCount };
      },
    },
    message: { create: record("message.create", { id: "m-1" }) },
    auditLog: { create: record("auditLog.create", { id: "a-1" }) },
    // A staff reply now notifies the non-staff participants in the same
    // transaction. Without this model on the fake client the action threw into
    // its own catch and returned `{ ok: false }` — the mock was incomplete,
    // not the code.
    notification: { createMany: record("notification.createMany", { count: 1 }) },
  };
  client.$transaction = async (fn: unknown) =>
    typeof fn === "function" ? await (fn as (tx: unknown) => Promise<unknown>)(client) : undefined;
  return client;
});

const auth = vi.hoisted(() => ({
  ctx: {
    staffId: "s-1",
    userId: "u-staff",
    username: "priya",
    level: "lead",
    capabilities: new Set(["convos.view", "convos.send"]),
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../access", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../access");
  return {
    ...actual,
    requireCapability: vi.fn(async () => auth.ctx),
    requireConfirmed: vi.fn(async () => auth.ctx),
  };
});
vi.mock("../audit", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../audit");
  return {
    ...actual,
    mutateAs: vi.fn(
      async (
        _ctx: unknown,
        options: { run: (tx: unknown) => Promise<unknown> },
      ) => options.run(db),
    ),
  };
});
vi.mock("@/lib/notifications/event", () => ({
  DISPATCH_RECIPIENT_CAP: 200,
  dispatchEvent: vi.fn(async () => ({ rules: 0, recipients: 0, error: null })),
}));

const { replyAsStaffAction } = await import("../thread-actions");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

const SUPPORT_THREAD = {
  id: "t-1",
  kind: "support",
  status: "active",
  conversationId: null,
  firstStaffReplyAt: null,
  participants: [{ userId: "u-student", role: "student", invisible: false, leftAt: null }],
};

beforeEach(() => {
  state.calls.length = 0;
  state.updateManyCount = 1;
  state.thread = { ...SUPPORT_THREAD };
});

function callOf(path: string) {
  return state.calls.find((c) => c.path === path);
}

describe("replyAsStaffAction", () => {
  it("stops the SLA clock on the first reply", async () => {
    const result = await replyAsStaffAction(form({ threadId: "t-1", body: "Looking into this now." }));

    expect(result).toEqual({
      ok: true,
      message: "Sent. This was the first reply, so the SLA clock has stopped.",
    });

    const stop = callOf("thread.updateMany");
    expect(stop, "nothing wrote firstStaffReplyAt — the clock never stops").toBeDefined();
    expect((stop!.args.data as { firstStaffReplyAt: Date }).firstStaffReplyAt).toBeInstanceOf(Date);
  });

  it("guards the stop in the WHERE, not in a surrounding if", async () => {
    /**
     * `firstStaffReplyAt` means FIRST, so it must be set once and never moved.
     * Read-then-write is a race: two staff replying in the same moment both
     * read null, and the later write silently redefines when the thread was
     * first answered. Putting `firstStaffReplyAt: null` in the WHERE makes the
     * second write match no rows.
     */
    await replyAsStaffAction(form({ threadId: "t-1", body: "On it." }));

    const stop = callOf("thread.updateMany")!;
    expect(stop.args.where).toEqual({ id: "t-1", firstStaffReplyAt: null });
  });

  it("does not claim to have stopped a clock that was already stopped", async () => {
    state.thread = { ...SUPPORT_THREAD, firstStaffReplyAt: new Date("2026-11-01") };
    state.updateManyCount = 0; // the guarded update matches nothing

    const result = await replyAsStaffAction(form({ threadId: "t-1", body: "Following up." }));

    expect(result).toEqual({ ok: true, message: "Sent." });
  });

  it("sends the message before it touches the clock", async () => {
    // The clock records when a reply was sent. Stopping it first and then
    // failing to send would leave a thread marked answered that nobody
    // answered — the one state the inbox must never be able to reach.
    await replyAsStaffAction(form({ threadId: "t-1", body: "Hello." }));

    const paths = state.calls.map((c) => c.path);
    expect(paths.indexOf("message.create")).toBeLessThan(paths.indexOf("thread.updateMany"));
  });

  it("writes a null conversationId for a thread that has no conversation", async () => {
    // Support, team and broadcast threads have no `Conversation`. Before
    // `Message.conversationId` was relaxed to nullable, this write was
    // impossible and those three kinds could hold no messages at all.
    await replyAsStaffAction(form({ threadId: "t-1", body: "Hello." }));

    const created = callOf("message.create")!;
    expect((created.args.data as { conversationId: unknown }).conversationId).toBeNull();
  });

  it("carries the conversationId on a tutoring thread, so the dashboards still see it", async () => {
    // During dual-write the dashboards still read `Conversation`. A reply with
    // a null conversationId would be invisible to the tutor it was sent to.
    state.thread = {
      ...SUPPORT_THREAD,
      kind: "tutoring",
      conversationId: "c-1",
      participants: [
        { userId: "u-student", role: "student", invisible: false, leftAt: null },
        { userId: "u-tutor", role: "tutor", invisible: false, leftAt: null },
      ],
    };

    await replyAsStaffAction(form({ threadId: "t-1", body: "Hello." }));

    const created = callOf("message.create")!;
    expect((created.args.data as { conversationId: unknown }).conversationId).toBe("c-1");
  });

  it("notifies the waiting participant, in the same transaction as the message", async () => {
    /**
     * Without this the reply was delivered silently: the message was written
     * and the only way the user learned of it was opening the thread on the
     * off-chance. For a queue whose whole promise is "we will reply here",
     * that is the difference between a feature and a disappointment.
     */
    await replyAsStaffAction(form({ threadId: "t-1", body: "Looking into this." }));

    const notify = callOf("notification.createMany");
    expect(notify, "the reply notified nobody").toBeDefined();

    const rows = (notify!.args as { data: Array<Record<string, unknown>> }).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe("u-student");
    // Exactly one of userId/staffId is set — the database enforces it with a
    // check constraint, so a staffId here would fail the insert at runtime.
    expect(rows[0]!.staffId).toBeNull();
    expect(rows[0]!.subjectId).toBe("t-1");
  });

  it("does not notify the staff member who sent it", async () => {
    // Staff have the inbox. A notification to the sender is noise that trains
    // people to ignore the ones that matter.
    state.thread = {
      ...SUPPORT_THREAD,
      participants: [
        { userId: "u-student", role: "student", invisible: false, leftAt: null },
        { userId: "u-staff", role: "staff", invisible: false, leftAt: null },
      ],
    };

    await replyAsStaffAction(form({ threadId: "t-1", body: "On it." }));

    const rows = (callOf("notification.createMany")!.args as {
      data: Array<Record<string, unknown>>;
    }).data;
    expect(rows.map((r) => r.userId)).toEqual(["u-student"]);
  });

  it("does not notify an invisible observer", async () => {
    // Notifying one would tell the student somebody is watching, which is the
    // single thing the invisible flag exists to prevent.
    state.thread = {
      ...SUPPORT_THREAD,
      participants: [
        { userId: "u-student", role: "student", invisible: false, leftAt: null },
        { userId: "u-spy", role: "observer", invisible: true, leftAt: null },
      ],
    };

    await replyAsStaffAction(form({ threadId: "t-1", body: "On it." }));

    const rows = (callOf("notification.createMany")!.args as {
      data: Array<Record<string, unknown>>;
    }).data;
    expect(rows.map((r) => r.userId)).toEqual(["u-student"]);
  });

  it("refuses a closed thread, and does not touch the clock", async () => {
    state.thread = { ...SUPPORT_THREAD, status: "closed" };

    const result = await replyAsStaffAction(form({ threadId: "t-1", body: "Hello." }));

    expect(result).toEqual({
      ok: false,
      error: "This conversation is closed. Reopen it to send a message.",
    });
    expect(state.calls, "a refused reply still wrote to the database").toHaveLength(0);
  });

  it("refuses an empty message with a readable reason", async () => {
    // This project's bundled zod reports "Invalid input" for any rule without
    // its own message, which tells the person typing nothing at all.
    const result = await replyAsStaffAction(form({ threadId: "t-1", body: "   " }));

    expect(result).toEqual({ ok: false, error: "Write a message before sending." });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses a message over the dashboard's own limit", async () => {
    const result = await replyAsStaffAction(form({ threadId: "t-1", body: "x".repeat(4001) }));

    expect(result).toEqual({ ok: false, error: "Keep a message under 4,000 characters." });
    expect(state.calls).toHaveLength(0);
  });

  it("reports a vanished thread rather than throwing", async () => {
    state.thread = null;

    const result = await replyAsStaffAction(form({ threadId: "gone", body: "Hello." }));

    expect(result).toEqual({ ok: false, error: "That conversation no longer exists." });
  });
});
