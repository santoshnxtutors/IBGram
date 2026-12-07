/**
 * The verifier's judgement, separated from its queries.
 *
 * `scripts/threads/verify.ts` asks Postgres six counts and runs three
 * comparison queries. Turning those answers into "this is drift" or "this is
 * fine" is pure arithmetic, and it lives here so it can be tested against
 * fixtures that are deliberately broken.
 *
 * ## Why this file exists
 *
 * The §5.4 plan asks for the verifier to be "run in CI against a seeded
 * fixture". The comparison queries themselves need a live Postgres — the
 * SHA-256 is computed inside the database on purpose, because pulling every
 * message into Node to hash it would hold the whole message history in memory
 * on a 2 GB box. But the queries are exercised every time the script runs, and
 * they either return rows or they do not.
 *
 * The part that can rot silently is this one. A verifier is a guard, and a
 * guard nobody has watched fail is indistinguishable from a guard that always
 * says yes. Two of its rules have already had to be corrected for reporting
 * drift that was not drift — a staff "Join" and a deleted account — and each
 * correction loosened a check. Loosening a check is exactly the kind of edit
 * that goes one step too far and silently stops detecting the real thing.
 *
 * So every rule below has a test that makes it go **red**, not just green.
 * Nobody had ever seen this verifier report drift before those tests existed;
 * it had only ever been seen agreeing.
 */

/** The six headline counts the script reads. */
export type Counts = {
  conversations: number;
  /** Every thread, including support, team and broadcast. */
  threads: number;
  /** Only `kind: "tutoring"` — the population the backfill owns. */
  tutoringThreads: number;
  /** `student` and `tutor` rows on tutoring threads. NOT staff or observers. */
  tutoringParticipants: number;
  messages: number;
  /** Messages with a non-null `threadId`. */
  linkedMessages: number;
};

/** One row from the content-comparison query: a conversation that disagrees. */
export type DriftRow = {
  conversationId: string;
  threadId: string | null;
  sourceCount: number | null;
  threadCount: number | null;
  sourceHash: string | null;
  threadHash: string | null;
};

export type Problem = {
  /**
   * What kind of disagreement this is. Separate from the message so a caller
   * can group or count by kind without parsing prose.
   */
  kind: "count" | "participants" | "unlinked" | "no-thread" | "message-count" | "content";
  message: string;
};

/**
 * Do the headline counts agree?
 *
 * Three independent claims, each reported separately — a single "counts do not
 * match" would leave somebody diffing six numbers by hand at the point they
 * most need the answer.
 */
export function countProblems(counts: Counts): Problem[] {
  const problems: Problem[] = [];

  /**
   * Equality, not `>=`.
   *
   * More tutoring threads than conversations is as much a failure as fewer: it
   * means the backfill created a thread with no source, and a thread with no
   * source is a thread nobody can ever check. An early version of this used
   * `<` and would have passed a double-run backfill silently.
   */
  if (counts.tutoringThreads !== counts.conversations) {
    problems.push({
      kind: "count",
      message: `tutoring thread count ${counts.tutoringThreads} does not equal conversation count ${counts.conversations}`,
    });
  }

  /**
   * Two participants per tutoring thread — the student and the tutor.
   *
   * `tutoringParticipants` must already be scoped to those two roles by the
   * caller. Counting every participant row made this verifier permanently red
   * the first time anybody used the console's own Join or Observe button,
   * which is the headline feature of §5.4: those add a third row, the row is
   * permanent because leaving sets `leftAt` rather than deleting, and so one
   * operator joining one conversation would have blocked the migration's
   * seven-day clean streak for ever.
   */
  const expected = counts.conversations * 2;
  if (counts.tutoringParticipants !== expected) {
    problems.push({
      kind: "participants",
      message: `tutoring threads have ${counts.tutoringParticipants} student/tutor participants, expected ${expected} (2 per thread)`,
    });
  }

  if (counts.messages !== counts.linkedMessages) {
    problems.push({
      kind: "unlinked",
      message: `${counts.messages - counts.linkedMessages} message(s) have no threadId — the backfill did not reach them`,
    });
  }

  return problems;
}

/**
 * Describe one disagreeing conversation.
 *
 * Ordered most-specific first. A conversation with no thread at all has no
 * counts to compare, so testing that last would divide the diagnosis across
 * two confusing lines instead of giving one clear one.
 */
export function driftProblem(row: DriftRow): Problem {
  if (!row.threadId) {
    return {
      kind: "no-thread",
      message: `conversation ${row.conversationId} has no thread`,
    };
  }

  if (row.sourceCount !== row.threadCount) {
    return {
      kind: "message-count",
      message: `thread ${row.threadId} holds ${row.threadCount ?? 0} messages, its conversation holds ${row.sourceCount ?? 0}`,
    };
  }

  /**
   * Same count, different hash. The hardest failure to trace and the reason
   * the hash exists at all: equal row counts over unequal content is precisely
   * what a count-only check passes.
   *
   * The hashes are truncated for reading. They are never compared truncated —
   * the query did that at full width, in Postgres.
   */
  return {
    kind: "content",
    message:
      `thread ${row.threadId} has the right number of messages but not the same ones — ` +
      `source ${(row.sourceHash ?? "").slice(0, 12)}, thread ${(row.threadHash ?? "").slice(0, 12)}`,
  };
}

/**
 * Is a count of staff participants drift?
 *
 * No, and this function exists so that answer is written down once and tested.
 * Staff and observer rows are added by `joinThreadAction` and
 * `observeThreadAction` **after** the mirror, and they are not what the
 * backfill owns. They are worth reporting — it is useful to see how far into
 * the inbox operations has stepped — but a report is not a problem.
 */
export function staffParticipantsAreDrift(): boolean {
  return false;
}

/**
 * The exit verdict.
 *
 * Any problem at all means a non-zero exit, because this is wired to a nightly
 * cron whose only job is to notice. A verifier that reports drift in its output
 * and exits 0 is one a cron reports as healthy — this project has already been
 * bitten twice by an exit code masked behind a pipe.
 */
export function verdict(problems: readonly Problem[]): { ok: boolean; exitCode: number; line: string } {
  if (problems.length === 0) {
    return {
      ok: true,
      exitCode: 0,
      line: "No drift. Thread holds exactly what Conversation holds.",
    };
  }
  return {
    ok: false,
    exitCode: 1,
    line: `${problems.length} problem(s) found. Thread and Conversation disagree — do NOT advance the migration.`,
  };
}
