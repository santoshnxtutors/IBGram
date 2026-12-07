-- Teacher T3: lesson plan templates, and the resources library a tutor owns.
--
-- Additive only. Three new tables and their indexes. Nothing is renamed,
-- retyped or removed.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/teacher/004-lesson-templates-and-resources.sql --dry-run
--
-- DO NOT APPLY THIS. `DATABASE_URL` is the live production database and the
-- founder applies migrations. The rehearsal above is read-only.
--
-- Safe to run twice. Statements are unqualified because the search_path of
-- this database is `ibgram_app`, not `public`.
--
-- Until it is applied, the templates and resources surfaces render their
-- "migration has not run" state. The gate catches the missing relation BY
-- SQLSTATE (42P01 / Prisma P2021), never by message text — a gate that reads
-- an unmigrated table and throws 500s every page that renders it.
--
-- teacherplan.md §7 Phase T3:
--   "Lesson plan templates - save a plan, reuse it across students, share it
--    to a class."
--   "Resources - a library the tutor owns, attachable to any session or
--    student."


-- CreateTable: a plan the tutor wrote once and teaches from repeatedly.
--
-- ## Why this is not just a LessonNote with a flag
--
-- A `LessonNote` is a record of a lesson that happened: it is pinned to one
-- `sessionId`, it carries a `studentRating` and a `privateNote` about a
-- specific child, and it is evidence. A template is the opposite — it belongs
-- to no session and no student, it is edited freely, and it is an input rather
-- than a record. Modelling both in one table would mean every query that reads
-- "what was taught on the 4th" has to remember to exclude the templates, and
-- the first one that forgets shows a blank plan to a parent as though it were
-- their child's lesson.
--
-- `topics` and `homework` deliberately mirror `LessonNote.topicsCovered` and
-- `LessonNote.homework`, because applying a template IS copying those two
-- fields into a note. Same shape, so the copy is a copy and not a translation.
CREATE TABLE IF NOT EXISTS "LessonTemplate" (
  "id"              TEXT         NOT NULL,
  "tutorId"         TEXT         NOT NULL,

  -- What the tutor calls it in the picker. Their words, not a slug.
  "name"            TEXT         NOT NULL,

  -- Free text, not a foreign key to Subject. A tutor's own plan is filed under
  -- whatever they call the subject, and forcing it onto the taxonomy would
  -- mean a plan cannot be saved until somebody has created the subject row.
  "subject"         TEXT,

  "topics"          TEXT         NOT NULL,
  "homework"        TEXT,

  -- The tutor's own working notes ON THE PLAN - how to pitch it, what students
  -- usually get wrong. Never copied into a student-visible note.
  "notes"           TEXT,

  -- What it is built for, so the picker can warn when a 90-minute plan is
  -- dropped into a 60-minute class.
  "durationMinutes" INTEGER,

  -- Ordering the picker by what actually gets used beats alphabetical: a tutor
  -- has four plans they teach weekly and twenty they wrote once.
  "usageCount"      INTEGER      NOT NULL DEFAULT 0,
  "lastUsedAt"      TIMESTAMP(3),

  -- Retired, never deleted - the same rule as a retired availability slot.
  -- Deleting a plan would orphan the notes that record having taught from it.
  "isActive"        BOOLEAN      NOT NULL DEFAULT true,

  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "LessonTemplate_pkey" PRIMARY KEY ("id"),

  -- Declared inline rather than as a later ALTER: ADD CONSTRAINT carries no
  -- IF NOT EXISTS, and the DROP ... IF EXISTS that would make it re-runnable
  -- is refused by apply-migration.mjs's destructive guard. Inside CREATE TABLE
  -- IF NOT EXISTS the whole thing is covered, so this file is safe to run
  -- twice. Same device as 002.
  --
  -- CASCADE from Tutor: a deleted tutor's own plans are not a historical fact
  -- worth keeping, unlike a taught class, which is an accounting record and
  -- uses SET NULL elsewhere in this schema.
  CONSTRAINT "LessonTemplate_tutorId_fkey" FOREIGN KEY ("tutorId")
      REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- "my plans, most used first" - the only query the picker runs.
CREATE INDEX IF NOT EXISTS "LessonTemplate_tutorId_isActive_lastUsedAt_idx"
  ON "LessonTemplate" ("tutorId", "isActive", "lastUsedAt" DESC);

-- One name per tutor. Two plans called "Projectiles intro" is a tutor picking
-- the wrong one in a hurry, so the database refuses rather than the form.
CREATE UNIQUE INDEX IF NOT EXISTS "LessonTemplate_tutorId_name_key"
  ON "LessonTemplate" ("tutorId", "name");


-- CreateTable: the tutor's own library of files and links.
--
-- ## Why this is not TutorAsset
--
-- `TutorAsset` links a tutor to an `Asset` for their PUBLIC profile - gallery
-- images, the photo, the documents admin reviews. Its `@@unique([tutorId,
-- assetId, role])` means one row per use, and its rows are read by the public
-- profile renderer. Teaching material is a different thing with a different
-- audience, and filing a worksheet in the same table as a profile photo is how
-- a worksheet ends up rendered on a public page.
--
-- A resource is EITHER a file (`assetId`) or a link (`url`). Both are allowed
-- because half of what a tutor reuses is a YouTube video or a Desmos graph
-- they did not author and should not be uploading a copy of.
CREATE TABLE IF NOT EXISTS "TutorResource" (
  "id"          TEXT         NOT NULL,
  "tutorId"     TEXT         NOT NULL,

  "title"       TEXT         NOT NULL,
  "description" TEXT,

  -- "file" | "link". Named rather than inferred from which column is null,
  -- because "neither is set" and "it is a link with no url yet" are different
  -- bugs and only one of them is worth showing the tutor.
  "kind"        TEXT         NOT NULL DEFAULT 'file',

  -- Set when kind = 'file'. SET NULL on asset delete: the resource row records
  -- that the tutor had something filed here, and silently vanishing it is how
  -- a tutor loses a worksheet and cannot tell what happened.
  "assetId"     TEXT,
  -- Set when kind = 'link'.
  "url"         TEXT,

  "subject"     TEXT,

  "isActive"    BOOLEAN      NOT NULL DEFAULT true,

  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TutorResource_pkey" PRIMARY KEY ("id"),

  CONSTRAINT "TutorResource_tutorId_fkey" FOREIGN KEY ("tutorId")
      REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE,

  -- SET NULL, not CASCADE: the resource row records that the tutor filed
  -- something here, and silently vanishing it is how a tutor loses a worksheet
  -- and cannot tell what happened. A null assetId renders as "the file is no
  -- longer available", which is true and actionable.
  CONSTRAINT "TutorResource_assetId_fkey" FOREIGN KEY ("assetId")
      REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TutorResource_tutorId_isActive_createdAt_idx"
  ON "TutorResource" ("tutorId", "isActive", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "TutorResource_assetId_idx"
  ON "TutorResource" ("assetId");


-- CreateTable: where a resource has been attached.
--
-- ## Why a join table rather than an array column
--
-- "Which resources were used in this class" is a query the lesson note, the
-- parent recap and the student's own materials list all run. As a JSON array
-- on `TutorResource` every one of those becomes a scan of every resource the
-- tutor owns; as rows it is one index hit.
--
-- ## Why `key` exists
--
-- A composite unique over ("resourceId", "sessionId", "studentId") does NOT
-- work: Postgres treats NULLs in a unique index as DISTINCT, so a resource
-- attached to a student (null sessionId) could be attached twice and the
-- constraint would allow it. `key` collapses the nulls to empty strings so the
-- column is never null and one UNIQUE is a real constraint evaluated under the
-- row lock - not an `if` that two concurrent submits both pass. Same device as
-- `TeachingHoliday.key`, for the same reason.
CREATE TABLE IF NOT EXISTS "ResourceLink" (
  "id"          TEXT         NOT NULL,
  "resourceId"  TEXT         NOT NULL,

  -- Exactly one of these two is set. Both null is a row attached to nothing.
  "sessionId"   TEXT,
  "studentId"   TEXT,

  "key"         TEXT         NOT NULL,

  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById" TEXT,

  CONSTRAINT "ResourceLink_pkey" PRIMARY KEY ("id"),

  -- CASCADE on all three: the link is meaningless without the thing it points
  -- at. The RESOURCE itself survives - only the attachment goes.
  CONSTRAINT "ResourceLink_resourceId_fkey" FOREIGN KEY ("resourceId")
      REFERENCES "TutorResource"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ResourceLink_sessionId_fkey" FOREIGN KEY ("sessionId")
      REFERENCES "TeachingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ResourceLink_studentId_fkey" FOREIGN KEY ("studentId")
      REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ResourceLink_key_key"
  ON "ResourceLink" ("key");

CREATE INDEX IF NOT EXISTS "ResourceLink_sessionId_idx"
  ON "ResourceLink" ("sessionId");

CREATE INDEX IF NOT EXISTS "ResourceLink_studentId_idx"
  ON "ResourceLink" ("studentId");

CREATE INDEX IF NOT EXISTS "ResourceLink_resourceId_idx"
  ON "ResourceLink" ("resourceId");
