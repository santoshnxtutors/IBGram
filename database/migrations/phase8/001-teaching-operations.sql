-- Phase 8: teaching operations — sessions, attendance and lesson notes.
--
-- Additive only. Three new tables and two new nullable columns on an existing
-- one. Nothing is dropped, renamed or retyped, so Phases 1-7 cannot be
-- affected.
--
-- Apply with:
--   node scripts/apply-migration.mjs database/migrations/phase8/001-teaching-operations.sql
--
-- Rollback: drop the three tables and the two columns. Nothing reads them
-- until the Phase 8 surfaces ship, so the rollback is a no-op for the running
-- application.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.

-- CreateTable: one taught class.
--
-- Named "TeachingSession", not "Session". This schema already HAS a `Session`
-- and it holds login tokens — token hash, IP address, expiry. Two tables
-- called Session, one holding auth credentials and one holding a child's
-- maths lesson, is the kind of collision that ends in a query against the
-- wrong table at the wrong moment.
--
-- "scheduledAt" is UTC and nothing else. This business teaches students in
-- Dubai and Saudi Arabia from tutors in India, so "4pm" is two different
-- instants depending on who says it; a local time with the zone implied by
-- whichever server wrote it is how a family misses a class and the tutor is
-- marked absent for turning up exactly on time.
--
-- "cancellationFee" is DECIMAL, never a float. In IEEE-754, 0.1 + 0.2 is
-- 0.30000000000000004, and a fee that disagrees with what was charged is a
-- dispute, not a rounding question.
CREATE TABLE "TeachingSession" (
    "id" TEXT NOT NULL,
    "packageId" TEXT,
    "bookingId" TEXT,
    "tutorId" TEXT NOT NULL,
    "studentId" TEXT,
    "subject" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 60,
    "mode" TEXT NOT NULL DEFAULT 'online',
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "meetLink" TEXT,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "cancellationFee" DECIMAL(12,2),
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancellationNote" TEXT,
    "rescheduledFromId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeachingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable: who turned up, as recorded by whom.
--
-- A row per PERSON per session rather than a column on the session: a class
-- has a tutor and a student and they can disagree. "The tutor was present and
-- the student was not" is the commonest case and the one that decides whether
-- the session is billable.
CREATE TABLE "Attendance" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "markedById" TEXT,
    "markedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable: what was taught, what was set, and what the tutor privately
-- thought.
--
-- "privateNote" is its own column rather than a flag beside one body of text,
-- because "shared" has to be decidable by the query that loads the parent's
-- view. One field with a boolean next to it means a single careless `select`
-- shows a parent their tutor's candid assessment of their child.
CREATE TABLE "LessonNote" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "tutorId" TEXT NOT NULL,
    "topicsCovered" TEXT NOT NULL,
    "homework" TEXT,
    "studentRating" INTEGER,
    "privateNote" TEXT,
    "sharedWithParent" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LessonNote_pkey" PRIMARY KEY ("id")
);

-- AlterTable: the timetable gains an effective range.
--
-- `TutorAvailability` already IS the plan's `TimetableSlot` — same tutor, same
-- weekday, same start and end, same zone. A second model meaning "when does
-- this tutor teach" would leave the conflict detector reading two tables free
-- to disagree, and the first disagreement would be a double-booking nobody
-- could explain. So the two columns it lacked were added here.
--
-- A term change or a holiday is a slot that stops applying on a date. Without
-- these the only way to express that was to delete the row, which also erased
-- the reason last month's classes were scheduled as they were.
ALTER TABLE "TutorAvailability" ADD COLUMN "effectiveFrom" TIMESTAMP(3);
ALTER TABLE "TutorAvailability" ADD COLUMN "effectiveTo" TIMESTAMP(3);

-- CreateIndex
-- "this tutor's week" is the single most-run query on the whole surface.
CREATE INDEX "TeachingSession_tutorId_scheduledAt_idx" ON "TeachingSession"("tutorId", "scheduledAt");
CREATE INDEX "TeachingSession_studentId_scheduledAt_idx" ON "TeachingSession"("studentId", "scheduledAt");
CREATE INDEX "TeachingSession_packageId_idx" ON "TeachingSession"("packageId");
-- "what is running right now", for the live classroom wall.
CREATE INDEX "TeachingSession_status_scheduledAt_idx" ON "TeachingSession"("status", "scheduledAt");
CREATE INDEX "TeachingSession_scheduledAt_idx" ON "TeachingSession"("scheduledAt");

-- One mark per person per session. The guard belongs in the database rather
-- than in application code: two tabs marking at once must produce one row.
CREATE UNIQUE INDEX "Attendance_sessionId_userId_key" ON "Attendance"("sessionId", "userId");
CREATE INDEX "Attendance_userId_markedAt_idx" ON "Attendance"("userId", "markedAt");
CREATE INDEX "Attendance_status_markedAt_idx" ON "Attendance"("status", "markedAt");

CREATE UNIQUE INDEX "LessonNote_sessionId_tutorId_key" ON "LessonNote"("sessionId", "tutorId");
CREATE INDEX "LessonNote_tutorId_createdAt_idx" ON "LessonNote"("tutorId", "createdAt");
CREATE INDEX "LessonNote_sharedWithParent_idx" ON "LessonNote"("sharedWithParent");

-- AddForeignKey
--
-- The links to a package, a booking and a student are ON DELETE SET NULL: a
-- taught class is a historical fact and an accounting record, and it must
-- survive the deletion of anything it points at. Losing the teaching history
-- because a package was tidied up would take the attendance and the lesson
-- notes with it.
ALTER TABLE "TeachingSession" ADD CONSTRAINT "TeachingSession_tutorId_fkey"
    FOREIGN KEY ("tutorId") REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TeachingSession" ADD CONSTRAINT "TeachingSession_studentId_fkey"
    FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TeachingSession" ADD CONSTRAINT "TeachingSession_packageId_fkey"
    FOREIGN KEY ("packageId") REFERENCES "TuitionPackage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TeachingSession" ADD CONSTRAINT "TeachingSession_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "DemoBooking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TeachingSession" ADD CONSTRAINT "TeachingSession_rescheduledFromId_fkey"
    FOREIGN KEY ("rescheduledFromId") REFERENCES "TeachingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Attendance and notes belong to their session and go with it.
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "TeachingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LessonNote" ADD CONSTRAINT "LessonNote_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "TeachingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LessonNote" ADD CONSTRAINT "LessonNote_tutorId_fkey"
    FOREIGN KEY ("tutorId") REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
