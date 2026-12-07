/**
 * Phase 7, migration step 2 of 6: one `Thread` per `Conversation`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/backfill.ts            # rehearse
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/backfill.ts --write
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/backfill.ts --write --batch 50
 *
 * Reads `Conversation` and writes `Thread`, `ThreadParticipant` and
 * `Message.threadId`. It does not modify a single existing column on
 * `Conversation` or on `Message` other than the new nullable `threadId`, so
 * the rollback is three statements and no data is at risk:
 *
 *   TRUNCATE "ThreadParticipant"; TRUNCATE "Thread" CASCADE;
 *   UPDATE "Message" SET "threadId" = NULL;
 *
 * ## Safe to run twice
 *
 * Every write is an upsert keyed on something unique — `Thread.conversationId`
 * and `(threadId, userId)` — so a second run corrects rows instead of
 * duplicating them. That matters more than it sounds: a backfill over live
 * data will be interrupted, by a connection drop or by somebody closing the
 * laptop, and a script that cannot simply be re-run leaves a half-migrated
 * table that has to be repaired by hand.
 *
 * It also SELF-HEALS a mislink. The message update matches rows whose
 * `threadId` is null *or wrong*, so if an earlier run attached messages to the
 * wrong thread, re-running fixes them rather than leaving the verifier red
 * forever.
 *
 * ## Why batched
 *
 * Conversations are processed in batches and each batch is its own
 * transaction. One transaction over the whole table would hold locks on
 * `Message` for as long as it ran, on a live database, during which nobody
 * could send a message. Batching also keeps this script's memory flat — it
 * never holds more than one batch of rows — which is the difference between a
 * script that runs beside a dev server and one that takes the machine down.
 */
import { config } from "dotenv";

config();

const WRITE = process.argv.includes("--write");

function flag(name: string, fallback: number): number {
  const i = process.argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i === -1) return fallback;
  const raw = process.argv[i].includes("=")
    ? process.argv[i].split("=")[1]
    : (process.argv[i + 1] ?? "");
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const BATCH = Math.min(500, flag("batch", 100));

async function main() {
  const { prisma } = await import("@/lib/db");

  console.log(
    WRITE
      ? "\n=== THREAD BACKFILL - WRITING ===\n"
      : "\n=== THREAD BACKFILL - REHEARSAL (no --write) ===\n",
  );

  const total = await prisma.conversation.count();
  const alreadyDone = await prisma.thread.count({ where: { conversationId: { not: null } } });

  console.log(`  conversations         ${total}`);
  console.log(`  threads already made  ${alreadyDone}`);
  console.log(`  batch size            ${BATCH}`);
  console.log("");

  let threadsCreated = 0;
  let threadsUpdated = 0;
  let participantsWritten = 0;
  let messagesLinked = 0;
  let messagesRelinked = 0;
  let seen = 0;

  // Paginated by `id`, not by `skip`. An OFFSET walk over a table that is
  // being written to can skip or repeat rows as the ordering shifts under it;
  // a cursor on a unique column cannot.
  let cursor: string | undefined;

  for (;;) {
    const batch = await prisma.conversation.findMany({
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: "asc" },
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
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;
    seen += batch.length;

    if (!WRITE) {
      // A rehearsal reports what it WOULD do by counting what is missing,
      // without writing anything at all — including no "harmless" upsert of a
      // row that already matches. A dry run that writes is not a dry run.
      const existing = await prisma.thread.findMany({
        where: { conversationId: { in: batch.map((c) => c.id) } },
        select: { conversationId: true },
      });
      const have = new Set(existing.map((t) => t.conversationId));
      threadsCreated += batch.filter((c) => !have.has(c.id)).length;
      threadsUpdated += batch.filter((c) => have.has(c.id)).length;

      const unlinked = await prisma.message.count({
        where: { conversationId: { in: batch.map((c) => c.id) }, threadId: null },
      });
      messagesLinked += unlinked;
    } else {
      for (const conversation of batch) {
        /**
         * One transaction per conversation.
         *
         * Per-conversation rather than per-batch so that a failure leaves the
         * conversations before it fully migrated and the ones after it
         * untouched — never a thread with no participants, or participants
         * with no messages. The verifier can then name exactly where the run
         * stopped, and re-running picks up from there.
         */
        const result = await prisma.$transaction(async (tx) => {
          const thread = await tx.thread.upsert({
            where: { conversationId: conversation.id },
            create: {
              kind: "tutoring",
              status: conversation.status,
              permanent: conversation.permanent,
              lastMessageAt: conversation.lastMessageAt,
              conversationId: conversation.id,
              // The thread is as old as the conversation it mirrors. Defaulting
              // to now() would make every migrated thread look new and would
              // break any "oldest first" ordering on the day of the migration.
              createdAt: conversation.createdAt,
            },
            update: {
              // Re-running re-syncs the carried fields. They are the only
              // columns the old model owns, so this is what "still a mirror"
              // means in practice.
              status: conversation.status,
              permanent: conversation.permanent,
              lastMessageAt: conversation.lastMessageAt,
            },
            select: { id: true, createdAt: true },
          });
          const created = thread.createdAt.getTime() === conversation.createdAt.getTime();

          // Two participants, upserted on (threadId, userId).
          //
          // `createMany ... skipDuplicates` would be one query instead of two,
          // but it would also silently leave a participant whose `role` is
          // wrong from an earlier run, and the role is what the UI uses to
          // decide who may close a thread.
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

          /**
           * Link the messages — including any that an earlier run attached to
           * the WRONG thread.
           *
           * `threadId: null` alone would leave a mislink in place forever: the
           * row is not null, so it would never be matched again, and the
           * verifier would stay red with no way to clear it short of a manual
           * UPDATE. Matching "null or not this thread" makes the repair a
           * re-run.
           */
          const linked = await tx.message.updateMany({
            where: { conversationId: conversation.id, threadId: null },
            data: { threadId: thread.id },
          });
          const relinked = await tx.message.updateMany({
            where: {
              conversationId: conversation.id,
              threadId: { not: null },
              NOT: { threadId: thread.id },
            },
            data: { threadId: thread.id },
          });

          return { created, participants: 2, linked: linked.count, relinked: relinked.count };
        });

        if (result.created) threadsCreated += 1;
        else threadsUpdated += 1;
        participantsWritten += result.participants;
        messagesLinked += result.linked;
        messagesRelinked += result.relinked;
      }
    }

    console.log(
      `  ${String(seen).padStart(6)} / ${total} conversations` +
        (WRITE ? `   ${messagesLinked} messages linked` : ""),
    );
  }

  console.log("");
  console.log(WRITE ? "=== WROTE ===" : "=== WOULD WRITE ===");
  console.log(`  threads created       ${threadsCreated}`);
  console.log(`  threads re-synced     ${threadsUpdated}`);
  if (WRITE) console.log(`  participants upserted ${participantsWritten}`);
  console.log(`  messages linked       ${messagesLinked}`);
  if (WRITE && messagesRelinked > 0) {
    console.log(`  messages RE-linked    ${messagesRelinked}  (were on the wrong thread)`);
  }
  console.log("");

  if (WRITE) {
    console.log("  Now prove it:");
    console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts\n");
  } else {
    console.log("  Rehearsal only. Re-run with --write to apply.\n");
  }

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
