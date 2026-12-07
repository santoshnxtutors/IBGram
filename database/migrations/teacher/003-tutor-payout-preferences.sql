-- Teacher T4: how a tutor wants to be paid.
--
-- Additive only. Three nullable columns on "Tutor" and nothing else: no table
-- is created, renamed, retyped or dropped, so every earlier phase is
-- unaffected and the rollback is to stop reading them.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/teacher/003-tutor-payout-preferences.sql --dry-run
--
-- DO NOT APPLY THIS. `DATABASE_URL` is the live production database and the
-- founder applies migrations. The rehearsal above is read-only.
--
-- Safe to run twice and in any order relative to 001 and 002: every statement
-- carries IF NOT EXISTS and this file shares no column with either of them.
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.
--
-- Until it is applied, /tutor/payouts renders the statements and shows
-- "Payout preferences is not switched on yet" in place of the form:
-- `loadPreferences` catches 42703 BY CODE and returns `not-migrated`. The
-- columns are deliberately NOT added to schema.prisma until this has run --
-- generating a client that selects columns production does not have would turn
-- every read of a Tutor row into an error, on every tutor page, not just this
-- one. That is why the loader and the writer use $queryRaw / $executeRaw.
--
-- WHAT IS NOT HERE, AND WHY
--
--   * No bank account columns. 002-tutor-bank-account.sql already creates
--     "TutorBankAccount" -- account holder, IFSC, bank name and a mask in the
--     clear, the number itself under AES-256-GCM -- and /tutor/settings
--     collects it. A second place to type an account number is a second place
--     to get it wrong, and a plaintext copy beside an encrypted one defeats
--     the encryption entirely. /tutor/payouts shows the mask from that table
--     and links to where it is edited.
--
--   * No "payoutFrequency". The payout run is monthly, on the day
--     PAYOUT_DAY_OF_MONTH names in src/app/(dashboard)/tutor/_lib/pay-strip.ts,
--     and nothing reads a per-tutor cadence. A dropdown that cannot change
--     when somebody is paid is worse than no dropdown: it is a promise the
--     system has no way of keeping. The surface states the real schedule
--     instead. Add the column with the code that honours it.


-- AlterTable: which way the tutor would rather be paid.
--
-- "bank" | "upi", matching the values "Payout".method already takes, so a
-- preference and a completed payout describe the same thing in the same
-- words. "manual" is deliberately not offered to a tutor: it is what
-- operations records when they paid somebody by some other route, not
-- something anybody asks for.
--
-- Defaults to 'bank', which is what every existing payout has used.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "payoutMethod" TEXT NOT NULL DEFAULT 'bank';

-- AlterTable: the UPI id to pay to, when that is the method.
--
-- In the clear, and correctly so: a UPI id is handed out in order to be paid
-- to. It is not an account number and does not belong in the encrypted table.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "payoutUpiId" TEXT;

-- AlterTable: the minimum a payout has to reach before it is worth making.
--
-- DECIMAL(12,2), matching every other money column in this schema. NEVER
-- DOUBLE PRECISION: in IEEE-754 0.1 + 0.2 is 0.30000000000000004, and a
-- threshold that disagrees with the amount it is compared against is a tutor
-- not being paid in a month they should have been.
--
-- NULL means no minimum -- pay whatever is owed, however small -- which is a
-- different statement from 0.00 and is the default every existing tutor keeps.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "payoutMinimum" DECIMAL(12,2);
