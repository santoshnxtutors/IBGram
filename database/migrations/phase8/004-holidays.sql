-- Phase 8: holidays in the timetable.
--
-- Additive only. One new table and its indexes. Nothing is dropped, renamed or
-- retyped, so Phases 1-7 and the rest of Phase 8 cannot be affected.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/phase8/004-holidays.sql --dry-run
--
-- Apply with the same command minus the flag. Until it is applied,
-- /admin/timetable catches Prisma's P2021 by CODE and renders a "the migration
-- has not run" notice beside the week rather than returning 500 — the slots,
-- the conflicts and the uncovered classes all keep working.
--
-- Safe to run twice. The table and every index carry IF NOT EXISTS; the two
-- foreign keys are declared INSIDE the CREATE TABLE and so are covered by it,
-- because ADD CONSTRAINT has no IF NOT EXISTS of its own and the DO block that
-- would have emulated one cannot be used here: apply-migration.mjs splits the
-- file on a semicolon at end of line, which shreds a function body.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.

-- CreateTable: a stretch of time nobody teaches.
--
-- ## Three kinds, one table
--
-- "scope" is the discriminator, and it is the only thing keeping three
-- different consequences apart:
--
--   platform — IB Gram is shut. Every tutor, every class.
--   tutor    — one tutor is away. Their slots and their classes; nobody else's.
--   student  — one family is away. Their classes, but NOT the tutor's slot,
--              because the tutor is free to teach somebody else in that hour.
--
-- Three tables would mean three queries for one question and three chances for
-- them to disagree. The shape is identical; only the reach differs, and that
-- lives in `holidayApplies` (src/lib/sessions/holidays.ts).
--
-- Deliberately NOT a flag on "TutorAvailability". Those effective-date columns
-- can retire a slot from a date, which is a term change; they cannot say "away
-- for one week and back after", cannot express a closure covering every tutor
-- at once, and have nowhere at all to put a family's absence.
--
-- ## Why the dates are TEXT and not DATE
--
-- Because a holiday is a DATE, not an instant, and here the difference is
-- load-bearing rather than pedantic. "26 January" in Delhi is a different 24
-- hours from "26 January" in Dubai — they differ at both ends — and this
-- business teaches Gulf students from Indian tutors, so the same class is
-- routinely read against both.
--
-- A DATE or TIMESTAMP column forces the zone decision at write time and then
-- hides it: the driver hands a DATE back as midnight UTC, which is 05:30 in
-- Delhi and 04:00 in Dubai, so "the 26th" would silently mean the wrong 24
-- hours for everybody not on UTC. YYYY-MM-DD plus an explicit "timezone" says
-- exactly what was meant, and leaves the conversion to `fromZone`, which
-- already knows the tz database including the transitions.
--
-- ISO dates are lexicographically ordered, so the range queries and the
-- indexes below work on TEXT exactly as they would on DATE.
--
-- The CHECKs keep the format honest at the database boundary. `holidayProblem`
-- catches the same things with a better message for an operator; these catch
-- anything that reaches the table by another route, and they document the two
-- columns' contract for whoever reads the schema next.
CREATE TABLE IF NOT EXISTS "TeachingHoliday" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "tutorId" TEXT,
    "studentId" TEXT,
    "name" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "endDate" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    -- A half day: HH:MM in "timezone". NULL on both means the whole of each day.
    "startTime" TEXT,
    "endTime" TEXT,
    -- The natural key. See the unique index note below for why it is a column.
    "key" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeachingHoliday_pkey" PRIMARY KEY ("id"),

    CONSTRAINT "TeachingHoliday_scope_check"
        CHECK ("scope" IN ('platform', 'tutor', 'student')),

    -- Bracket expressions rather than \d, so nothing depends on how the driver
    -- or standard_conforming_strings treats a backslash in a literal.
    CONSTRAINT "TeachingHoliday_dates_check"
        CHECK ("startDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           AND "endDate"   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           AND "endDate" >= "startDate"),

    -- ON DELETE CASCADE on both, which is the OPPOSITE of "TeachingSession" and
    -- deliberately so. A taught class is an accounting record and must survive
    -- the deletion of anything it points at, hence SET NULL there. A leave
    -- record for a tutor who no longer exists, or an absence for a deleted
    -- student, is not a historical fact anybody will read — it is a row that
    -- matches nothing and renders as a blank name.
    CONSTRAINT "TeachingHoliday_tutorId_fkey"
        FOREIGN KEY ("tutorId") REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "TeachingHoliday_studentId_fkey"
        FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
--
-- ## Why the natural key is a column rather than a composite unique index
--
-- The obvious constraint is UNIQUE (scope, tutorId, studentId, startDate,
-- endDate). It does not work. Postgres treats NULLs in a unique index as
-- DISTINCT, and a platform closure is NULL in BOTH id columns — so that index
-- would guard a tutor's leave and a family's absence, and quietly allow the
-- business to be closed twice over for the same week.
--
-- That is the shape of bug that looks tested because two of the three cases
-- pass. `holidayKey` collapses the NULLs to empty strings, so this column is
-- never null and the constraint is real for all three scopes — evaluated under
-- the row lock, not in an `if` two concurrent submits can both pass.
CREATE UNIQUE INDEX IF NOT EXISTS "TeachingHoliday_key_key" ON "TeachingHoliday"("key");

-- "what is blocked in this window" is the only question this table answers, and
-- every read of it is a range over the start date.
CREATE INDEX IF NOT EXISTS "TeachingHoliday_scope_startDate_idx" ON "TeachingHoliday"("scope", "startDate");
CREATE INDEX IF NOT EXISTS "TeachingHoliday_tutorId_startDate_idx" ON "TeachingHoliday"("tutorId", "startDate");
CREATE INDEX IF NOT EXISTS "TeachingHoliday_studentId_startDate_idx" ON "TeachingHoliday"("studentId", "startDate");
CREATE INDEX IF NOT EXISTS "TeachingHoliday_isActive_startDate_idx" ON "TeachingHoliday"("isActive", "startDate");
