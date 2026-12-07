-- Step 6 of the §5.4 thread migration: drop the old model.
--
-- ============================================================================
-- DO NOT RUN THIS UNTIL 90 DAYS AFTER STEP 5 COMPLETES.
-- ============================================================================
--
-- `scripts/apply-migration.mjs` will refuse this file. That is deliberate and
-- it is not a bug to work around: the script rejects DROP TABLE and DROP
-- COLUMN by design, and the guard was probed with six destructive statements
-- and held all six. Running this needs a human at `psql` with a verified
-- backup in hand, which is the correct amount of friction for an irreversible
-- operation on the table holding every message this business has sent.
--
-- "Verified backup" means one that has been restored somewhere and checked.
-- An untested backup is a hope, and this step's only rollback is that restore.
--
-- Revision 1 of the plan dropped `Conversation` at step 5. That was wrong:
-- losing a message is unrecoverable, and ninety days of a read-only table
-- costs nothing.
--
-- ----------------------------------------------------------------------------
-- Preconditions, all of which must be true before the first statement runs
-- ----------------------------------------------------------------------------
--
--   1. Step 5 completed at least 90 days ago.
--   2. `scripts/threads/verify.ts` ran clean on the final dual-write day.
--   3. Writes have been thread-native since step 5 — confirmed by no new
--      `Conversation` rows while messages were still being sent.
--   4. A full backup exists AND has been restored to a scratch database and
--      spot-checked for message bodies.
--   5. `THREADS_READ_SOURCE=thread` has been in place throughout, with no
--      rollback to the conversation path in that window.
--
-- Check 3 and 5 together, not separately: a rollback to the conversation read
-- path during the 90 days means some messages were read from, and possibly
-- written to, the old model after step 5. The clock restarts.

BEGIN;

-- The query that must return zero before anything is dropped. If it returns a
-- row, a message exists that was never linked to a thread, and dropping
-- `conversationId` orphans it permanently.
--
--   SELECT COUNT(*) FROM "Message" WHERE "threadId" IS NULL;
--
-- Enforced here rather than left as a note, so the transaction aborts instead
-- of relying on whoever is at the keyboard having read the comment.
DO $$
DECLARE
  orphans BIGINT;
BEGIN
  SELECT COUNT(*) INTO orphans FROM "Message" WHERE "threadId" IS NULL;
  IF orphans > 0 THEN
    RAISE EXCEPTION
      'Refusing to drop Conversation: % message(s) have no threadId. Re-run the backfill first.', orphans;
  END IF;
END $$;

-- Same check for the other direction: every conversation must have a thread.
-- A conversation without one is a thread the backfill never created, and its
-- participant roles exist nowhere else.
DO $$
DECLARE
  unmirrored BIGINT;
BEGIN
  SELECT COUNT(*) INTO unmirrored
    FROM "Conversation" c
   WHERE NOT EXISTS (SELECT 1 FROM "Thread" t WHERE t."conversationId" = c.id);
  IF unmirrored > 0 THEN
    RAISE EXCEPTION
      'Refusing to drop Conversation: % conversation(s) have no Thread. Re-run the backfill first.', unmirrored;
  END IF;
END $$;

-- `Thread.conversationId` goes first, so the FK does not block the table drop.
-- It is `ON DELETE SET NULL`, so this does not touch thread rows.
ALTER TABLE "Thread" DROP CONSTRAINT IF EXISTS "Thread_conversationId_fkey";
DROP INDEX IF EXISTS "Thread_conversationId_key";
ALTER TABLE "Thread" DROP COLUMN IF EXISTS "conversationId";

-- Then the message column, then the table.
ALTER TABLE "Message" DROP CONSTRAINT IF EXISTS "Message_conversationId_fkey";
ALTER TABLE "Message" DROP COLUMN IF EXISTS "conversationId";

-- `Message.threadId` has been nullable since step 1 because the backfill needed
-- it to be. With `Conversation` gone there is no legitimate null, and leaving
-- it nullable means a future bug can write an unreachable message rather than
-- failing loudly.
ALTER TABLE "Message" ALTER COLUMN "threadId" SET NOT NULL;

DROP TABLE IF EXISTS "Conversation";

COMMIT;

-- ----------------------------------------------------------------------------
-- Afterwards
-- ----------------------------------------------------------------------------
--
--   1. Remove the `Conversation` model and `Message.conversationId` from
--      database/prisma/schema.prisma, and `npx prisma generate`. Leaving them
--      in means the committed schema claims tables that no longer exist, which
--      is the drift that made `prisma migrate diff` unreadable on this project
--      before.
--   2. Delete `src/lib/threads/dual-write.ts` and the conversation read path in
--      `src/lib/chat/service.ts`. Until this happens, `THREADS_READ_SOURCE`
--      can still be unset and the app will try to read a table that is gone.
--   3. Remove `THREADS_READ_SOURCE` from `.env` and `.env.example`. A flag with
--      one reachable value is a trap for whoever reads it next.
--   4. Retire `scripts/threads/verify.ts`. It compares two models and there is
--      now one.
