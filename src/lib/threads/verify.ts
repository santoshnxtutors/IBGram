/**
 * The §5.4 verifier's queries: does `Thread` hold exactly what `Conversation`
 * holds?
 *
 * Here rather than in `scripts/threads/verify.ts` so the script and the
 * nightly sweep (`verify-sweep.ts`) run the same SQL. Read-only: it never
 * writes and never repairs, because a verifier that edits is a verifier whose
 * clean result means nothing. The judgement lives in `verify-rules.ts`, where
 * it is tested against deliberately broken fixtures.
 *
 * ## What is actually compared
 *
 * `Message` is ONE table carrying both `conversationId` and `threadId`, so
 * hashing "the source" and "the target" separately would compare a table with
 * itself and pass unconditionally. The comparison is between two GROUPINGS of
 * the same rows: every message grouped by `conversationId`, every message
 * grouped by `threadId`, joined through `Thread.conversationId`. A message left
 * unlinked, linked to the wrong thread, or present in one grouping and not the
 * other changes exactly one of the two hashes.
 *
 * The hash is computed inside Postgres: pulling every message into Node would
 * hold the whole message history in memory on the box serving the site.
 *
 * No `server-only` import: the script imports this.
 */
import { prisma } from "@/lib/db";

import { countProblems, driftProblem, verdict, type Counts, type DriftRow, type Problem } from "./verify-rules";

/**
 * The per-message fingerprint, as a SQL expression.
 *
 * `coalesce` on every nullable column, because `'a' || NULL` is NULL in
 * Postgres: one null attachment would otherwise collapse a whole group's hash
 * to NULL and the comparison would quietly succeed on both sides. `createdAt`
 * is forced to UTC and a fixed format so the hash is stable between runs.
 * Ordered by `id`, which is unique, not `createdAt`, which is not.
 */
const FINGERPRINT = `
  m.id || '|' || coalesce(m.body, '') || '|' ||
  to_char(m."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS') || '|' ||
  coalesce(m."attachmentUrl", '') || '|' || coalesce(m."replyToId", '')
`;

const HASH = (alias: string) => `
  encode(sha256(convert_to(string_agg(${FINGERPRINT}, E'\\n' ORDER BY m.id), 'UTF8')), 'hex') AS ${alias}
`;

/** Rows the content comparison returns at most. A clean database returns none. */
export const DRIFT_ROW_CAP = 200;

export type VerifyReport = {
  ok: boolean;
  /** One line, from the same decision as `ok`. */
  verdict: string;
  counts: Counts;
  /** Every participant row, any thread kind. Reported, not judged. */
  participants: number;
  /** Staff who joined or observe a tutoring thread. Reported, never drift. */
  staffParticipants: number;
  drift: Array<DriftRow & { problem: Problem }>;
  mislinked: Array<{ messageId: string; messageConversation: string; threadConversation: string | null }>;
  wrongParticipants: Array<{ threadId: string; conversationId: string; missing: string }>;
  orphanThreads: Array<{ id: string }>;
  /** Every problem, in the order found. Empty means no drift. */
  problems: string[];
  elapsedSeconds: number;
};

export async function runThreadVerify(): Promise<VerifyReport> {
  const started = Date.now();
  const problems: string[] = [];

  /* ---- 1. the headline counts ------------------------------------------ */
  const [conversations, threads, tutoringThreads, participants, messages, linkedMessages, tutoringParticipants, staffParticipants] =
    await Promise.all([
      prisma.conversation.count(),
      prisma.thread.count(),
      prisma.thread.count({ where: { kind: "tutoring" } }),
      prisma.threadParticipant.count(),
      prisma.message.count(),
      prisma.message.count({ where: { threadId: { not: null } } }),
      /**
       * Role-scoped: `student` and `tutor` only. Staff and observer rows are
       * added by the console's Join and Observe buttons AFTER the mirror, are
       * permanent (leaving sets `leftAt`), and are not what the backfill owns.
       * Counting every row made this verifier permanently red the first time
       * anybody used Join.
       */
      prisma.threadParticipant.count({
        where: { thread: { kind: "tutoring" }, role: { in: ["student", "tutor"] } },
      }),
      prisma.threadParticipant.count({
        where: { thread: { kind: "tutoring" }, role: { in: ["staff", "observer"] } },
      }),
    ]);

  const counts: Counts = { conversations, threads, tutoringThreads, tutoringParticipants, messages, linkedMessages };
  for (const problem of countProblems(counts)) problems.push(problem.message);

  /* ---- 2. per-conversation content comparison -------------------------- */
  // Both groupings in one query, returning ONLY the rows that disagree.
  const driftRows = await prisma.$queryRawUnsafe<DriftRow[]>(`
    WITH by_conversation AS (
      SELECT m."conversationId" AS conv,
             count(*)::int AS n,
             ${HASH("h")}
        FROM "Message" m
       -- Messages with no conversation are thread-native (support, team,
       -- broadcast): they have no Conversation row to compare against.
       WHERE m."conversationId" IS NOT NULL
       GROUP BY m."conversationId"
    ),
    by_thread AS (
      SELECT m."threadId" AS thread,
             count(*)::int AS n,
             ${HASH("h")}
        FROM "Message" m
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
     LIMIT ${DRIFT_ROW_CAP}
  `);
  const drift = driftRows.map((row) => ({ ...row, problem: driftProblem(row) }));
  for (const row of drift) problems.push(row.problem.message);

  /* ---- 3. mislinked messages ------------------------------------------- */
  // The hash catches this as a content mismatch but cannot say which message.
  const mislinked = await prisma.$queryRawUnsafe<VerifyReport["mislinked"]>(`
    SELECT m.id                 AS "messageId",
           m."conversationId"   AS "messageConversation",
           t."conversationId"   AS "threadConversation"
      FROM "Message" m
      JOIN "Thread" t ON t.id = m."threadId"
     WHERE t."conversationId" IS DISTINCT FROM m."conversationId"
     LIMIT 50
  `);
  for (const row of mislinked) {
    problems.push(`message ${row.messageId} is linked to a thread from another conversation`);
  }

  /* ---- 4. participants are the right two people ------------------------ */
  // A privacy failure, not a display bug: the wrong userId on a participant
  // row is somebody reading a conversation that is not theirs.
  const wrongParticipants = await prisma.$queryRawUnsafe<VerifyReport["wrongParticipants"]>(`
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
  for (const row of wrongParticipants) problems.push(`thread ${row.threadId} is missing its ${row.missing}`);

  /* ---- 5. tutoring threads claiming no conversation -------------------- */
  const orphanThreads = await prisma.$queryRawUnsafe<VerifyReport["orphanThreads"]>(`
    SELECT t.id
      FROM "Thread" t
     WHERE t.kind = 'tutoring' AND t."conversationId" IS NULL
     LIMIT 50
  `);
  for (const row of orphanThreads) {
    problems.push(`thread ${row.id} is a tutoring thread with no conversation behind it`);
  }

  // One decision for the line, the JSON and the exit code.
  const result = verdict(problems.map((message) => ({ kind: "content" as const, message })));

  return {
    ok: result.ok,
    verdict: result.line,
    counts,
    participants,
    staffParticipants,
    drift,
    mislinked,
    wrongParticipants,
    orphanThreads,
    problems,
    elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  };
}
