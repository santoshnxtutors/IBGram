-- Practice papers a student makes (ResSitting.questionIds) and "My list" (ResSaved).
-- Additive only, and safe to run twice. Run BEFORE the code that reads them is deployed.

BEGIN;

-- AlterTable
ALTER TABLE "ResSitting" ADD COLUMN IF NOT EXISTS "questionIds" JSONB;

-- CreateTable
CREATE TABLE IF NOT EXISTS "ResSaved" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "remindAt" TIMESTAMP(3),
    "remindedAt" TIMESTAMP(3),
    "smart" BOOLEAN NOT NULL DEFAULT false,
    "step" INTEGER NOT NULL DEFAULT 0,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResSaved_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ResSaved_remindAt_idx" ON "ResSaved"("remindAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ResSaved_userId_productId_kind_ref_key" ON "ResSaved"("userId", "productId", "kind", "ref");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "ResSaved" ADD CONSTRAINT "ResSaved_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "ResSaved" ADD CONSTRAINT "ResSaved_productId_fkey" FOREIGN KEY ("productId") REFERENCES "ResProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
