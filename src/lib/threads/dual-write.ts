import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

/**
 * Step 3 of the §5.4 migration: every conversation write also writes a thread.
 *
 * The old model stays authoritative. These functions are a mirror, and the
 * rollback for the whole step is to stop calling them — which is why they live
 * in one file and are called from exactly five places in
 * `src/lib/chat/service.ts` rather than being spread through it.
 *
 * ## Why the mirror runs inside the caller's transaction
 *
 * The obvious implementation is best-effort: mirror after the real write, and
 * swallow any failure so a broken mirror can never stop a student sending a
 * message. That is the wrong trade, and it took one attempt to see why — a
 * swallowed failure produces drift that nobody observes until the nightly
 * verifier runs, and the plan's gate is "zero drift for seven consecutive
 * days". Best-effort mirroring makes that gate unreachable: every transient
 * error restarts the seven days.
 *
 * So the mirror is atomic with the write it mirrors. Either both land or
 * neither does, and there is no such thing as a thread that disagrees with its
 * conversation.
 *
 * ## Then what happens before the migration is applied?
 *
 * That is the case atomicity would get wrong, and the reason for
 * `threadsTableReady()`. If `Thread` does not exist, an in-transaction mirror
 * would abort the message write and messaging would be down for everybody —
 * caused by a feature nothing is reading yet. So the table's existence is
 * checked once, cached, and the mirror is skipped entirely until it is there.
 *
 * The two states are therefore:
 *
 *   - table absent  -> no mirror at all, messaging unaffected, nothing to drift
 *   - table present -> mirror in the same transaction, drift impossible
 *
 * There is no third state where messages are written and mirrored unreliably.
 */

/**
 * Has the Phase 7 migration been applied?
 *
 * Cached for the life of the process. A per-request existence check would add
 * a round trip to every message send to answer a question whose answer changes
 * once, ever.
 */
let tableReady: boolean | null = null;

