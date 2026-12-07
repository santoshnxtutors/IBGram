import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Dual-write: atomic when the table is there, absent when it is not.
 *
 * Two claims, and the second one is the dangerous one.
 *
 * 1. When `Thread` exists, the mirror runs inside the SAME transaction as the
 *    write it mirrors. Not "also runs" — inside. A mirror that runs after the
 *    transaction commits can fail on its own, and the resulting drift is
 *    invisible until the nightly verifier, which restarts the seven-day clock
 *    the migration's step 3 depends on.
 *
 * 2. When `Thread` does NOT exist — which is the state of production until the
 *    migration is applied — nothing mirrors and messaging is completely
 *    unaffected. If this is wrong, deploying Phase 7 takes messaging down for
 *    every student and tutor on the site, caused by a feature nothing is
 *    reading yet. This is the test that stops that.
 *
 * The transaction client is a recording proxy rather than a copy of the spies,
 * so an assertion can tell "written through tx" apart from "written through
 * the top-level client". That distinction IS claim 1; a mock that collapses
 * the two would make it untestable.
 */

type Call = { path: string; args: unknown[] };

const state = vi.hoisted(() => ({
  /** What `SELECT EXISTS ... 'Thread'` should answer. */
  tableExists: true,
  /** How many of the next probes should throw, simulating a connection blip. */
  throwNextProbes: 0,
  /** Raw-query invocations, to prove the existence check is cached. */
  rawQueries: 0,
  /** Everything written through the transaction client. */
  txCalls: [] as Array<{ path: string; args: unknown[] }>,
  /** Everything written through the top-level client. */
  directCalls: [] as Array<{ path: string; args: unknown[] }>,
  /** Rows the fake database returns. */
  thread: null as { id: string } | null,
  conversation: null as Record<string, unknown> | null,
}));

