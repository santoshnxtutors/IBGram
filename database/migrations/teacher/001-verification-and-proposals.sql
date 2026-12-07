-- Teacher T1/T2: verification duty, bank details on file, and work supply.
--
-- Additive only. Two new tables, two new columns, their indexes. Nothing is
-- renamed, retyped or removed, so every earlier phase is unaffected.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/teacher/001-verification-and-proposals.sql --dry-run
--
-- DO NOT APPLY THIS. `DATABASE_URL` is the live production database and the
-- founder applies migrations. The rehearsal above is read-only.
--
-- Safe to run twice: every statement carries IF NOT EXISTS. The foreign keys
-- are declared INSIDE each CREATE TABLE and so are covered by it, because
-- ADD CONSTRAINT has no IF NOT EXISTS of its own and the DO block that would
-- emulate one cannot be used here -- apply-migration.mjs splits the file on a
-- semicolon at end of line, which shreds a function body.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.
--
-- Until it is applied, the four rule modules in src/lib/tutor still work --
-- they are pure and take their data as arguments -- and any loader reading
-- these tables must catch Prisma's P2021 BY CODE and render "the migration has
-- not run" rather than a 500. The Prisma models land with the surfaces that
-- use them, not here: generating a client for tables production does not have
-- would turn every one of those reads into an error before anyone could.


-- AlterTable: duty.
--
-- "I am taking new students" / "I am full", and it is NOT `Tutor.status` and
-- NOT the hidden flag. Those three fail differently and conflating them is a
-- real cost to the tutor:
--
--   status = paused   -- they are off the public site entirely
--   hidden            -- the profile is not indexed
--   acceptingStudents -- in good standing, still teaching, simply full
--
-- A full tutor who had to pause themselves would vanish from search for the
-- fortnight their timetable is booked, and would come back with their ranking
-- rebuilding from nothing. So routing gets its own flag.
--
-- Defaults to true: every existing tutor is taking students today, and a
-- default of false would silently empty every feed on the morning this runs.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "acceptingStudents" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable: bank details are on file.
--
-- A timestamp, not the details. The details are collected, encrypted and never
-- displayed again (T1), and whatever holds them is not something the
-- verification checklist should have to read: the checklist only ever asks
-- "has this been done", and answering that from a column containing an account
-- number means every page that renders the checklist has pulled an account
-- number into memory to look at whether it is null.
--
-- So the fact lives here, in a column that is safe to read anywhere, and
-- `resolveVerification` is handed a boolean. NULL means not yet.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "bankDetailsAddedAt" TIMESTAMP(3);


