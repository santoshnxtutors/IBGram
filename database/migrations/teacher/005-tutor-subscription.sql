-- Teacher: the tutor subscription (IBGram Teacher Pro).
--
-- Additive only. One new table and its indexes. Nothing is renamed, retyped
-- or removed.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/teacher/005-tutor-subscription.sql --dry-run
--
-- DO NOT APPLY THIS. `DATABASE_URL` is the live production database and the
-- founder applies migrations. The rehearsal above is read-only.
--
-- Safe to run twice. Statements are unqualified because the search_path of
-- this database is `ibgram_app`, not `public`.
--
-- Until it is applied, every tutor reads as FREE and nothing is gated: the
-- entitlement loader catches the missing relation BY SQLSTATE (42P01 / Prisma
-- P2021) and returns the free plan. That failure direction is deliberate and
-- is the only safe one — see the note on `plan` below.


-- CreateTable: one row per tutor, or none.
--
-- ## Why absence means free
--
-- A tutor with no row is on the free plan. The alternative — every tutor
-- getting a row at signup — means the gate's answer depends on a backfill
-- having run, and a backfill that misses somebody locks a tutor out of their
-- own dashboard. Absence is the commonest state and it must be the cheapest
-- and the safest one.
--
-- The same reasoning sets the failure direction everywhere else: a database
-- error, an unmigrated table or an unreadable row all resolve to FREE, never
-- to PRO and never to an exception. A paid tutor briefly seeing the free tier
-- is a support ticket; a gate that throws takes down every page that renders
-- it, and a gate that fails open gives away licensed content.
CREATE TABLE IF NOT EXISTS "TutorSubscription" (
  "id"      TEXT NOT NULL,
  "tutorId" TEXT NOT NULL,

  -- "free" | "pro". Free rows exist only where somebody was downgraded and we
  -- want the history; a tutor who never subscribed has no row at all.
  "plan"    TEXT NOT NULL DEFAULT 'free',

  -- "active" | "past_due" | "cancelled" | "expired".
  --
  -- `past_due` is NOT a downgrade. A failed renewal on a card that expired
  -- must not take a tutor's past papers away in the middle of a lesson, so the
  -- entitlement stays until `currentPeriodEnd` passes and only then expires.
  "status"  TEXT NOT NULL DEFAULT 'active',

  -- "paid" | "earned" | "granted". How they got it, which is NOT the same
  -- question as what they have:
  --   paid    - they are being charged
  --   earned  - they taught enough last month that this month is free
  --   granted - operations gave it to them, with a reason
  -- Kept apart so "how many tutors actually pay us" is one query rather than
  -- an inference, and so cancelling a paid plan cannot silently revoke an
  -- earned one.
  "source"  TEXT NOT NULL DEFAULT 'paid',

  "currentPeriodStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Null means it does not expire - an operations grant with no end date.
  "currentPeriodEnd"   TIMESTAMP(3),

  -- Set when the tutor cancels. They keep what they paid for until the period
  -- ends; taking it away at the moment of cancellation is charging for time
  -- not served.
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "cancelledAt"       TIMESTAMP(3),
  "cancelReason"      TEXT,

  -- What they are charged, at the price agreed when they subscribed.
  --
  -- `Decimal`, never `Float`. The rule is absolute in this schema: in
  -- IEEE-754, 0.1 + 0.2 is 0.30000000000000004, and a subscription fee that
  -- disagrees with what was charged is a dispute.
  --
  -- Stored on the row rather than read from a constant, so a later price
  -- change does not silently re-price everybody who already subscribed.
  "priceAmount" DECIMAL(12,2),
  "currency"    TEXT NOT NULL DEFAULT 'INR',
  -- "half" | "year" | "triennial" - 6 months, 1 year, 3 years.
  "interval"    TEXT NOT NULL DEFAULT 'half',

  -- The gateway's own id, so a webhook can find this row. Nullable because an
  -- earned or granted plan never touches the gateway.
  "externalRef" TEXT,

  -- "YYYY-MM" — which month's teaching earned a free month. Set only when
  -- source = 'earned', and it is what stops the monthly job granting the same
  -- month twice.
  "earnedForMonth" TEXT,

  -- An operations grant always carries who and why. A comped plan with no
  -- stated reason is indistinguishable from a bug in the billing code.
  "grantedById" TEXT,
  "grantNote"   TEXT,

  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TutorSubscription_pkey" PRIMARY KEY ("id"),

  -- Declared inline rather than as a later ALTER: ADD CONSTRAINT carries no
  -- IF NOT EXISTS, and the DROP ... IF EXISTS that would make it re-runnable
  -- is refused by apply-migration.mjs's destructive guard. Inside
  -- CREATE TABLE IF NOT EXISTS the whole thing is covered.
  --
  -- CASCADE: a deleted tutor's subscription is not a historical fact worth
  -- keeping. The PAYMENTS are, and they live in `Payment`, which uses SET NULL.
  CONSTRAINT "TutorSubscription_tutorId_fkey" FOREIGN KEY ("tutorId")
      REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One subscription per tutor. Declared as a unique INDEX rather than a table
-- constraint so it carries IF NOT EXISTS, same device as 002.
--
-- One row, not a history: two active rows for one tutor is two answers to
-- "what may they see", and the gate would have to pick. Changes are an UPDATE
-- and the audit trail is `AuditLog`, which already records who changed what.
CREATE UNIQUE INDEX IF NOT EXISTS "TutorSubscription_tutorId_key"
  ON "TutorSubscription" ("tutorId");

-- "whose plan lapses next" — the expiry sweep's only query.
CREATE INDEX IF NOT EXISTS "TutorSubscription_status_currentPeriodEnd_idx"
  ON "TutorSubscription" ("status", "currentPeriodEnd");

-- The webhook's lookup: gateway id -> row.
CREATE INDEX IF NOT EXISTS "TutorSubscription_externalRef_idx"
  ON "TutorSubscription" ("externalRef");

-- "who already got this month free", so the monthly job is idempotent.
CREATE INDEX IF NOT EXISTS "TutorSubscription_source_earnedForMonth_idx"
  ON "TutorSubscription" ("source", "earnedForMonth");
