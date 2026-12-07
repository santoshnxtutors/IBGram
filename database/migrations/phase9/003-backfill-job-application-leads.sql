-- Phase 9 lane D: job applications join the Phase 4 leads console.
--
-- ## What is wrong today
--
-- Both intake routes already call `ingestLead` with `sourceType:
-- "JobApplication"` — `/api/jobs/[slug]/applications` and
-- `/api/tutor-applications`. `/admin/demand` already knows how to render one:
-- `LEAD_SOURCE_TYPE` lists it, and the page loads the applicant's name from
-- `JobApplication` for exactly these rows.
--
-- So the WIRING is there. What is missing is the history. Measured on the live
-- database while writing this:
--
--     jobApplications: 30
--     leads where sourceType = 'JobApplication': 0
--
-- Every one of those 30 predates the ingest call. They are worked in
-- /admin/job-applications and are invisible to the demand desk, the funnel,
-- routing, SLA and every "where did this person come from" question the leads
-- console is supposed to answer. One row per application, written once.
--
-- ## Safe to run twice
--
-- `ON CONFLICT ("sourceType", "sourceId") DO NOTHING` against the natural key
-- `Lead_sourceType_sourceId_key`. A second run inserts nothing, and an
-- application that has since been ingested properly by the live code keeps the
-- row the live code wrote — this never overwrites one.
--
-- Purely additive: no DROP, no UPDATE, no DELETE. Nothing in `JobApplication`
-- is touched.
--
-- ## Three deliberate choices
--
-- 1. **No owner, no routing rule.** `ingestLead` picks an owner from the
--    routing rules in force AT THE TIME. Replaying that in SQL is impossible
--    and faking it would attribute 30 assignments to rules that never ran.
--    They arrive unowned, which /admin/demand already shows as a filterable
--    state, and routing can be applied from the console.
--
-- 2. **No SLA clock.** `slaDueAt` stays NULL. Stamping a due date derived from
--    a `createdAt` that is months old would mark every backfilled row
--    instantly breached and bury the real breaches under historical noise. A
--    lead with no policy has no clock, which is the honest reading of
--    "nobody promised a response time on this".
--
-- 3. **The stage mirrors the application's own status**, so the backfill does
--    not re-open work somebody already finished. A rejected application
--    arrives closed, with `closedAt` set from its last update.
--
-- ## Applying it
--
-- Three Phase 9 lanes each wrote a `001-`: this one, `002-generator-queue.sql`
-- and `001-gsc-index-queue.sql`. They are independent and additive, so the
-- order between them does not matter — but "I already ran 001" would skip two
-- of them, so run each by its full filename.
--
--     node scripts/apply-migration.mjs database/migrations/phase9/003-backfill-job-application-leads.sql --dry-run
--     node scripts/apply-migration.mjs database/migrations/phase9/003-backfill-job-application-leads.sql
--
-- `gen_random_uuid()` is built in from PostgreSQL 13. `Lead.id` is a text
-- column with no database default — Prisma generates a cuid in the app — so an
-- INSERT has to supply one, and a uuid is as opaque as a cuid to everything
-- that reads it.

INSERT INTO "Lead" (
  "id",
  "sourceType",
  "sourceId",
  "stage",
  "source",
  "subject",
  "city",
  "currency",
  "outcome",
  "closedAt",
  "createdAt",
  "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  'JobApplication',
  ja."id",
  -- received -> new, reviewing -> contacted, shortlisted -> qualified,
  -- hired -> won, rejected/withdrawn -> lost. Anything the enum gains later
  -- falls to 'new', which is the stage that asks somebody to look.
  CASE ja."status"::text
    WHEN 'reviewing'   THEN 'contacted'
    WHEN 'shortlisted' THEN 'qualified'
    WHEN 'hired'       THEN 'won'
    WHEN 'rejected'    THEN 'lost'
    WHEN 'withdrawn'   THEN 'lost'
    ELSE 'new'
  END,
  -- The same `source` string the live ingest writes, so a backfilled row and a
  -- new one group together in the funnel instead of forming two cohorts.
  CASE WHEN j."slug" IS NOT NULL THEN '/jobs/' || j."slug" || '/' ELSE '/join-as-tutor/' END,
  ja."jobTitleSnapshot",
  -- Only the tutor-application route passes a city, so only those rows get
  -- one. Mirroring the live call rather than improving on it keeps backfilled
  -- and live rows comparable.
  CASE WHEN ja."jobId" IS NULL THEN NULLIF(btrim(COALESCE(ja."currentLocation", '')), '') ELSE NULL END,
  'INR',
  CASE ja."status"::text
    WHEN 'hired'     THEN 'won'
    WHEN 'rejected'  THEN 'lost'
    WHEN 'withdrawn' THEN 'lost'
    ELSE NULL
  END,
  CASE
    WHEN ja."status"::text IN ('hired', 'rejected', 'withdrawn') THEN ja."updatedAt"
    ELSE NULL
  END,
  ja."createdAt",
  now()
FROM "JobApplication" ja
LEFT JOIN "Job" j ON j."id" = ja."jobId"
ON CONFLICT ("sourceType", "sourceId") DO NOTHING;