-- CreateTable: a family's open ask, before any tutor is attached.
--
-- "DemoRequest" cannot be this. It carries a `tutorId` and is therefore an ask
-- OF one tutor; T2 needs the ask itself, visible to every tutor who matches,
-- which is a different row with a different lifetime. "Lead" cannot be this
-- either: it is the staff desk's ownership record over four intake tables, it
-- has no mode, grade or budget, and it belongs to an operator rather than to
-- the family.
--
-- The matching facets (subject, curriculum, city, mode) are columns rather
-- than a JSON blob because every one of them is a WHERE clause on the tutor's
-- feed, which is the most-run query in the dashboard.
--
-- ## The PII is here and the masking is not
--
-- `studentId` points at the account; the name, email and phone are read from
-- there. This table deliberately holds no copy of them. The masked/unmasked
-- split that `src/lib/tutor/request-matching.ts` enforces in the type system
-- only holds if there is one place those values come from -- a denormalised
-- `studentPhone` column here would be a second one, and the first query that
-- selected it would hand a phone number to a feed that is supposed to mask it.
--
-- `budgetBand` is TEXT, not a Decimal, and is never summed. It is a band the
-- family chose from a list ("1500-2000"); storing it as money would invite
-- arithmetic on a figure nobody has agreed to pay.
CREATE TABLE IF NOT EXISTS "StudentRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,

    "subjectName" TEXT NOT NULL,
    "subjectSlug" TEXT NOT NULL,
    "curriculum" TEXT NOT NULL,
    "grade" TEXT NOT NULL,

    "citySlug" TEXT,
    "cityName" TEXT,
    -- The locality. Safe to show a tutor before acceptance: it is not the address.
    "areaName" TEXT,

    "mode" TEXT NOT NULL DEFAULT 'online',
    "urgency" TEXT NOT NULL DEFAULT 'flexible',
    "budgetBand" TEXT,
    "notes" TEXT,

    -- open | matched | closed | expired. Only `open` reaches a tutor's feed.
    "status" TEXT NOT NULL DEFAULT 'open',
    "closedAt" TIMESTAMP(3),
    "closeReason" TEXT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentRequest_pkey" PRIMARY KEY ("id"),

    CONSTRAINT "StudentRequest_mode_check"
        CHECK ("mode" IN ('online', 'home', 'hybrid')),

    CONSTRAINT "StudentRequest_urgency_check"
        CHECK ("urgency" IN ('immediate', 'this-week', 'flexible')),

    CONSTRAINT "StudentRequest_status_check"
        CHECK ("status" IN ('open', 'matched', 'closed', 'expired')),

    -- CASCADE: an account that is gone cannot be matched to, and an orphaned
    -- open request would sit in every matching tutor's feed forever with
    -- nobody on the other end of it.
    CONSTRAINT "StudentRequest_studentId_fkey"
        FOREIGN KEY ("studentId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

-- The feed query: open requests in a subject, newest band first. Leading with
-- `status` because it eliminates the most rows -- a request is open for days
-- and closed for years.
CREATE INDEX IF NOT EXISTS "StudentRequest_status_subjectSlug_createdAt_idx"
  ON "StudentRequest"("status", "subjectSlug", "createdAt");

CREATE INDEX IF NOT EXISTS "StudentRequest_status_citySlug_idx"
  ON "StudentRequest"("status", "citySlug");

CREATE INDEX IF NOT EXISTS "StudentRequest_studentId_createdAt_idx"
  ON "StudentRequest"("studentId", "createdAt");


-- CreateTable: a tutor's pitch for one request.
--
-- ## Why the decline reason is a column and not a note
--
-- Visible decline reasons are how a tutor improves their pitch, and they are
-- the only feedback this flow produces. Left in a free-text note they are
-- unreadable in aggregate; left out entirely, the proposals screen says "no"
-- seven times and teaches nothing.
--
-- ## Why there is a partial unique index and not a plain one
--
-- `src/lib/tutor/proposal-state.ts` refuses a second proposal from the same
-- tutor to the same request once one has been declined or is still live. That
-- check reads rows the caller handed it, so two requests racing each other can
-- both pass it. The index below is the same rule stated where it cannot race:
-- one proposal per tutor per request UNLESS the earlier one was withdrawn or
-- expired, which are the two endings nobody said no to and which may be sent
-- again.
--
-- A plain unique on (tutorId, requestId) would forbid that legitimate re-send;
-- no unique at all would let a double submit create two live proposals for one
-- family.
CREATE TABLE IF NOT EXISTS "TutorProposal" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "tutorId" TEXT NOT NULL,

    "pitch" TEXT NOT NULL,
    -- The proposed hourly rate. Decimal(12,2) to match every other money
    -- column here: a rate that arrives as a float arrives already wrong, and
    -- this figure ends up on an invoice.
    "rate" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    -- The two or three offered times, as an array of instants.
    "slots" TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMP(3)[],

    -- sent | viewed | replied | booked | declined | withdrawn | expired.
    -- Movement is one-way and is enforced in proposal-state.ts; the CHECK here
    -- only keeps the column honest about which values exist.
    "state" TEXT NOT NULL DEFAULT 'sent',
    "declineReason" TEXT,

    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "viewedAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TutorProposal_pkey" PRIMARY KEY ("id"),

    CONSTRAINT "TutorProposal_state_check"
        CHECK ("state" IN ('sent', 'viewed', 'replied', 'booked', 'declined', 'withdrawn', 'expired')),

    -- A decline with no reason is the one state this table will not hold.
    CONSTRAINT "TutorProposal_decline_reason_check"
        CHECK ("state" <> 'declined' OR length(btrim(coalesce("declineReason", ''))) > 0),

    CONSTRAINT "TutorProposal_requestId_fkey"
        FOREIGN KEY ("requestId") REFERENCES "StudentRequest"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "TutorProposal_tutorId_fkey"
        FOREIGN KEY ("tutorId") REFERENCES "Tutor"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

-- One live-or-answered proposal per tutor per request. See the note above.
CREATE UNIQUE INDEX IF NOT EXISTS "TutorProposal_tutorId_requestId_open_key"
  ON "TutorProposal"("tutorId", "requestId")
  WHERE "state" NOT IN ('withdrawn', 'expired');

-- The tutor's own "proposals sent" screen.
CREATE INDEX IF NOT EXISTS "TutorProposal_tutorId_state_sentAt_idx"
  ON "TutorProposal"("tutorId", "state", "sentAt");

-- The family's side: every proposal for one request.
CREATE INDEX IF NOT EXISTS "TutorProposal_requestId_state_idx"
  ON "TutorProposal"("requestId", "state");
