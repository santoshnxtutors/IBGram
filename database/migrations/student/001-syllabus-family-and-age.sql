-- Student module: the four things the tested logic needs and the schema lacked.
--
-- Additive only. Two new tables, two new columns, no data touched.
--
-- Each of these has working, tested logic in src/lib/student/ that currently
-- cannot be reached because the row it reads does not exist. None of them was
-- stubbed or faked: every one degrades honestly today ("Not graded yet", "no
-- way to invite a parent"), which is why they were safe to leave — and why
-- they are cheap to finish now.

-- ===========================================================================
-- 1. SyllabusTopic — the denominator the attainment band cannot be drawn
--    without.
--
-- `attainmentBands()` in src/lib/student/week.ts returns a band only for
-- subjects where BOTH halves are real: enough rated lesson notes, AND a
-- syllabus to measure coverage against. With no topics anywhere it returns an
-- empty array for every student, so §4.5 — which the plan calls the signature
-- row of the student dashboard — renders for nobody.
--
-- "Band 5, 14 of 0 topics" is not a softer version of the truth. It is a
-- different claim, which is why the function refuses rather than guesses.
--
-- ## Why a flat table and not a tree
--
-- The matching is done on NAME, because that is what a tutor types on a lesson
-- note — they do not pick from a dropdown of syllabus ids mid-lesson. `unit`
-- is carried for display order only. A normalised Subject -> Unit -> Topic
-- hierarchy would be more correct and would match nothing, because the join
-- key would be an id the notes do not carry.
--
-- `subjectSlug` exists so the lookup is one indexed equality rather than a
-- normalise-every-row scan; `subjectName` is kept for display.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS "SyllabusTopic" (
    "id"          TEXT NOT NULL,
    "curriculum"  TEXT NOT NULL,
    "subjectName" TEXT NOT NULL,
    "subjectSlug" TEXT NOT NULL,
    "topic"       TEXT NOT NULL,
    -- The paper or unit it belongs to, for grouping a syllabus list.
    "unit"        TEXT,
    "position"    INTEGER NOT NULL DEFAULT 0,
    -- A retired topic stops counting towards the denominator without losing
    -- the notes already written against it.
    "active"      BOOLEAN NOT NULL DEFAULT true,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyllabusTopic_pkey" PRIMARY KEY ("id")
);

-- One topic per subject per curriculum. Two rows for "Kinematics" in Physics HL
-- would inflate the denominator and quietly lower every student's coverage.
CREATE UNIQUE INDEX IF NOT EXISTS "SyllabusTopic_curriculum_subjectSlug_topic_key"
  ON "SyllabusTopic" ("curriculum", "subjectSlug", "topic");

-- The only query the loader runs: this student's subjects, in syllabus order.
CREATE INDEX IF NOT EXISTS "SyllabusTopic_curriculum_subjectSlug_position_idx"
  ON "SyllabusTopic" ("curriculum", "subjectSlug", "position");

-- ===========================================================================
-- 2. ParentInvite — the way into the parent portal.
--
-- §3 of the student plan says the bar for the whole module is the parent
-- portal. `Family`, `FamilyMember` and `ConsentRecord` all exist; the invite
-- did not, so a parent had no way in at all.
--
-- The state machine is already written and tested in src/lib/student/family.ts
-- against exactly this shape. This table is that type, persisted.
--
-- ## The token is the credential
--
-- §S6 asks for "a passwordless family link for a parent who will not create an
-- account". That makes the token itself the credential, which is why it is
-- UNIQUE, why `expiresAt` is NOT NULL, and why both `acceptedAt` and
-- `revokedAt` exist as separate columns: an accepted invite and a revoked one
-- are different states, and collapsing them into a single `status` loses the
-- ability to say "this link was used, and then access was withdrawn".
--
-- `to` is stored normalised (see normaliseRecipient()) so the comparison on
-- accept is not a bet on how somebody typed their own address.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS "ParentInvite" (
    "id"              TEXT NOT NULL,
    "token"           TEXT NOT NULL,
    "familyId"        TEXT NOT NULL,
    "studentId"       TEXT NOT NULL,
    "invitedByUserId" TEXT NOT NULL,
    -- "email" | "phone"
    "channel"         TEXT NOT NULL,
    "to"              TEXT NOT NULL,
    -- Only optional scopes granted true are stored. A stored `money: false`
    -- would be a lie a settings screen could render.
    "permissions"     JSONB NOT NULL DEFAULT '{}'::jsonb,
    "expiresAt"       TIMESTAMP(3) NOT NULL,
    "acceptedAt"      TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "revokedAt"       TIMESTAMP(3),
    "revokedReason"   TEXT,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ParentInvite_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ParentInvite_channel_check"
        CHECK ("channel" IN ('email', 'phone')),
    CONSTRAINT "ParentInvite_familyId_fkey"
        FOREIGN KEY ("familyId") REFERENCES "Family"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ParentInvite_studentId_fkey"
        FOREIGN KEY ("studentId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ParentInvite_invitedByUserId_fkey"
        FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ParentInvite_acceptedByUserId_fkey"
        FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

-- The lookup every accept does, and the reason a token cannot be guessed twice.
CREATE UNIQUE INDEX IF NOT EXISTS "ParentInvite_token_key"
  ON "ParentInvite" ("token");

-- "the invites I have sent", on the student's family screen.
CREATE INDEX IF NOT EXISTS "ParentInvite_studentId_createdAt_idx"
  ON "ParentInvite" ("studentId", "createdAt");

-- The expiry sweep, and "is there already a live invite to this address".
CREATE INDEX IF NOT EXISTS "ParentInvite_expiresAt_acceptedAt_idx"
  ON "ParentInvite" ("expiresAt", "acceptedAt");

-- ===========================================================================
-- 3. FamilyMember.permissions — so a parent's scope is a stored fact.
--
-- `parentScope()` takes the permission map as an ARGUMENT because nothing
-- persisted it, so every parent silently received the default scope and a
-- narrower grant was impossible to express. The invite above carries the
-- permissions it was sent with; accepting copies them here, which is what
-- makes them durable and editable afterwards.
--
-- Nullable, and null means "the default scope" — distinct from `{}`, which
-- means "explicitly granted nothing optional".
-- ===========================================================================

ALTER TABLE "FamilyMember"
  ADD COLUMN IF NOT EXISTS "permissions" JSONB;

-- ===========================================================================
-- 4. StudentProfile.dateOfBirth — so the consent gate can answer its question.
--
-- `minorConsentGate()` in src/lib/student/privacy.ts returns `age-unknown` for
-- every account, because nothing anywhere records a date of birth. Under DPDP
-- the dangerous failure is treating an unknown age as an adult, which the gate
-- deliberately refuses to do — so today it asks, every time, for everybody.
--
-- On StudentProfile rather than User: `User` is also tutors and staff, and a
-- date of birth for a staff account is personal data collected for no stated
-- purpose. Collect it where it is needed and nowhere else.
-- ===========================================================================

ALTER TABLE "StudentProfile"
  ADD COLUMN IF NOT EXISTS "dateOfBirth" DATE;
