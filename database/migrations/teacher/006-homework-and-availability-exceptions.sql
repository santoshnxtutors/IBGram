-- Teacher T3: homework as a real object, and one-off changes to availability.
--
-- Additive only. Three new tables. Nothing existing is altered or dropped.
--
-- ===========================================================================
-- 1. Homework, and a student's submission against it
-- ===========================================================================
--
-- Homework today is `LessonNote.homework`, one nullable string. Three plan
-- bullets cannot be built on a string:
--
--   teacherplan T3   "homework with a due date and attachments"
--   teacherplan T3   "Homework review — see submissions, mark them, give feedback"
--   studentplan S2   "due date, attachments, Mark done; overdue carries an orange spine"
--
-- "Overdue" needs a due date. "Submissions" needs somewhere for the student's
-- work to land. "Mark them" needs a place for the mark. None of those can be
-- parsed out of free text without guessing.
--
-- ## Why LessonNote.homework is NOT removed
--
-- Every note written so far has its homework in that column, and the student
-- schedule renders it. Dropping it would lose them; migrating them would mean
-- inventing due dates nobody set. So the string stays as the record of what
-- was said in the lesson, and a Homework row is what a tutor creates when they
-- want it tracked. New notes write both; old notes keep rendering.
--
-- ## Why attachments are a JSON list and not a join table
--
-- An attachment here has no life of its own: it is uploaded for this homework,
-- shown with it, and gone when it goes. `Message` already carries its one
-- attachment as columns for the same reason. A join table would buy
-- referential integrity to an `Asset` row the homework does not otherwise
-- need, at the price of a third table and a three-way join on the student's
-- busiest page.
--
-- Each element: { "url": string, "name": string, "mime": string, "size": int }.

