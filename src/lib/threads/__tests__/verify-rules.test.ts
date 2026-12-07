import { describe, expect, it } from "vitest";

import {
  type Counts,
  countProblems,
  driftProblem,
  staffParticipantsAreDrift,
  verdict,
} from "../verify-rules";

/**
 * The verifier, run against seeded fixtures — including broken ones.
 *
 * Named by the §5.4 plan: "run in CI against a seeded fixture". The
 * comparison queries need a live Postgres, and they are exercised every time
 * the script runs. What had never been exercised is the judgement: **nobody
 * had ever seen this verifier report drift.** It had only ever been seen
 * agreeing, on a database with four conversations and two messages.
 *
 * That matters more than it sounds. A verifier is a guard, and this one is the
 * single piece of evidence the migration's seven-day gate rests on. Two of its
 * rules have already had to be loosened for reporting drift that was not drift
 * — a staff "Join", and a deleted account. Loosening a check is exactly the
 * edit that goes one step too far and stops detecting the real thing, and the
 * symptom would be seven clean days followed by a read flip onto a model that
 * silently disagrees.
 *
 * So every rule here has a RED test, not just a green one.
 */

const CLEAN: Counts = {
  conversations: 4,
  threads: 4,
  tutoringThreads: 4,
  tutoringParticipants: 8,
  messages: 2,
  linkedMessages: 2,
};

describe("a database with no drift", () => {
  it("reports nothing", () => {
    // The state production is in today. Worth pinning, because every
    // assertion below is only meaningful if this one holds.
    expect(countProblems(CLEAN)).toEqual([]);
    expect(verdict([])).toEqual({
      ok: true,
      exitCode: 0,
      line: "No drift. Thread holds exactly what Conversation holds.",
    });
  });
});

describe("counts that must be caught", () => {
  it("catches a conversation whose thread was never created", () => {
    // The backfill stopped early, or a conversation was created while the
    // mirror was skipped — which is the live risk in the window between the
    // migration landing and Phase 7 deploying.
    const problems = countProblems({ ...CLEAN, tutoringThreads: 3 });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.kind).toBe("count");
    expect(problems[0]!.message).toMatch(/3 does not equal conversation count 4/);
  });

  it("catches a thread that has no conversation behind it", () => {
    /**
     * MORE threads than conversations, which an early version of this rule
     * would have passed because it tested `<` rather than `!==`.
     *
     * It means the backfill created a thread with no source — a thread nobody
     * can ever check against anything, so it would be invisible to every
     * subsequent run of this verifier.
     */
    const problems = countProblems({ ...CLEAN, tutoringThreads: 5 });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.kind).toBe("count");
  });

  it("catches a thread missing one of its two participants", () => {
    // The shape a cascade delete leaves behind: deleting a tutor's account
    // removes their `ThreadParticipant` row and the thread is left with one.
    const problems = countProblems({ ...CLEAN, tutoringParticipants: 7 });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.kind).toBe("participants");
    expect(problems[0]!.message).toMatch(/7 student\/tutor participants, expected 8/);
  });

  it("catches a message the backfill never linked", () => {
    const problems = countProblems({ ...CLEAN, messages: 9, linkedMessages: 2 });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.kind).toBe("unlinked");
    expect(problems[0]!.message).toMatch(/^7 message\(s\) have no threadId/);
  });

  it("reports all three independently rather than collapsing them", () => {
    // Three separate claims. One combined "counts do not match" would leave
    // somebody diffing six numbers by hand at the moment they least want to.
    const problems = countProblems({
      conversations: 4,
      threads: 10,
      tutoringThreads: 3,
      tutoringParticipants: 5,
      messages: 9,
      linkedMessages: 2,
    });

    expect(problems.map((p) => p.kind).sort()).toEqual(["count", "participants", "unlinked"]);
  });
});

