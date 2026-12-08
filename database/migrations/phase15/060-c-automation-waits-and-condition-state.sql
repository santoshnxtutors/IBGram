-- Phase 15, lane c-automation: two tables the automation engine needs.
--
--   AutomationWait            the actions after a `wait N` step, held until
--                             they are due (gap 47: wait used to run them at once).
--   AutomationConditionState  the last answer a condition-trigger rule got per
--                             record, so it fires on false -> true only (gap 48).
--
-- Additive and safe to run twice: IF NOT EXISTS everywhere, foreign keys
-- guarded by a DO block. Unqualified names: they land in the connection's
-- schema (ibgram_app). Not CONCURRENTLY: migrate-all runs each file in a
-- transaction. Names match `prisma migrate diff` for the schema.

CREATE TABLE IF NOT EXISTS "AutomationWait" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "runId" TEXT,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "actions" JSONB NOT NULL,
    "fromIndex" INTEGER NOT NULL,
    "hop" INTEGER NOT NULL DEFAULT 0,
    "parentRunId" TEXT,
    "resumeAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationWait_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AutomationWait_resumeAt_idx" ON "AutomationWait"("resumeAt");
CREATE INDEX IF NOT EXISTS "AutomationWait_ruleId_idx" ON "AutomationWait"("ruleId");

CREATE TABLE IF NOT EXISTS "AutomationConditionState" (
    "ruleId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "matched" BOOLEAN NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationConditionState_pkey" PRIMARY KEY ("ruleId", "subjectId")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'AutomationWait_ruleId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "AutomationWait" ADD CONSTRAINT "AutomationWait_ruleId_fkey"
      FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'AutomationConditionState_ruleId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "AutomationConditionState" ADD CONSTRAINT "AutomationConditionState_ruleId_fkey"
      FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
