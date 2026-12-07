/**
 * Does `Thread` hold exactly what `Conversation` holds?
 *
 * The gate on the §5.4 migration. Steps 3, 4 and 5 are each allowed to proceed
 * only after this has run clean for seven consecutive days, and the reason for
 * seven rather than one is that drift from dual-write does not appear on the
 * day you deploy it — it appears the first time a code path nobody tested
 * writes to one model and not the other. One clean run proves the backfill
 * worked. Seven prove the live traffic is not diverging.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts --json
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts --quiet
 *
 * Read-only. It never writes, never repairs and never "fixes" what it finds,
 * because a verifier that edits is a verifier whose clean result means nothing.
 * Exit code 0 means no drift; 1 means drift, and the output names every row.
 *
 * ## What is actually compared
 *
 * `Message` is ONE table carrying both `conversationId` and `threadId`, so
 * hashing "the source" and "the target" separately would compare a table with
 * itself and pass unconditionally. That mistake would produce a verifier that
 * is green the day the backfill silently links half the messages to the wrong
 * thread.
 *
 * So the comparison is between two GROUPINGS of the same rows:
 *
 *   - group every message by `conversationId`, hash each group;
 *   - group every message by `threadId`, hash each group;
 *   - join the two through `Thread.conversationId` and require equality.
 *
 * A message left unlinked, linked to the wrong thread, or present in one
 * grouping and not the other changes exactly one of the two hashes. That is a
 * real test, and it is the test the plan's table asks for: per-thread message
 * count and a SHA-256 over `(id, body, createdAt, attachmentUrl, replyToId)`.
 *
 * The hash is computed inside Postgres, not here. Pulling every message into
 * Node to hash it would mean holding the entire message history in memory on a
 * machine that is also running a dev server, and this script has to be safe to
 * run nightly on the live database.
 */
import { config } from "dotenv";

config();

import {
  type Counts,
  type DriftRow,
  countProblems,
  driftProblem,
  verdict as verdictFor,
} from "@/lib/threads/verify-rules";

const JSON_OUT = process.argv.includes("--json");
const QUIET = process.argv.includes("--quiet") || JSON_OUT;

function say(line: string) {
  if (!QUIET) console.log(line);
}

/**
 * The per-message fingerprint, as a SQL expression.
 *
 * `coalesce` on every nullable column, because `'a' || NULL` is NULL in
 * Postgres: one null attachment would otherwise collapse an entire group's
 * hash to NULL and the comparison would quietly succeed on both sides.
 *
 * `createdAt` is forced to UTC and to a fixed format. `to_char` on a
 * `timestamp` would otherwise render in the session's locale, and the two
 * groupings are computed in one query so that would cancel out — but a future
 * reader comparing this hash against one taken another day would be misled,
 * and the whole value of a content hash is that it is stable.
 *
 * Ordered by `id`, which is unique, rather than by `createdAt`, which is not:
 * two messages sent in the same millisecond would order arbitrarily and the
 * hash would flap between runs for no reason at all.
 */
const FINGERPRINT = `
  m.id || '|' || coalesce(m.body, '') || '|' ||
  to_char(m."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS') || '|' ||
  coalesce(m."attachmentUrl", '') || '|' || coalesce(m."replyToId", '')
`;

const HASH = (alias: string) => `
  encode(sha256(convert_to(string_agg(${FINGERPRINT}, E'\\n' ORDER BY m.id), 'UTF8')), 'hex') AS ${alias}
`;

/**
 * The shapes live in `src/lib/threads/verify-rules.ts` alongside the rules that
 * judge them, so the judgement can be tested against deliberately broken
 * fixtures. See `__tests__/verify-rules.test.ts` — the plan asks for this
 * verifier to be run in CI against a seeded fixture, and the part that can rot
 * silently is the judgement, not the SQL.
 */

