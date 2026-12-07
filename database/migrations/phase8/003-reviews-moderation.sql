-- Phase 8: reviews moderation.
--
-- Additive only. Eight nullable columns on an existing table, one new table.
-- Nothing is dropped, renamed or retyped, so the live /admin/teacher-reviews
-- page and the public tutor pages keep working unchanged while this sits
-- applied and unused.
--
-- Rehearse, then apply:
--   node scripts/apply-migration.mjs database/migrations/phase8/003-reviews-moderation.sql --dry-run
--   node scripts/apply-migration.mjs database/migrations/phase8/003-reviews-moderation.sql
--
-- Safe to run twice: every column, table and index uses IF NOT EXISTS, and the
-- two constraints that cannot take IF NOT EXISTS are guarded against
-- `pg_constraint` instead. A second run is a no-op, not an error.
--
-- The dry run prints `CREATE TABLE 1 (IF)`. That is cosmetic: the script reads
-- table names with /^CREATE TABLE\s+"?([A-Za-z0-9_]+)"?/ and so reads the
-- `IF` of `IF NOT EXISTS` as the name. It affects only the census line and the
-- "tables now present" count it prints at the end; nothing about what runs.
-- The table being created is `ReviewRequest`.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, and the constraint guard asks
-- `current_schema()` rather than assuming `public` — a guard that looks in the
-- wrong schema finds nothing, decides the constraint is missing, and then
-- fails on the ADD.
--
-- ## Why every column is nullable
--
-- `TutorReview` today is staff-entered marketing content: somebody in the
-- office types what a parent said into a form. Several hundred rows exist on
-- that basis. Not one of them has an author account, a class it refers to, a
-- moderation decision or a reply, and no backfill can invent them.
--
-- So NULL has to mean "this is one of the old ones", and the moderation rules
-- in src/lib/reviews/moderation.ts are written to read it that way. In
-- particular: a review with no linked session is only a fraud signal when it
-- ALSO has an author account, because "submitted by a logged-in parent who
-- never attended a class" is suspicious whereas "typed in by staff" is just
-- how the last two years of content got here. Getting that backwards would
-- flag the entire existing corpus as fraudulent on day one.

-- AlterTable: the moderation decision, and its reason.
--
-- `status = archived` already says a review is not public. It does not say
-- whether it was fake, abusive, about the wrong tutor, or merely superseded,
-- and those four need four different follow-ups. `moderatedAt` is separate
-- from `status` on purpose: a review can be `published` as staff-entered
-- content without anyone having ever moderated it, and NULL here is what
-- distinguishes "nobody has looked" from "somebody looked and approved it".
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "moderatedAt" TIMESTAMP(3);
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "moderatedById" TEXT;

-- AlterTable: the business reply.
--
-- A reply is the only answer to a bad review that is not a deletion. Three
-- columns on the review rather than a generic comment table: there is exactly
-- one reply, it is written by the business and not by a user, and it has to
-- load alongside the review on a public page in a single query.
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "replyBody" TEXT;
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "replyAt" TIMESTAMP(3);
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "replyById" TEXT;

-- AlterTable: who wrote it, and which class it was about.
--
-- These two are what make fraud detection possible at all. Without them a
-- review is an unanchored string and the only available check is "does the
-- text look odd" — which catches a lazy copy-paste and nothing else. With
-- them the question becomes "did this account actually sit in this tutor's
-- class", which is answerable, and "has this account reviewed six unrelated
-- tutors this week", which is decisive.
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "authorUserId" TEXT;
ALTER TABLE "TutorReview" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;