export async function threadsTableReady(): Promise<boolean> {
  if (tableReady === true) return true;

  try {
    // `current_schema()`, not 'public'. This database's search_path is
    // `ibgram_app`, and a check hardcoding 'public' finds nothing and reports
    // the table missing when it is in fact there — which would silently
    // disable the mirror on the live site.
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = 'Thread'
      ) AS ok
    `;
    // Only a POSITIVE answer is cached. See below.
    if (rows[0]?.ok === true) {
      tableReady = true;
      return true;
    }
    return false;
  } catch {
    /**
     * A failed check skips the mirror for THIS call, and is not remembered.
     *
     * Caching the failure was a real defect, and a quiet one. The query reads
     * `information_schema.tables`, a view that always exists — so a genuinely
     * missing `Thread` returns `ok: false` and never throws. The only way into
     * this catch is a transient failure: a pool timeout, a connection reset
     * during a deploy, a restarting Postgres. This project runs with
     * `connection_limit=1` and a 5-second `pool_timeout`, and has exhausted
     * Postgres' 100 connection slots before, so that is not a remote
     * possibility.
     *
     * With the old code, one such blip on the FIRST call in a worker wrote
     * `false` into a module-level cache that nothing ever cleared —
     * `resetThreadsTableCache` has no caller outside tests. From that moment
     * the worker stopped mirroring entirely: messages committed with
     * `threadId: null`, new conversations got no thread, closes were not
     * mirrored. Nothing logged it and nothing alarmed. The drift surfaced only
     * at the next nightly `verify.ts`, by which point the seven-day clean
     * streak the migration gate depends on had reset to zero.
     *
     * Not caching it costs one extra query per call until the first success,
     * and removes the permanent state entirely. Availability is unchanged: a
     * failed check still skips the mirror for that call, so messaging stays up
     * either way. That was the only thing the old comment got right.
     */
    return false;
  }
}

/** For tests, and for a script that applies the migration mid-process. */
export function resetThreadsTableCache(): void {
  tableReady = null;
}

type Tx = Prisma.TransactionClient;

type ConversationShape = {
  id: string;
  studentId: string;
  tutorId: string;
  status: string;
  permanent: boolean;
  lastMessageAt: Date | null;
  createdAt: Date;
};

/**
 * Mirror a conversation: one thread, two participants.
 *
 * Upserted on `conversationId`, so calling it for a conversation that already
 * has a thread re-syncs the carried fields instead of failing. `openConversation`
 * is itself an upsert called on every demo confirmation, so this has to be
 * idempotent for the same reason that one is.
 *
 * Returns the thread id, because the caller usually needs it to link a message.
 */
export async function mirrorConversation(tx: Tx, conversation: ConversationShape): Promise<string> {
  const thread = await tx.thread.upsert({
    where: { conversationId: conversation.id },
    create: {
      kind: "tutoring",
      status: conversation.status,
      permanent: conversation.permanent,
      lastMessageAt: conversation.lastMessageAt,
      conversationId: conversation.id,
      // As old as the conversation it mirrors. Defaulting to now() would make
      // every migrated thread look new and break "oldest first" on the day of
      // the migration.
      createdAt: conversation.createdAt,
    },
    update: {
      status: conversation.status,
      permanent: conversation.permanent,
    },
    select: { id: true },
  });

  // Upsert each participant rather than `createMany ... skipDuplicates`: the
  // latter is one query but would leave a stale `role` from an earlier run in
  // place, and the role is what decides who may close a thread.
  for (const [userId, role] of [
    [conversation.studentId, "student"],
    [conversation.tutorId, "tutor"],
  ] as const) {
    await tx.threadParticipant.upsert({
      where: { threadId_userId: { threadId: thread.id, userId } },
      create: { threadId: thread.id, userId, role, joinedAt: conversation.createdAt },
      update: { role },
    });
  }

  return thread.id;
}

/**
 * Link a newly created message to its thread, and move the thread's clock.
 *
 * The thread is found through `conversationId` rather than passed in, so a
 * caller cannot accidentally hand over the wrong id — the one failure the
 * verifier reports as "same count, different hash", which is the hardest kind
 * to trace back to its cause.
 *
 * A conversation with no thread yet is mirrored first. That happens for a
 * conversation created before the migration whose first message arrives after
 * it, and the alternative — skipping the link — is a message the backfill has
 * already passed over and will never revisit.
 */
export async function mirrorMessage(
  tx: Tx,
  args: { conversationId: string; messageId: string; createdAt: Date },
): Promise<void> {
  const existing = await tx.thread.findUnique({
    where: { conversationId: args.conversationId },
    select: { id: true },
  });

  let threadId = existing?.id;

  if (!threadId) {
    const conversation = await tx.conversation.findUnique({
      where: { id: args.conversationId },
      select: {
        id: true,
        studentId: true,
        tutorId: true,
        status: true,
        permanent: true,
        lastMessageAt: true,
        createdAt: true,
      },
    });
    // The conversation was deleted between the message write and this call.
    // Nothing sensible to mirror into; the verifier will not flag it, because
    // it iterates conversations and this one is gone.
    if (!conversation) return;
    threadId = await mirrorConversation(tx, conversation);
  }

  await tx.message.update({ where: { id: args.messageId }, data: { threadId } });
  await tx.thread.update({ where: { id: threadId }, data: { lastMessageAt: args.createdAt } });
}

/**
 * Mirror a status change.
 *
 * `updateMany`, not `update`: a thread that does not exist yet is not an error
 * here. `update` would throw P2025 and roll back the status change on the
 * conversation — breaking "close this thread" for a conversation the backfill
 * has not reached, which during step 2 is most of them.
 */
export async function mirrorStatus(tx: Tx, conversationId: string, status: string): Promise<void> {
  await tx.thread.updateMany({ where: { conversationId }, data: { status } });
}

/** Mirror `permanent` flipping on. Same reasoning as `mirrorStatus`. */
export async function mirrorPermanent(tx: Tx, conversationId: string): Promise<void> {
  await tx.thread.updateMany({
    where: { conversationId },
    data: { permanent: true, status: "active" },
  });
}

/**
 * Which model do reads come from?
 *
 * Step 4 of the migration flips this, and the plan's rollback for step 4 is
 * "flip reads back — one config value". This is that value.
 *
 * An environment variable rather than a `SiteSetting` row, deliberately: the
 * rollback has to work when the database is the thing misbehaving, and a
 * config value you can only change by querying the database you are trying to
 * read around is not a rollback.
 *
 * Default is `conversation`. An unset or misspelled value reads from the old
 * model, which is the safe direction — the old model is the one with every
 * historical message in it.
 */
export function threadsReadFlagSet(): boolean {
  return (process.env.THREADS_READ_SOURCE ?? "").trim().toLowerCase() === "thread";
}

/**
 * Are reads actually served from `Thread`?
 *
 * The flag alone is not enough, and this is the one combination of states that
 * loses data in front of the user.
 *
 * Mirroring is skipped entirely when `Thread` does not exist — that is
 * deliberate and it is what keeps messaging up on an environment where the
 * Phase 7 migration has not been applied. But it means the flag and the table
 * are two independent facts, and setting the flag on such an environment
 * produces this:
 *
 *   - a message is written to `Conversation`              (succeeds)
 *   - the mirror is skipped, because `Thread` is absent   (by design)
 *   - the list reads from `Thread`                        (finds nothing)
 *
 * Every message sends successfully and then disappears. No error anywhere: the
 * write committed, the read ran, the thread list is simply empty. A student
 * would report "my messages are gone" and every log would look healthy.
 *
 * `.env` is copied between environments and a flag set during a staging
 * rehearsal travels, so this is not a hypothetical. The table check answers
 * the question the flag cannot, and a `false` here means reads fall back to
 * `Conversation` — which still has every message, because dual-write never
 * stopped.
 *
 * Cost is one cached existence check, already paid by the write path.
 */
export async function threadsAreAuthoritative(): Promise<boolean> {
  if (!threadsReadFlagSet()) return false;
  return threadsTableReady();
}