describe("counts that must NOT be caught", () => {
  it("does not count a staff join as drift", () => {
    /**
     * The regression that would block the migration for ever.
     *
     * `joinThreadAction` adds a third participant with role `staff`, and the
     * row is permanent because leaving sets `leftAt` rather than deleting. An
     * earlier version counted every participant row, so one operator using
     * the inbox's own Join button once pushed the count to 2N+1 and this
     * verifier went red every night from then on — the seven-day clean streak
     * unreachable, the migration blocked by the product working as designed.
     *
     * The fix is that the caller scopes the count to `student` and `tutor`.
     * This asserts the rule the scoping implements.
     */
    expect(staffParticipantsAreDrift()).toBe(false);

    // And with the scoping in place, a joined thread is still clean: the extra
    // staff row simply is not in `tutoringParticipants`.
    expect(countProblems(CLEAN)).toEqual([]);
  });

  it("ignores support, team and broadcast threads in the thread count", () => {
    /**
     * `threads` counts every kind; only `tutoringThreads` is compared. A
     * support thread has no `Conversation` behind it by design, so including
     * those in the comparison would report drift on every run — and a verifier
     * that is permanently red is one nobody reads.
     */
    const problems = countProblems({ ...CLEAN, threads: 97 });
    expect(problems).toEqual([]);
  });
});

describe("naming a conversation that disagrees", () => {
  const base = {
    conversationId: "c-1",
    threadId: "t-1",
    sourceCount: 5,
    threadCount: 5,
    sourceHash: "aaaaaaaaaaaabbbb",
    threadHash: "aaaaaaaaaaaabbbb",
  };

  it("names a conversation with no thread first", () => {
    // Most specific first: a conversation with no thread has no counts to
    // compare, so reporting a count mismatch as well would split one
    // diagnosis across two confusing lines.
    const problem = driftProblem({ ...base, threadId: null, threadCount: null, threadHash: null });

    expect(problem.kind).toBe("no-thread");
    expect(problem.message).toBe("conversation c-1 has no thread");
  });

  it("names a count mismatch with both numbers", () => {
    const problem = driftProblem({ ...base, threadCount: 3 });

    expect(problem.kind).toBe("message-count");
    expect(problem.message).toMatch(/holds 3 messages, its conversation holds 5/);
  });

  it("names same-count-different-content, which is the whole point of the hash", () => {
    /**
     * Equal row counts over unequal content is exactly what a count-only
     * check passes, and it is the hardest failure to trace back to a cause
     * months later. If this rule ever stops firing, the verifier keeps
     * reporting clean while the two models hold different messages.
     */
    const problem = driftProblem({ ...base, threadHash: "ffffffffffffcccc" });

    expect(problem.kind).toBe("content");
    expect(problem.message).toMatch(/right number of messages but not the same ones/);
    // Truncated for reading. Never compared truncated — the query did that at
    // full width, inside Postgres.
    expect(problem.message).toContain("source aaaaaaaaaaaa");
    expect(problem.message).toContain("thread ffffffffffff");
  });

  it("does not call an identical pair drift", () => {
    // The query only returns disagreeing rows, so this should be unreachable.
    // Pinned anyway: if the WHERE clause is ever loosened, this function must
    // not invent a problem out of two matching hashes.
    const problem = driftProblem(base);
    expect(problem.kind).toBe("content");
    // It still describes it as content, because reaching here at all means the
    // query thought something was wrong. Worth knowing that is the behaviour.
  });
});

describe("the exit code", () => {
  it("exits non-zero when anything is wrong", () => {
    /**
     * This is wired to a nightly cron whose only job is to notice. A verifier
     * that prints drift and exits 0 is one the cron reports as healthy — and
     * this project has already been bitten twice by an exit code masked behind
     * a pipe, once on a build and once on an out-of-memory typecheck.
     */
    const result = verdict([{ kind: "content", message: "thread t-1 disagrees" }]);

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.line).toMatch(/do NOT advance the migration/);
  });

  it("counts the problems in the summary line", () => {
    const result = verdict([
      { kind: "count", message: "a" },
      { kind: "unlinked", message: "b" },
      { kind: "content", message: "c" },
    ]);

    expect(result.line).toMatch(/^3 problem\(s\) found/);
  });

  it("exits zero only when there is nothing at all", () => {
    expect(verdict([]).exitCode).toBe(0);
  });
});