-- CreateTable: an invitation to leave a review, and what became of it.
--
-- A row per ASK, not a flag per student. The questions an operator actually
-- has are "who have we asked", "who ignored us" and "did that batch work",
-- and none of them are answerable from a boolean on a student record.
--
-- There is deliberately no `ReviewCampaign` table. A campaign is the
-- `campaign` label on a batch of these rows. A second table would hold a name
-- and a date and would then need keeping in step with the requests that are
-- the actual data, which is one more thing to get out of step.
--
-- The foreign keys are declared inline rather than as separate ALTER
-- statements: CREATE TABLE IF NOT EXISTS skips the whole statement on a second
-- run, so inline keys need no existence guard of their own.
CREATE TABLE IF NOT EXISTS "ReviewRequest" (
    "id" TEXT NOT NULL,
    "tutorId" TEXT NOT NULL,
    "recipientId" TEXT,
    "recipientEmail" TEXT,
    "sessionId" TEXT,
    "campaign" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'email',
    "token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "sentAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "reviewId" TEXT,
    "requestedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewRequest_pkey" PRIMARY KEY ("id"),

    -- The tutor is the subject of the campaign; the row is meaningless without
    -- one, so it cascades.
    CONSTRAINT "ReviewRequest_tutorId_fkey" FOREIGN KEY ("tutorId")
        REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE,

    -- The recipient, the class and the resulting review are all SET NULL: a
    -- campaign's history must survive an account closure or a tidied-up
    -- session, otherwise "we asked 200 families and 40 replied" quietly
    -- becomes "we asked 180" and the campaign's measured result drifts.
    CONSTRAINT "ReviewRequest_recipientId_fkey" FOREIGN KEY ("recipientId")
        REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ReviewRequest_sessionId_fkey" FOREIGN KEY ("sessionId")
        REFERENCES "TeachingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ReviewRequest_reviewId_fkey" FOREIGN KEY ("reviewId")
        REFERENCES "TutorReview"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
--
-- Unique on the token, and this is the one true once-only invariant in the
-- table. The token is what attributes a submission to an ask without making a
-- parent log in; a token that can be reused is a token that can be forwarded,
-- which is a way to manufacture reviews at will.
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewRequest_token_key" ON "ReviewRequest"("token");

-- "have we already asked this person about this tutor", for the eligibility
-- check in `canRequestReview`.
--
-- Deliberately an index and NOT a unique constraint. "Don't re-nag" is a rule
-- with exceptions no index can express: a cancelled ask should be re-sendable,
-- and a family asked eleven months ago about a different term is not being
-- nagged. A unique key here would be a wall no operator could get past, so
-- that rule lives in application code where it can be read and overridden.
CREATE INDEX IF NOT EXISTS "ReviewRequest_recipientId_tutorId_idx"
    ON "ReviewRequest"("recipientId", "tutorId");
-- "how did that batch do", which is the campaign board.
CREATE INDEX IF NOT EXISTS "ReviewRequest_campaign_status_idx"
    ON "ReviewRequest"("campaign", "status");
-- "what is outstanding", for the reminder sweep.
CREATE INDEX IF NOT EXISTS "ReviewRequest_status_sentAt_idx"
    ON "ReviewRequest"("status", "sentAt");
CREATE INDEX IF NOT EXISTS "ReviewRequest_tutorId_createdAt_idx"
    ON "ReviewRequest"("tutorId", "createdAt");

-- CreateIndex: the moderation queue itself.
--
-- "nothing decided yet, oldest first" is the query the queue page runs on
-- every load, and `moderatedAt IS NULL` over several hundred rows is cheap
-- today and will not be at ten thousand.
CREATE INDEX IF NOT EXISTS "TutorReview_moderatedAt_createdAt_idx"
    ON "TutorReview"("moderatedAt", "createdAt");
-- The fraud scan's two lookups: "every review this account has ever left"
-- and "is anything else anchored to this class".
CREATE INDEX IF NOT EXISTS "TutorReview_authorUserId_idx" ON "TutorReview"("authorUserId");
CREATE INDEX IF NOT EXISTS "TutorReview_sessionId_idx" ON "TutorReview"("sessionId");

-- AddForeignKey
--
-- `ALTER TABLE … ADD CONSTRAINT` has no IF NOT EXISTS, and this file must be
-- safe to run twice, so each key is guarded against `pg_constraint`. The
-- namespace comparison uses `current_schema()` because the search_path here is
-- `ibgram_app`: a guard that looks in `public` finds nothing, concludes the
-- constraint is missing, and then dies on the ADD it just decided to run.
--
-- Both are ON DELETE SET NULL. A parent's genuine review has to survive the
-- deletion of the account that wrote it and the tidying up of the session it
-- names — losing the review would be the worse outcome, and CASCADE here would
-- mean closing one account silently erased its reviews from every public tutor
-- page. SET NULL also keeps the fraud rules honest: a session that goes away
-- leaves `sessionId` NULL, which the scan reads as "no matching class" rather
-- than following a dangling id to nothing and reporting all clear.
--
-- ## Each DO block is ONE PHYSICAL LINE, and has to stay that way
--
-- scripts/apply-migration.mjs splits this file on `/;\s*$/m` — a semicolon at
-- the end of a line — and executes the pieces one at a time inside its
-- transaction. Its own comment says it assumes no DO blocks. Reformatted
-- across several lines, the `;` after `CASCADE` and the `;` after `END IF`
-- would each end a line, the block would be cut into three invalid fragments,
-- and the migration would fail partway. On one line the only line-ending
-- semicolon is the terminator, so each block arrives at Postgres whole.
--
-- Do not prettify these two lines.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TutorReview_authorUserId_fkey' AND connamespace = current_schema()::regnamespace) THEN ALTER TABLE "TutorReview" ADD CONSTRAINT "TutorReview_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; END IF; END $$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TutorReview_sessionId_fkey' AND connamespace = current_schema()::regnamespace) THEN ALTER TABLE "TutorReview" ADD CONSTRAINT "TutorReview_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "TeachingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE; END IF; END $$;
