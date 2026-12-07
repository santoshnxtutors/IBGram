-- Phase 9 lane C: the page generator's job queue.
--
-- Additive only. Two tables and their indexes. Nothing is dropped, renamed or
-- retyped, so no earlier phase can be affected.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/phase9/002-generator-queue.sql --dry-run
--
-- Apply with the same command minus the flag.
--
-- ## Why this file exists when Prisma already knows these models
--
-- "PageGenerationJob" and "PageGenerationLog" have been in schema.prisma since
-- the first draft of the generator and no migration ever created them: they
-- arrived, if they arrived at all, through `prisma db push`. So whether they
-- are present depends on which environment you are looking at, and the queue
-- cannot be built on "probably". Everything here is IF NOT EXISTS, so on an
-- environment that already has them this file is a no-op, and on one that does
-- not it is the missing migration.
--
-- Until it is applied, /admin/generator-jobs catches Prisma's P2021 and P2022
-- by CODE — never by message text — and renders "the migration has not run"
-- instead of a 500. The rest of the console is untouched either way.
--
-- Safe to run twice. The tables, the indexes and the foreign keys are all
-- either IF NOT EXISTS or declared inside the CREATE TABLE, which the same
-- guard covers. ADD CONSTRAINT has no IF NOT EXISTS of its own, and the DO
-- block that would emulate one cannot be used: apply-migration.mjs splits the
-- file on a semicolon at end of line, which shreds a function body.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.

-- CreateTable: one row per generator run.
--
-- "status" is a plain TEXT rather than an enum. The values the queue uses are
-- pending / running / completed / failed, and a CHECK is deliberately omitted:
-- an enum or a constraint here would have to be migrated again the first time
-- the queue grows a state, and this column is read only by code that already
-- treats an unrecognised value as "not running".
--
-- "payload" holds the specs the run was created from and "result" is reserved
-- for a run-level summary. Per-page detail lives in PageGenerationLog, not in
-- a growing JSON blob on this row, so two tabs finishing two different pages
-- cannot overwrite each other's progress.
CREATE TABLE IF NOT EXISTS "PageGenerationJob" (
    "id" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requestedById" TEXT,
    "payload" JSONB,
    "result" JSONB,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PageGenerationJob_pkey" PRIMARY KEY ("id"),

    -- SET NULL, not CASCADE: a run is a record of what was generated and must
    -- outlive the staff account that started it. Losing the attribution is a
    -- smaller loss than losing the run.
    CONSTRAINT "PageGenerationJob_requestedById_fkey"
        FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable: one row per page in a run.
--
-- "level" carries the per-page state as well as the outcome —
-- queued → running → info | warn | error. That is what makes the claim a
-- compare-and-swap: `UPDATE ... SET level='running' WHERE id=$1 AND
-- level='queued'` matches one row or none, so two tabs driving the same run
-- cannot both generate the same page.
--
-- "metadata" holds the page specification and, once generated, the draft and
-- the similarity verdict it was judged by. Keeping the verdict beside the page
-- rather than only in the summary is the point of the per-page log: "nine of
-- these forty are the same page" is unanswerable without it.
--
-- ON DELETE CASCADE here, unlike the job's own foreign key: a log line for a
-- run that no longer exists is not a historical fact anybody reads, it is a
-- row that joins to nothing.
CREATE TABLE IF NOT EXISTS "PageGenerationLog" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageGenerationLog_pkey" PRIMARY KEY ("id"),

    CONSTRAINT "PageGenerationLog_jobId_fkey"
        FOREIGN KEY ("jobId") REFERENCES "PageGenerationJob"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex. The queue's hot read is "the oldest queued row of this job",
-- which is served by the jobId index plus the small number of rows per job;
-- the status and createdAt indexes serve the run list.
CREATE INDEX IF NOT EXISTS "PageGenerationJob_status_idx" ON "PageGenerationJob"("status");
CREATE INDEX IF NOT EXISTS "PageGenerationJob_requestedById_idx" ON "PageGenerationJob"("requestedById");
CREATE INDEX IF NOT EXISTS "PageGenerationJob_createdAt_idx" ON "PageGenerationJob"("createdAt");
CREATE INDEX IF NOT EXISTS "PageGenerationLog_jobId_idx" ON "PageGenerationLog"("jobId");
CREATE INDEX IF NOT EXISTS "PageGenerationLog_createdAt_idx" ON "PageGenerationLog"("createdAt");