const db = vi.hoisted(() => {
  /** Records every `<model>.<method>(...)` onto the given sink. */
  function recorder(sink: Array<{ path: string; args: unknown[] }>) {
    const model = (name: string) =>
      new Proxy(
        {},
        {
          get(_t, method: string) {
            return async (...args: unknown[]) => {
              sink.push({ path: `${name}.${method}`, args });

              if (name === "thread" && (method === "findUnique" || method === "findFirst")) {
                return state.thread;
              }
              if (name === "thread" && method === "upsert") return { id: "t-new" };
              if (name === "conversation" && method === "findUnique") return state.conversation;
              if (name === "conversation" && method === "upsert") {
                return (
                  state.conversation ?? {
                    id: "c-1",
                    studentId: "u-student",
                    tutorId: "u-tutor",
                    status: "active",
                    permanent: false,
                    lastMessageAt: null,
                    createdAt: new Date("2026-01-01T00:00:00.000Z"),
                  }
                );
              }
              if (name === "message" && method === "create") {
                return { id: "m-1", createdAt: new Date("2026-11-12T10:00:00.000Z") };
              }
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
            return async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient);
          }
          if (prop === "$queryRaw") {
            return async () => {
              state.rawQueries += 1;
              if (state.throwNextProbes > 0) {
                state.throwNextProbes -= 1;
                // What a pool timeout or a connection reset looks like here.
                throw Object.assign(new Error("Timed out fetching a connection"), {
                  code: "P2024",
                });
              }
              return [{ ok: state.tableExists }];
            };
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

const {
  mirrorConversation,
  mirrorMessage,
  mirrorStatus,
  resetThreadsTableCache,
  threadsAreAuthoritative,
  threadsReadFlagSet,
  threadsTableReady,
} = await import("../dual-write");

const CONVERSATION = {
  id: "c-1",
  studentId: "u-student",
  tutorId: "u-tutor",
  status: "active",
  permanent: false,
  lastMessageAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

function txPaths(): string[] {
  return state.txCalls.map((c: Call) => c.path);
}

beforeEach(() => {
  state.tableExists = true;
  state.throwNextProbes = 0;
  state.rawQueries = 0;
  state.txCalls.length = 0;
  state.directCalls.length = 0;
  state.thread = null;
  state.conversation = CONVERSATION;
  resetThreadsTableCache();
});

describe("threadsTableReady", () => {
  it("reports the table present when it is", async () => {
    expect(await threadsTableReady()).toBe(true);
  });

  it("reports the table absent when it is not", async () => {
    state.tableExists = false;
    expect(await threadsTableReady()).toBe(false);
  });

  it("asks the database once, then caches", async () => {
    // A per-request existence check would add a round trip to every message
    // send, to answer a question whose answer changes once, ever.
    await threadsTableReady();
    await threadsTableReady();
    await threadsTableReady();

    expect(state.rawQueries).toBe(1);
  });

  it("retries after a failed probe instead of remembering the failure", async () => {
    /**
     * The defect this replaces was silent and permanent.
     *
     * The probe reads `information_schema.tables`, a view that always exists,
     * so a genuinely missing `Thread` returns `ok: false` and never throws.
     * The ONLY way into the catch is a transient failure — a pool timeout, a
     * connection reset during a deploy, a restarting Postgres. This project
     * runs `connection_limit=1` with a 5-second `pool_timeout` and has
     * exhausted Postgres' connection slots before, so it is not remote.
     *
     * The old code cached `false` from that catch into a module-level
     * variable that nothing ever cleared. One blip on the first call in a
     * worker and that worker stopped mirroring for its whole life: messages
     * committed with `threadId: null`, new conversations got no thread,
     * closes were not mirrored. Nothing logged it. The drift surfaced only at
     * the next nightly verifier, by which point the seven-day clean streak the
     * read-flip depends on had reset to zero.
     */
    state.throwNextProbes = 1;

    expect(await threadsTableReady(), "a failed probe should answer false").toBe(false);

    // The next call must ASK AGAIN rather than return the remembered failure.
    expect(await threadsTableReady(), "the failure was cached and never retried").toBe(true);
    expect(state.rawQueries).toBe(2);
  });

  it("does not cache a negative answer either", async () => {
    // Before the migration is applied the probe legitimately answers false.
    // Caching that would mean a worker started before the migration never
    // mirrors again, even hours after the tables appear.
    state.tableExists = false;
    expect(await threadsTableReady()).toBe(false);

    state.tableExists = true;
    expect(await threadsTableReady(), "a 'not yet migrated' answer was cached").toBe(true);
  });

  it("still caches a positive answer, so the probe is not per-call", async () => {
    // The reason the cache exists at all: a round trip on every message send
    // to answer a question whose answer changes once, ever.
    expect(await threadsTableReady()).toBe(true);
    await threadsTableReady();
    await threadsTableReady();

    expect(state.rawQueries).toBe(1);
  });

  it("treats a failed check as 'not ready'", async () => {
    // Guessing the other way would let a database hiccup take messaging down.
    const broken = { ...db.client };
    Object.defineProperty(broken, "$queryRaw", {
      value: async () => {
        throw new Error("connection reset");
      },
    });

    vi.resetModules();
    vi.doMock("@/lib/db", () => ({ prisma: broken, default: broken }));
    const fresh = await import("../dual-write");

    expect(await fresh.threadsTableReady()).toBe(false);

    vi.doUnmock("@/lib/db");
    vi.resetModules();
  });
});

describe("mirrorConversation", () => {
  it("writes the thread and both participants through the transaction client", async () => {
    await mirrorConversation(db.txClient as never, CONVERSATION);

    expect(txPaths()).toEqual([
      "thread.upsert",
      "threadParticipant.upsert",
      "threadParticipant.upsert",
    ]);
    // Claim 1: nothing reached the top-level client, so nothing can commit
    // separately from the write it mirrors.
    expect(state.directCalls).toHaveLength(0);
  });

  it("upserts on conversationId, so a second call corrects rather than duplicates", async () => {
    await mirrorConversation(db.txClient as never, CONVERSATION);

    const upsert = state.txCalls.find((c: Call) => c.path === "thread.upsert")!;
    const args = upsert.args[0] as { where: { conversationId: string } };
    expect(args.where).toEqual({ conversationId: "c-1" });
  });

  it("dates the thread from the conversation, not from now", async () => {
    // Defaulting to now() would make every migrated thread look new and break
    // any "oldest first" ordering on the day of the migration.
    await mirrorConversation(db.txClient as never, CONVERSATION);

    const upsert = state.txCalls.find((c: Call) => c.path === "thread.upsert")!;
    const args = upsert.args[0] as { create: { createdAt: Date; kind: string } };
    expect(args.create.createdAt).toEqual(CONVERSATION.createdAt);
    expect(args.create.kind).toBe("tutoring");
  });

  it("gives the participants their roles", async () => {
    await mirrorConversation(db.txClient as never, CONVERSATION);

    const roles = state.txCalls
      .filter((c: Call) => c.path === "threadParticipant.upsert")
      .map((c: Call) => (c.args[0] as { create: { userId: string; role: string } }).create);

    expect(roles).toEqual([
      expect.objectContaining({ userId: "u-student", role: "student" }),
      expect.objectContaining({ userId: "u-tutor", role: "tutor" }),
    ]);
  });
});

describe("mirrorMessage", () => {
  it("finds the thread through conversationId, never a passed-in id", async () => {
    // A caller handing over the wrong thread id is the failure the verifier
    // reports as "same count, different hash" — the hardest kind to trace.
    state.thread = { id: "t-1" };

    await mirrorMessage(db.txClient as never, {
      conversationId: "c-1",
      messageId: "m-1",
      createdAt: new Date("2026-11-12T10:00:00.000Z"),
    });

    const lookup = state.txCalls.find((c: Call) => c.path === "thread.findUnique")!;
    expect((lookup.args[0] as { where: unknown }).where).toEqual({ conversationId: "c-1" });
    expect(txPaths()).toEqual(["thread.findUnique", "message.update", "thread.update"]);
  });

  it("creates the thread first when the conversation has none yet", async () => {
    // A conversation created before the migration whose first message arrives
    // after it. Skipping the link would leave a message the backfill has
    // already passed over and will never revisit.
    state.thread = null;

    await mirrorMessage(db.txClient as never, {
      conversationId: "c-1",
      messageId: "m-1",
      createdAt: new Date("2026-11-12T10:00:00.000Z"),
    });

    expect(txPaths()).toEqual([
      "thread.findUnique",
      "conversation.findUnique",
      "thread.upsert",
      "threadParticipant.upsert",
      "threadParticipant.upsert",
      "message.update",
      "thread.update",
    ]);
  });

  it("does nothing when the conversation has been deleted underneath it", async () => {
    state.thread = null;
    state.conversation = null;

    await mirrorMessage(db.txClient as never, {
      conversationId: "gone",
      messageId: "m-1",
      createdAt: new Date(),
    });

    expect(txPaths()).toEqual(["thread.findUnique", "conversation.findUnique"]);
  });
});

describe("mirrorStatus", () => {
  it("uses updateMany, so a missing thread is not an error", async () => {
    /**
     * `update` would throw P2025 and roll back the status change on the
     * conversation — breaking "close this thread" for any conversation the
     * backfill has not reached, which during step 2 is most of them.
     */
    await mirrorStatus(db.txClient as never, "c-1", "closed");

    expect(txPaths()).toEqual(["thread.updateMany"]);
    const call = state.txCalls[0] as Call;
    expect((call.args[0] as { where: unknown }).where).toEqual({ conversationId: "c-1" });
  });
});

describe("threadsAreAuthoritative", () => {
  /**
   * Now async, and deliberately so: the flag alone is not enough to flip
   * reads. It also requires the table to exist, because "flag set" plus
   * "migration not applied" writes to `Conversation`, skips the mirror by
   * design, reads from `Thread`, and finds nothing — every message sends and
   * then vanishes with a healthy log on every side.
   *
   * These three assertions used to call it synchronously. That stopped
   * compiling into a meaningful check the moment the signature changed: an
   * un-awaited async call returns a Promise, every Promise is truthy, and
   * `expect(promise).toBe(false)` fails loudly. It failing is what flagged
   * the change — worth noting, because the same mistake inverted (asserting
   * `toBeTruthy`) would have passed forever while testing nothing.
   */
  beforeEach(() => {
    state.tableExists = true;
    resetThreadsTableCache();
  });

  it("is false by default", async () => {
    delete process.env.THREADS_READ_SOURCE;
    expect(await threadsAreAuthoritative()).toBe(false);
  });

  it("is false for an unset or misspelled value", async () => {
    // The safe direction. The old model is the one with the message history in
    // it, so a typo must not silently point reads at an empty table.
    for (const value of ["", "  ", "threads", "Thread ", "conversation", "true", "1"]) {
      process.env.THREADS_READ_SOURCE = value;
      expect(await threadsAreAuthoritative(), `"${value}" flipped reads`).toBe(
        value.trim().toLowerCase() === "thread",
      );
    }
  });

  it("is true only for exactly 'thread', case and space insensitive", async () => {
    for (const value of ["thread", "THREAD", "  Thread  "]) {
      process.env.THREADS_READ_SOURCE = value;
      expect(await threadsAreAuthoritative(), `"${value}" did not flip reads`).toBe(true);
    }
    delete process.env.THREADS_READ_SOURCE;
  });

  it("refuses to flip reads when the migration is not applied", async () => {
    // The combination that loses messages in front of the user. `.env` files
    // travel between environments, so a flag set during a staging rehearsal is
    // one copy away from doing this in production.
    state.tableExists = false;
    resetThreadsTableCache();
    process.env.THREADS_READ_SOURCE = "thread";

    expect(await threadsAreAuthoritative()).toBe(false);
    delete process.env.THREADS_READ_SOURCE;
  });

  it("separates the flag from the decision", async () => {
    // `threadsReadFlagSet` answers "what did the operator ask for", which the
    // runbook and any future diagnostic needs to report independently of
    // whether it was honoured. Collapsing the two would make
    // "flag set but ignored" indistinguishable from "flag not set".
    state.tableExists = false;
    resetThreadsTableCache();
    process.env.THREADS_READ_SOURCE = "thread";

    expect(threadsReadFlagSet()).toBe(true);
    expect(await threadsAreAuthoritative()).toBe(false);
    delete process.env.THREADS_READ_SOURCE;
  });
});
