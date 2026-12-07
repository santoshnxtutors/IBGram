-- Let a student be erased without destroying their packages.
--
-- `TuitionPackage.studentId` was NOT NULL with ON DELETE CASCADE, while
-- `Payment.studentId` and `Invoice.studentId` are nullable with ON DELETE SET
-- NULL. So deleting a student kept their payments and their invoices and
-- DELETED their packages -- the same money, surviving in two tables and
-- vanishing from the third.
--
-- That also broke the ledger. `LedgerEntry` rows carry
-- `refType = 'TuitionPackage'` and point at a package id for deferred-revenue
-- recognition; the payout run reads exactly those rows to decide what a tutor
-- has earned. Cascading the package away left those entries referring to an
-- object that no longer existed, against the phase's own rule that every rupee
-- traces to a student, tutor, package and ledger entry.
--
-- Safe to run: `TuitionPackage` holds 0 rows, so nothing is rewritten and the
-- NOT NULL drop cannot fail on existing data. Widening a column to nullable
-- loses nothing either way -- no value is altered and no row is removed.
--
-- Idempotent: the constraint is dropped IF EXISTS and the column drop is a
-- no-op when already nullable, so a re-run changes nothing.

-- The constraint name Prisma generates for this relation.
ALTER TABLE "TuitionPackage"
  DROP CONSTRAINT IF EXISTS "TuitionPackage_studentId_fkey";

ALTER TABLE "TuitionPackage"
  ALTER COLUMN "studentId" DROP NOT NULL;

ALTER TABLE "TuitionPackage"
  ADD CONSTRAINT "TuitionPackage_studentId_fkey"
  FOREIGN KEY ("studentId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
