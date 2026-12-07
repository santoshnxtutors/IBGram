-- Teacher T1: where a tutor's bank details live.
--
-- Additive only. One new table, its index, and a re-assertion of the column
-- 001 adds. Nothing is renamed, retyped or removed.
--
-- Rehearse with:
--   node scripts/apply-migration.mjs database/migrations/teacher/002-tutor-bank-account.sql --dry-run
--
-- DO NOT APPLY THIS. `DATABASE_URL` is the live production database and the
-- founder applies migrations. The rehearsal above is read-only.
--
-- Safe to run twice, and safe to run BEFORE OR AFTER 001: the one column the
-- two files share is declared IF NOT EXISTS in both, so neither ordering
-- half-builds anything. Statements are unqualified because the search_path of
-- this database is `ibgram_app`, not `public`.
--
-- Until it is applied, the bank-details card renders the "migration has not
-- run" state: `src/app/(dashboard)/tutor/_lib/t1-actions.ts` catches the
-- missing relation BY SQLSTATE (42P01), never by message text.


-- AlterTable: the FACT that details are on file, not the details.
--
-- Also declared in 001. Repeated here so either file can land first. It is a
-- timestamp rather than a join, because the verification checklist's only
-- question is "has this been done" — and answering that by reading the table
-- below would mean every page that renders the checklist had pulled an
-- encrypted account number into memory to look at whether it was null.
ALTER TABLE "Tutor"
  ADD COLUMN IF NOT EXISTS "bankDetailsAddedAt" TIMESTAMP(3);


-- CreateTable: the account itself.
--
-- ## What is in the clear, and why
--
-- `accountName`, `ifsc` and `bankName` are NOT secrets. An IFSC is a branch
-- identifier the RBI publishes; the account holder's name is the tutor's own
-- name, already on their public profile. All three have to be readable to
-- route a transfer and to let the tutor recognise their own account
-- afterwards, and encrypting them would buy nothing while making the payout
-- desk's export a decryption job.
--
-- `accountMask` is the only form of the number that is ever rendered again:
-- the last two or four digits behind bullets, computed once on save. It exists
-- so that showing the tutor their confirmation NEVER requires a decrypt — the
-- settings page, the checklist and the payout list all read this column, and
-- none of them can leak what they never hold.
--
-- `secret` is the account number under AES-256-GCM, stored as
-- `v1:<iv>:<tag>:<ciphertext>`, all base64. GCM rather than CBC because it
-- authenticates: a ciphertext someone edited fails to decrypt instead of
-- decrypting to a DIFFERENT account number, which is the one failure mode
-- that would quietly pay a stranger. The `v1` prefix is what makes a key
-- rotation tractable later.
--
-- The key is NOT in this database. It is `BANK_DETAILS_KEY` in the
-- environment, so a copy of the database — a backup, a staging restore, a
-- stolen dump — is not a copy of anyone's account number.
--
-- ## One per tutor
--
-- A unique index, not a history. "Encrypted, never displayed again" and a
-- table of every account the tutor has ever typed are contradictory: the
-- second is a pile of plaintext-equivalents waiting for one key compromise.
-- Changing details REPLACES the row. Who changed them and when is the audit
-- log's job, and the audit log holds the mask, never the number.
CREATE TABLE IF NOT EXISTS "TutorBankAccount" (
    "id"          TEXT NOT NULL,
    "tutorId"     TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "accountMask" TEXT NOT NULL,
    "ifsc"        TEXT NOT NULL,
    "bankName"    TEXT,
    "secret"      TEXT NOT NULL,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TutorBankAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TutorBankAccount_tutorId_fkey" FOREIGN KEY ("tutorId")
        REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One account per tutor. Declared as an index rather than a table constraint
-- so it carries IF NOT EXISTS: ADD CONSTRAINT has none, and the DO block that
-- would emulate one is shredded by apply-migration.mjs's semicolon split.
CREATE UNIQUE INDEX IF NOT EXISTS "TutorBankAccount_tutorId_key"
    ON "TutorBankAccount"("tutorId");