CREATE TABLE IF NOT EXISTS "Homework" (
    "id"           TEXT NOT NULL,
    "sessionId"    TEXT NOT NULL,
    "lessonNoteId" TEXT,
    "tutorId"      TEXT NOT NULL,
    -- Null only when the session's student was erased; the homework survives
    -- as part of the tutor's record of what they set.
    "studentId"    TEXT,
    "body"         TEXT NOT NULL,
    -- Null means "no deadline", which is a real choice ("read around this")
    -- and is NOT the same as "due now". Nothing is ever overdue without one.
    "dueAt"        TIMESTAMP(3),
    "attachments"  JSONB NOT NULL DEFAULT '[]'::jsonb,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Homework_pkey" PRIMARY KEY ("id"),
    -- An empty homework is a row the student cannot act on and the tutor
    -- cannot review. Refused here rather than trusted to every form.
    CONSTRAINT "Homework_body_check" CHECK (length(btrim("body")) > 0),
    CONSTRAINT "Homework_attachments_check" CHECK (jsonb_typeof("attachments") = 'array'),
    CONSTRAINT "Homework_sessionId_fkey" FOREIGN KEY ("sessionId")
        REFERENCES "TeachingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Homework_lessonNoteId_fkey" FOREIGN KEY ("lessonNoteId")
        REFERENCES "LessonNote"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Homework_tutorId_fkey" FOREIGN KEY ("tutorId")
        REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Homework_studentId_fkey" FOREIGN KEY ("studentId")
        REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- The student's list: what is due, soonest first.
CREATE INDEX IF NOT EXISTS "Homework_studentId_dueAt_idx" ON "Homework" ("studentId", "dueAt");
-- The tutor's review queue.
CREATE INDEX IF NOT EXISTS "Homework_tutorId_createdAt_idx" ON "Homework" ("tutorId", "createdAt");
CREATE INDEX IF NOT EXISTS "Homework_sessionId_idx" ON "Homework" ("sessionId");

CREATE TABLE IF NOT EXISTS "HomeworkSubmission" (
    "id"           TEXT NOT NULL,
    "homeworkId"   TEXT NOT NULL,
    "studentId"    TEXT NOT NULL,
    "body"         TEXT,
    "attachments"  JSONB NOT NULL DEFAULT '[]'::jsonb,
    "submittedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- The tutor's half. All null until reviewed.
    "feedback"     TEXT,
    -- Free text on purpose: "6/7", "B+", "3 of 5 correct" and "Good — redo Q4"
    -- are all marks a tutor actually gives, and a number column would force
    -- every one of them into a shape it is not.
    "mark"         TEXT,
    "reviewedAt"   TIMESTAMP(3),
    "reviewedById" TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HomeworkSubmission_pkey" PRIMARY KEY ("id"),
    -- Something must have been handed in: words, a file, or both.
    CONSTRAINT "HomeworkSubmission_content_check"
        CHECK (length(btrim(coalesce("body", ''))) > 0 OR jsonb_array_length("attachments") > 0),
    CONSTRAINT "HomeworkSubmission_attachments_check" CHECK (jsonb_typeof("attachments") = 'array'),
    -- A review is a mark or feedback, stamped. A stamp with neither is a
    -- review that said nothing, which the student would read as ignored.
    CONSTRAINT "HomeworkSubmission_review_check"
        CHECK ("reviewedAt" IS NULL OR "feedback" IS NOT NULL OR "mark" IS NOT NULL),
    CONSTRAINT "HomeworkSubmission_homeworkId_fkey" FOREIGN KEY ("homeworkId")
        REFERENCES "Homework"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HomeworkSubmission_studentId_fkey" FOREIGN KEY ("studentId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One submission per student per homework. Resubmitting UPDATES it, which is
-- what a student means by "I fixed it" — two rows would leave the tutor
-- marking the wrong one.
CREATE UNIQUE INDEX IF NOT EXISTS "HomeworkSubmission_homeworkId_studentId_key"
  ON "HomeworkSubmission" ("homeworkId", "studentId");
CREATE INDEX IF NOT EXISTS "HomeworkSubmission_studentId_submittedAt_idx"
  ON "HomeworkSubmission" ("studentId", "submittedAt");
-- "submitted and not yet reviewed" — the tutor's actual to-do list.
CREATE INDEX IF NOT EXISTS "HomeworkSubmission_reviewedAt_idx"
  ON "HomeworkSubmission" ("reviewedAt");

-- ===========================================================================
-- 2. TutorAvailabilityException — a one-off change to the weekly grid
-- ===========================================================================
--
-- `windowsOn()` in src/lib/tutor/availability.ts already implements the whole
-- algorithm: an "open" exception REPLACES the day's grid (an extra Saturday
-- session), a "closed" one CUTS a span out of it (a dentist appointment). It
-- is written and tested, and both of its callers pass no exceptions, because
-- there was nowhere to store one.
--
-- `TeachingHoliday` covers whole days off and stays the tool for that. This is
-- for the part of a day, and for the one-off day ON — which a holiday cannot
-- express at all.

CREATE TABLE IF NOT EXISTS "TutorAvailabilityException" (
    "id"        TEXT NOT NULL,
    "tutorId"   TEXT NOT NULL,
    -- A calendar date in the tutor's own timezone. DATE, not a timestamp: an
    -- exception for "Saturday the 14th" must not slide to Friday because the
    -- server is in UTC.
    "date"      DATE NOT NULL,
    -- "open" | "closed"
    "kind"      TEXT NOT NULL,
    -- "HH:MM". Both null on a "closed" row means the whole day.
    "startTime" TEXT,
    "endTime"   TEXT,
    "timezone"  TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "note"      TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TutorAvailabilityException_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TutorAvailabilityException_kind_check" CHECK ("kind" IN ('open', 'closed')),
    -- An "open" exception with no hours opens nothing, and would silently
    -- replace the day's real grid with an empty one.
    CONSTRAINT "TutorAvailabilityException_open_needs_hours"
        CHECK ("kind" <> 'open' OR ("startTime" IS NOT NULL AND "endTime" IS NOT NULL)),
    -- Both times or neither.
    CONSTRAINT "TutorAvailabilityException_times_paired"
        CHECK (("startTime" IS NULL) = ("endTime" IS NULL)),
    CONSTRAINT "TutorAvailabilityException_time_format"
        CHECK (("startTime" IS NULL OR "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
           AND ("endTime"   IS NULL OR "endTime"   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')),
    -- Zero-padded HH:MM compares correctly as text.
    CONSTRAINT "TutorAvailabilityException_order"
        CHECK ("startTime" IS NULL OR "startTime" < "endTime"),
    CONSTRAINT "TutorAvailabilityException_tutorId_fkey" FOREIGN KEY ("tutorId")
        REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- The only query: this tutor, this date range.
CREATE INDEX IF NOT EXISTS "TutorAvailabilityException_tutorId_date_idx"
  ON "TutorAvailabilityException" ("tutorId", "date");
