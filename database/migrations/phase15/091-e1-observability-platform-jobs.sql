-- Phase 15, lane e1-observability: PlatformJob (gap 84).
--
-- One row per scheduled job the tick runs: when it last started and
-- finished, how long it took, how it ended, how often it has run and failed,
-- and whether an owner has paused it. Written by `recordJobRun`
-- (src/lib/platform/jobs.ts); keyed by the job's registry name, so there is
-- nothing to seed — a job's row appears the first time it runs.
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified names: they
-- land in the connection's schema (ibgram_app). Runs inside migrate-all's
-- transaction. Names match `prisma migrate diff`.

CREATE TABLE IF NOT EXISTS "PlatformJob" (
    "key" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "pausedAt" TIMESTAMP(3),
    "pausedById" TEXT,
    "lastStartedAt" TIMESTAMP(3),
    "lastFinishedAt" TIMESTAMP(3),
    "lastDurationMs" INTEGER,
    "lastStatus" TEXT,
    "lastError" TEXT,
    "lastSummary" TEXT,
    "runCount" INTEGER NOT NULL DEFAULT 0,
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformJob_pkey" PRIMARY KEY ("key")
);
