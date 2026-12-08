// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `runThreadVerify` assembles the counts and the four comparison queries into
 * one report, and the nightly sweep records its `ok`. The SQL runs only against
 * a real Postgres; what is pinned here is that every query's rows become a
 * problem and that `ok` comes from the same list. A fake client: .env points at
 * production.
 */

const h = vi.hoisted(() => ({
  counts: [4, 6, 4, 9, 9, 9, 8, 1] as number[],
  drift: [] as unknown[],
  mislinked: [] as unknown[],
  wrong: [] as unknown[],
  orphans: [] as unknown[],
}));

vi.mock("@/lib/db", () => {
  let call = 0;
  const count = vi.fn(async () => h.counts[call++ % h.counts.length]!);
  const prisma = {
    conversation: { count },
    thread: { count },
    threadParticipant: { count },
    message: { count },
    $queryRawUnsafe: vi.fn(async (sql: string) => {
      if (sql.includes("by_conversation")) return h.drift;
      if (sql.includes("IS DISTINCT FROM")) return h.mislinked;
      if (sql.includes("'both student and tutor'")) return h.wrong;
      return h.orphans;
    }),
    reset: () => {
      call = 0;
    },
  };
  return { prisma, default: prisma };
});

const { runThreadVerify } = await import("../verify");
const { prisma } = (await import("@/lib/db")) as unknown as { prisma: { reset: () => void } };

beforeEach(() => {
  prisma.reset();
  // conversations, threads, tutoring threads, participants, messages, linked, tutoring participants, staff
  h.counts = [4, 6, 4, 9, 9, 9, 8, 1];
  h.drift = [];
  h.mislinked = [];
  h.wrong = [];
  h.orphans = [];
});

describe("runThreadVerify", () => {
  it("is clean when every query agrees, and reports staff without judging them", async () => {
    const report = await runThreadVerify();

    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.counts).toEqual({
      conversations: 4,
      threads: 6,
      tutoringThreads: 4,
      tutoringParticipants: 8,
      messages: 9,
      linkedMessages: 9,
    });
    expect(report.staffParticipants).toBe(1);
  });

  it("turns every disagreeing row into a problem, and is not ok", async () => {
    h.counts = [4, 6, 4, 9, 9, 8, 8, 0];
    h.drift = [
      { conversationId: "c-1", threadId: "t-1", sourceCount: 3, threadCount: 2, sourceHash: "a", threadHash: "b" },
    ];
    h.mislinked = [{ messageId: "m-9", messageConversation: "c-2", threadConversation: "c-3" }];
    h.wrong = [{ threadId: "t-4", conversationId: "c-4", missing: "tutor" }];
    h.orphans = [{ id: "t-5" }];

    const report = await runThreadVerify();

    expect(report.ok).toBe(false);
    expect(report.problems).toEqual([
      "1 message(s) have no threadId — the backfill did not reach them",
      "thread t-1 holds 2 messages, its conversation holds 3",
      "message m-9 is linked to a thread from another conversation",
      "thread t-4 is missing its tutor",
      "thread t-5 is a tutoring thread with no conversation behind it",
    ]);
    expect(report.drift[0]!.problem.kind).toBe("message-count");
    expect(report.verdict).toMatch(/^5 problem\(s\) found/);
  });
});