async function main() {
  const { prisma } = await import("@/lib/db");
  const problems: string[] = [];
  const started = Date.now();

  say("\n=== THREAD MIGRATION VERIFIER ===\n");

  /* ---- 1. the headline counts ------------------------------------------ */
  const [conversations, threads, tutoringThreads, participants, messages, linkedMessages] =
    await Promise.all([
      prisma.conversation.count(),
      prisma.thread.count(),
      prisma.thread.count({ where: { kind: "tutoring" } }),
      prisma.threadParticipant.count(),
      prisma.message.count(),
      prisma.message.count({ where: { threadId: { not: null } } }),
    ]);

  // `counts` is built further down, once `tutoringParticipants` has been
  // queried: the rules need the ROLE-SCOPED count, not `participants`.
  // Counting every participant row is the bug that made this verifier
  // permanently red the first time anybody used the inbox's Join button.

  say("counts");
  say(`  conversations         ${conversations}`);
  say(`  threads (total)       ${threads}`);
  say(`  threads (tutoring)    ${tutoringThreads}`);
  say(`  participants          ${participants}`);
  say(`  messages              ${messages}`);
  say(`  messages linked       ${linkedMessages}`);

  /**
   * The role-scoped participant count the rules compare against.
   *
   * `student` and `tutor` only. Staff and observer rows are added by the
   * console's Join and Observe buttons AFTER the mirror, they are permanent
   * because leaving sets `leftAt` rather than deleting, and they are not what
   * the backfill owns.
   */
  const tutoringParticipants = await prisma.threadParticipant.count({
    where: { thread: { kind: "tutoring" }, role: { in: ["student", "tutor"] } },
  });
  say(`  participants (tutor.) ${tutoringParticipants}`);

  const counts: Counts = {
    conversations,
    threads,
    tutoringThreads,
    tutoringParticipants,
    messages,
    linkedMessages,
  };

  /**
   * Judged by `countProblems`, not inline.
   *
   * The rules live in `src/lib/threads/verify-rules.ts` and are tested against
   * fixtures that are deliberately wrong — because until those tests existed,
   * nobody had ever seen this verifier report drift. It had only ever been
   * seen agreeing, on a database with four conversations and two messages, and
   * a guard nobody has watched fail is indistinguishable from one that always
   * says yes.
   */
  for (const problem of countProblems(counts)) {
    problems.push(problem.message);
  }

  // Staff who joined or are observing. Reported, never counted as drift — it
  // is worth seeing how much of the inbox operations has stepped into.
  const staffParticipants = await prisma.threadParticipant.count({
    where: { thread: { kind: "tutoring" }, role: { in: ["staff", "observer"] } },
  });
  if (staffParticipants > 0) {
    say(`  staff joined/observing ${staffParticipants}  (not drift)`);
  }

  /* ---- 2. per-conversation content comparison -------------------------- */
  /**
   * The real check. Both groupings in one query, joined through
   * `Thread.conversationId`, returning ONLY the rows that disagree — so a
   * clean database transfers a handful of bytes and a broken one names every
   * affected thread.
   */
  const drift = await prisma.$queryRawUnsafe<DriftRow[]>(`
    WITH by_conversation AS (
      SELECT m."conversationId" AS conv,
             count(*)::int AS n,
             ${HASH("h")}
        FROM "Message" m
       -- Messages with no conversation are thread-native: a support, team or
       -- broadcast thread has no Conversation row behind it, so its messages
       -- cannot appear on this side of the comparison. Including them would
       -- form one NULL group matching no thread, reported as drift on every
       -- run -- and a verifier that is permanently red is one nobody reads.
       WHERE m."conversationId" IS NOT NULL
       GROUP BY m."conversationId"
    ),
    by_thread AS (
      SELECT m."threadId" AS thread,
             count(*)::int AS n,
             ${HASH("h")}
        FROM "Message" m
       -- Symmetrically: only messages that DO have a conversation belong in
       -- this comparison. A support thread's messages are real and correct and
       -- simply have no counterpart to check them against.
       WHERE m."threadId" IS NOT NULL AND m."conversationId" IS NOT NULL
       GROUP BY m."threadId"
    )
    SELECT c.id                       AS "conversationId",
           t.id                       AS "threadId",
           by_conversation.n          AS "sourceCount",
           by_thread.n                AS "threadCount",
           by_conversation.h          AS "sourceHash",
           by_thread.h                AS "threadHash"
      FROM "Conversation" c
      LEFT JOIN "Thread" t            ON t."conversationId" = c.id
      LEFT JOIN by_conversation       ON by_conversation.conv = c.id
      LEFT JOIN by_thread             ON by_thread.thread = t.id
     WHERE t.id IS NULL
        OR coalesce(by_conversation.n, 0) <> coalesce(by_thread.n, 0)
        OR coalesce(by_conversation.h, '') <> coalesce(by_thread.h, '')
     ORDER BY c."lastMessageAt" DESC NULLS LAST
     LIMIT 200
  `);

  say(`\ncontent comparison`);
  say(`  conversations with drift   ${drift.length}${drift.length === 200 ? " (capped at 200)" : ""}`);

  for (const row of drift) {
    const problem = driftProblem(row);

    // The screen line and the recorded problem come from one decision, so the
    // log and the exit verdict can never disagree about what was found.
    if (problem.kind === "no-thread") {
      say(`  NO THREAD    conversation ${row.conversationId} (${row.sourceCount ?? 0} messages)`);
    } else if (problem.kind === "message-count") {
      say(
        `  COUNT        ${row.conversationId} -> ${row.threadId}: ` +
          `${row.sourceCount ?? 0} messages by conversation, ${row.threadCount ?? 0} by thread`,
      );
    } else {
      say(`  CONTENT      ${row.conversationId} -> ${row.threadId}: same count, different hash`);
    }

    problems.push(problem.message);
  }

  /* ---- 3. mislinked messages ------------------------------------------- */
  /**
   * A message whose thread belongs to a DIFFERENT conversation.
   *
   * The hash comparison above catches this as a content mismatch, but it
   * cannot say which message, and "thread X disagrees" is not something anyone
   * can act on. This names the row.
   */
  const mislinked = await prisma.$queryRawUnsafe<
    Array<{ messageId: string; messageConversation: string; threadConversation: string | null }>
  >(`
    SELECT m.id                 AS "messageId",
           m."conversationId"   AS "messageConversation",
           t."conversationId"   AS "threadConversation"
      FROM "Message" m
      JOIN "Thread" t ON t.id = m."threadId"
     WHERE t."conversationId" IS DISTINCT FROM m."conversationId"
     LIMIT 50
  `);

  say(`\nmislinked messages           ${mislinked.length}`);
  for (const row of mislinked) {
    say(
      `  ${row.messageId} is in conversation ${row.messageConversation} ` +
        `but its thread belongs to ${row.threadConversation ?? "(none)"}`,
    );
    problems.push(`message ${row.messageId} is linked to a thread from another conversation`);
  }

  /* ---- 4. participants are the right two people ------------------------ */
  /**
   * A tutoring thread whose participants are not its conversation's student
   * and tutor.
   *
   * Worth its own query because the consequence is a privacy failure, not a
   * display bug: the wrong `userId` on a `ThreadParticipant` row is somebody
   * reading a conversation that is not theirs. Counting participants would not
   * catch it — the count would still be two.
   */
  const wrongParticipants = await prisma.$queryRawUnsafe<
    Array<{ threadId: string; conversationId: string; missing: string }>
  >(`
    SELECT t.id AS "threadId", c.id AS "conversationId",
           CASE
             WHEN s.id IS NULL AND tu.id IS NULL THEN 'both student and tutor'
             WHEN s.id IS NULL THEN 'student'
             ELSE 'tutor'
           END AS missing
      FROM "Thread" t
      JOIN "Conversation" c ON c.id = t."conversationId"
      LEFT JOIN "ThreadParticipant" s  ON s."threadId" = t.id AND s."userId" = c."studentId"
      LEFT JOIN "ThreadParticipant" tu ON tu."threadId" = t.id AND tu."userId" = c."tutorId"
     WHERE s.id IS NULL OR tu.id IS NULL
     LIMIT 50
  `);

  say(`\nthreads missing a participant ${wrongParticipants.length}`);
  for (const row of wrongParticipants) {
    say(`  thread ${row.threadId} is missing its ${row.missing}`);
    problems.push(`thread ${row.threadId} is missing its ${row.missing}`);
  }

  /* ---- 5. threads claiming a conversation that does not exist ---------- */
  const orphanThreads = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`
    SELECT t.id
      FROM "Thread" t
     WHERE t.kind = 'tutoring' AND t."conversationId" IS NULL
     LIMIT 50
  `);
  say(`\ntutoring threads with no source ${orphanThreads.length}`);
  for (const row of orphanThreads) {
    say(`  thread ${row.id} is kind 'tutoring' with no conversationId`);
    problems.push(`thread ${row.id} is a tutoring thread with no conversation behind it`);
  }

  /* ---- verdict --------------------------------------------------------- */
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  /**
   * One decision, used for the line, the JSON and the exit code.
   *
   * `verdictFor` is the tested rule — see `src/lib/threads/verify-rules.ts`
   * and its tests. Deriving the three separately is how a run comes to print
   * drift and still exit 0.
   */
  const result = verdictFor(problems.map((message) => ({ kind: "content" as const, message })));

  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        {
          ok: result.ok,
          verdict: result.line,
          checkedAt: new Date().toISOString(),
          elapsedSeconds: Number(elapsed),
          counts,
          problems,
        },
        null,
        2,
      ),
    );
  } else {
    say("\n=== VERDICT ===\n");
    if (result.ok) {
      say(`  ${result.line} (${elapsed}s)\n`);
    } else {
      say(`  ${result.line}  (${elapsed}s)`);
      for (const p of problems.slice(0, 40)) say(`    - ${p}`);
      if (problems.length > 40) say(`    ... and ${problems.length - 40} more`);
      say("");
    }
  }

  /**
   * The exit code comes from the same function that produced the verdict line,
   * so a run that reports drift cannot exit 0.
   *
   * This is wired to a nightly cron whose only job is to notice. This project
   * has been bitten by a masked exit code twice — a build behind a trailing
   * `echo`, and an out-of-memory typecheck behind a piped `head`.
   */
  process.exitCode = result.exitCode;
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
