-- Two additive columns, and the backfill that makes the first one true.
--
-- 1. TutorLocation.isPrimary — the "it always says Gurgaon" bug.
--
--    The public profile read `locations[0]` after ordering by `priority`,
--    and `priority` defaults to 0 on every row. So any tutor with more than
--    one location had a tie, Postgres returned tied rows in an arbitrary
--    order, and two things followed: the city on a profile could change
--    between page loads, and an operator editing the city saw no effect
--    because they had edited a row that was not the one being read.
--
-- 2. TuitionPackage.assignedBy* — an operator assigning a tutor to a student
--    for a period. Not a new table: this model already is a student, a tutor,
--    a subject, a rate, a start and an expiry, and TeachingSession.packageId
--    already points at it.
--
-- Everything here is additive with a default, so it is safe to run while
-- classes are in progress.

ALTER TABLE "TutorLocation"
  ADD COLUMN IF NOT EXISTS "isPrimary" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "TuitionPackage"
  ADD COLUMN IF NOT EXISTS "assignedById"   TEXT,
  ADD COLUMN IF NOT EXISTS "assignedAt"     TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "assignmentNote" TEXT;

-- Backfill: the row that WAS being treated as primary becomes the primary,
-- so nothing visibly changes on deploy and every tutor ends up with exactly
-- one. Picked by the same ordering the code used, with `createdAt` and `id`
-- added to break the tie deterministically -- which is the whole point.
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "tutorId"
           ORDER BY "priority" ASC, "createdAt" ASC, "id" ASC
         ) AS rn
  FROM "TutorLocation"
  WHERE "isActive" = true
)
UPDATE "TutorLocation" t
   SET "isPrimary" = true
  FROM ranked r
 WHERE t."id" = r."id"
   AND r.rn = 1
   AND NOT EXISTS (
     SELECT 1 FROM "TutorLocation" x
      WHERE x."tutorId" = t."tutorId" AND x."isPrimary" = true
   );

-- One primary per tutor, enforced rather than hoped for. A partial unique
-- index allows many `false` rows and exactly one `true`, which is precisely
-- the rule -- and it means a buggy writer fails loudly instead of quietly
-- recreating the ambiguity this migration exists to remove.
CREATE UNIQUE INDEX IF NOT EXISTS "TutorLocation_one_primary_per_tutor"
  ON "TutorLocation" ("tutorId")
  WHERE "isPrimary" = true;

CREATE INDEX IF NOT EXISTS "TuitionPackage_assignedById_idx"
  ON "TuitionPackage" ("assignedById");
