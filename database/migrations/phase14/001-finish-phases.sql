-- Phase 14: the schema the remaining admin, student, teacher and Studio items need.
--
-- Additive. New nullable columns or columns with a default, five new tables,
-- their indexes and foreign keys. The one relaxation is Refund.requestedById
-- losing NOT NULL, so a student can raise a refund request themselves; a CHECK
-- keeps every refund attributed to somebody.
--
-- Safe to run twice: IF NOT EXISTS everywhere, and the constraints that have
-- no IF NOT EXISTS of their own are guarded by a DO block (migrate-all splits
-- on dollar-quoting correctly, as phase11/001 and student/002 rely on).
-- Unqualified names on purpose: they land in the connection's schema
-- (ibgram_app), exactly as Prisma's own migrations do.
--
-- Names, types and actions match `prisma migrate diff` output for the schema,
-- so a later diff against the live database is empty.
--
-- Not CONCURRENTLY: migrate-all runs each file in a transaction.

-- ===========================================================================
-- 1. Columns on existing tables
-- ===========================================================================

-- Item 3: the 30-day deletion window. Item 5: language preference.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "deletionRequestedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "deletionScheduledFor" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "preferredLanguage" TEXT NOT NULL DEFAULT 'en';
CREATE INDEX IF NOT EXISTS "User_deletionScheduledFor_idx" ON "User"("deletionScheduledFor");

-- Item 12: guardian email and consent on a minor's free demo.
ALTER TABLE "DemoBooking" ADD COLUMN IF NOT EXISTS "guardianConsentAt" TIMESTAMP(3);
ALTER TABLE "DemoBooking" ADD COLUMN IF NOT EXISTS "guardianEmail" TEXT;

-- Item 1: the single class a payment bought. Packages already link back
-- through "TuitionPackage"."paymentId".
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;
CREATE INDEX IF NOT EXISTS "Payment_sessionId_idx" ON "Payment"("sessionId");

-- Item 6: who caused a notification, for the bells.
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "actorName" TEXT;

-- Item 4: student-raised refund requests land in the same approvals queue.
ALTER TABLE "Refund" ADD COLUMN IF NOT EXISTS "requestedByUserId" TEXT;
ALTER TABLE "Refund" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'staff';
ALTER TABLE "Refund" ALTER COLUMN "requestedById" DROP NOT NULL;
CREATE INDEX IF NOT EXISTS "Refund_requestedByUserId_idx" ON "Refund"("requestedByUserId");

-- Item 2: which side cancelled (the reason stays in "cancellationNote").
-- Item 13: how late the tutor joined, for the payout review flag.
ALTER TABLE "TeachingSession" ADD COLUMN IF NOT EXISTS "cancelledBy" TEXT;
ALTER TABLE "TeachingSession" ADD COLUMN IF NOT EXISTS "lateStartMinutes" INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Payment_sessionId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "Payment" ADD CONSTRAINT "Payment_sessionId_fkey"
      FOREIGN KEY ("sessionId") REFERENCES "TeachingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Refund_requestedByUserId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "Refund" ADD CONSTRAINT "Refund_requestedByUserId_fkey"
      FOREIGN KEY ("requestedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- A refund nobody asked for is unauditable. Every existing row has
  -- requestedById set, so this validates instantly.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Refund_requester_check' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "Refund" ADD CONSTRAINT "Refund_requester_check"
      CHECK ("requestedById" IS NOT NULL OR "requestedByUserId" IS NOT NULL);
  END IF;
END $$;

-- ===========================================================================
-- 2. New tables
-- ===========================================================================

-- Item 7: a participant's Studio pre-flight, kept.
CREATE TABLE IF NOT EXISTS "StudioPreflight" (
    "id"        TEXT NOT NULL,
    "userId"    TEXT NOT NULL,
    "sessionId" TEXT,
    "results"   JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudioPreflight_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StudioPreflight_userId_fkey" FOREIGN KEY ("userId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudioPreflight_sessionId_fkey" FOREIGN KEY ("sessionId")
        REFERENCES "TeachingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "StudioPreflight_userId_createdAt_idx" ON "StudioPreflight"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "StudioPreflight_sessionId_idx" ON "StudioPreflight"("sessionId");

-- Item 8: IA/EE document between lessons, and its draft history.
CREATE TABLE IF NOT EXISTS "IaEeDocument" (
    "id"        TEXT NOT NULL,
    "tutorId"   TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "title"     TEXT NOT NULL,
    "body"      TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IaEeDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IaEeDocument_tutorId_fkey" FOREIGN KEY ("tutorId")
        REFERENCES "Tutor"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "IaEeDocument_studentId_fkey" FOREIGN KEY ("studentId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "IaEeDocument_tutorId_studentId_idx" ON "IaEeDocument"("tutorId", "studentId");
CREATE INDEX IF NOT EXISTS "IaEeDocument_studentId_updatedAt_idx" ON "IaEeDocument"("studentId", "updatedAt");

CREATE TABLE IF NOT EXISTS "IaEeRevision" (
    "id"           TEXT NOT NULL,
    "documentId"   TEXT NOT NULL,
    "body"         TEXT NOT NULL,
    "authorUserId" TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IaEeRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IaEeRevision_documentId_fkey" FOREIGN KEY ("documentId")
        REFERENCES "IaEeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "IaEeRevision_authorUserId_fkey" FOREIGN KEY ("authorUserId")
        REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "IaEeRevision_documentId_createdAt_idx" ON "IaEeRevision"("documentId", "createdAt");

-- Item 9: tutor-owned board templates that survive a room's erase.
CREATE TABLE IF NOT EXISTS "StudioTemplate" (
    "id"          TEXT NOT NULL,
    "tutorUserId" TEXT NOT NULL,
    "name"        TEXT NOT NULL,
    "content"     JSONB NOT NULL,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StudioTemplate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StudioTemplate_tutorUserId_fkey" FOREIGN KEY ("tutorUserId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "StudioTemplate_tutorUserId_updatedAt_idx" ON "StudioTemplate"("tutorUserId", "updatedAt");

-- Item 10: the merge log. No foreign keys: it must outlive either account.
CREATE TABLE IF NOT EXISTS "StudentMerge" (
    "id"           TEXT NOT NULL,
    "survivorId"   TEXT NOT NULL,
    "mergedId"     TEXT NOT NULL,
    "movedCounts"  JSONB NOT NULL,
    "actorStaffId" TEXT NOT NULL,
    "reason"       TEXT NOT NULL,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudentMerge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StudentMerge_survivorId_idx" ON "StudentMerge"("survivorId");
CREATE INDEX IF NOT EXISTS "StudentMerge_mergedId_idx" ON "StudentMerge"("mergedId");
CREATE INDEX IF NOT EXISTS "StudentMerge_createdAt_idx" ON "StudentMerge"("createdAt");
