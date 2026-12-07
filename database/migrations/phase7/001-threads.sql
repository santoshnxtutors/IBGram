-- Phase 7, migration step 1 of 6: add the Thread model alongside Conversation.
--
-- ADDITIVE ONLY. Two new tables and one new NULLABLE column on `Message`.
-- Nothing existing is dropped, renamed, retyped or backfilled here, so this
-- file cannot lose a message even if every assumption behind it is wrong.
--
-- Why six steps instead of one. `Conversation` holds every message a student
-- and tutor have ever exchanged. A one-shot rename would make the new table
-- authoritative at the moment it is created, which means any flaw in the
-- backfill is discovered after the old data has stopped being written to --
-- and a lost message cannot be reconstructed from anywhere. So:
--
--   1. this file          add the tables, nullable link column        <- additive
--   2. 002-backfill        one Thread per Conversation, hashes match   <- reversible
--   3. dual-write          both models written, verifier nightly       <- reversible
--   4. flip reads          Thread is read, both still written          <- one config value
--   5. stop dual-write     Conversation becomes read-only              <- resumable
--   6. after 90 days       drop Conversation                           <- irreversible
--
-- Revision 1 of the plan dropped the old table at step 5. That was wrong.
-- Ninety days of a read-only table costs a few megabytes; losing a parent's
-- message history costs their trust, and there is no restore for it.
--
-- Rollback for THIS step: drop the two tables and the column. Because nothing
-- reads them yet, that rollback is a no-op for the running application.
--
--   DROP TABLE "ThreadParticipant"; DROP TABLE "Thread";
--   ALTER TABLE "Message" DROP COLUMN "threadId";
--
-- Apply with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/phase7/001-threads.sql
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.

-- CreateTable
CREATE TABLE "Thread" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "permanent" BOOLEAN NOT NULL DEFAULT false,
    "contextType" TEXT,
    "contextId" TEXT,
    "lastMessageAt" TIMESTAMP(3),
    "firstStaffReplyAt" TIMESTAMP(3),
    "conversationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Thread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ThreadParticipant" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "invisible" BOOLEAN NOT NULL DEFAULT false,
    "mutedAt" TIMESTAMP(3),
    "lastReadAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "ThreadParticipant_pkey" PRIMARY KEY ("id")
);

-- AlterTable: the link from a message to its thread.
--
-- Nullable, and it stays nullable after step 6. Once `Conversation` is gone, a
-- message with a null here is a message the backfill missed -- which is a row
-- worth being able to find with a query, rather than one the database refuses
-- to let you write while you are trying to repair it.
ALTER TABLE "Message" ADD COLUMN "threadId" TEXT;

-- AlterTable: `Message.conversationId` loses its NOT NULL.
--
-- Not cosmetic, and not optional. `Thread` carries four kinds and only
-- `tutoring` was ever mirrored from a `Conversation` — a support, team or
-- broadcast thread has `Thread.conversationId = null` by design. With this
-- column required, a message in one of those threads has no conversation to
-- point at, so THREE OF THE FOUR THREAD KINDS could not hold a single message.
-- The support inbox, team chat and broadcasts would each have failed on their
-- first send, at runtime, against the real database, with a not-null violation.
--
-- It is a relaxation, so it is additive in the only sense that matters here:
-- every existing row keeps the value it has, nothing is rewritten, and
-- `Conversation` stays authoritative until step 4. The rollback is to put the
-- NOT NULL back, which succeeds as long as no thread-native message has been
-- written yet.
ALTER TABLE "Message" ALTER COLUMN "conversationId" DROP NOT NULL;

-- CreateIndex
-- One thread per conversation, enforced by the database rather than by the
-- backfill being careful. This is what makes the backfill safe to re-run: it
-- upserts on this key, so a second run corrects rows instead of duplicating
-- them.
CREATE UNIQUE INDEX "Thread_conversationId_key" ON "Thread"("conversationId");
CREATE INDEX "Thread_kind_lastMessageAt_idx" ON "Thread"("kind", "lastMessageAt");
CREATE INDEX "Thread_contextType_contextId_idx" ON "Thread"("contextType", "contextId");
CREATE INDEX "Thread_status_lastMessageAt_idx" ON "Thread"("status", "lastMessageAt");
-- "Support threads nobody has answered, oldest first" -- the one query the
-- admin inbox exists to answer.
CREATE INDEX "Thread_kind_status_firstStaffReplyAt_idx" ON "Thread"("kind", "status", "firstStaffReplyAt");

CREATE UNIQUE INDEX "ThreadParticipant_threadId_userId_key" ON "ThreadParticipant"("threadId", "userId");
CREATE INDEX "ThreadParticipant_userId_lastReadAt_idx" ON "ThreadParticipant"("userId", "lastReadAt");
CREATE INDEX "ThreadParticipant_threadId_invisible_idx" ON "ThreadParticipant"("threadId", "invisible");

CREATE INDEX "Message_threadId_createdAt_idx" ON "Message"("threadId", "createdAt");

-- AddForeignKey
--
-- `Thread.conversationId` is ON DELETE SET NULL, not CASCADE: if a
-- conversation is ever deleted, the thread and its messages must survive. The
-- whole point of the new model is that it stops depending on the old one.
ALTER TABLE "Thread" ADD CONSTRAINT "Thread_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ThreadParticipant" ADD CONSTRAINT "ThreadParticipant_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "Thread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ThreadParticipant" ADD CONSTRAINT "ThreadParticipant_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- `Message.threadId` is ON DELETE SET NULL for the same reason: deleting a
-- thread must never cascade into deleting messages.
ALTER TABLE "Message" ADD CONSTRAINT "Message_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "Thread"("id") ON DELETE SET NULL ON UPDATE CASCADE;
