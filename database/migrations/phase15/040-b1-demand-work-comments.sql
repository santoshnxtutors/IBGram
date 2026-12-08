-- Phase 15, lane b1-demand: comments and proof on a work item (gap 38).
--
--   WorkComment  one line of discussion on a WorkItem, optionally carrying one
--                proof file. The file itself lives in storage/private under
--                work-proof/<workItemId>/ and is read only through
--                /admin/api/documents/<key>, which needs a capability and logs
--                the view; this row holds the key, never the bytes.
--
-- Additive and safe to run twice: IF NOT EXISTS everywhere, foreign keys
-- guarded by a DO block. Unqualified names: they land in the connection's
-- schema (ibgram_app). Not CONCURRENTLY: migrate-all runs each file in a
-- transaction. Names match `prisma migrate diff` for the schema.

CREATE TABLE IF NOT EXISTS "WorkComment" (
    "id" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorLabel" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "attachmentKey" TEXT,
    "attachmentName" TEXT,
    "attachmentType" TEXT,
    "attachmentSize" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkComment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WorkComment_workItemId_createdAt_idx" ON "WorkComment"("workItemId", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkComment_authorId_idx" ON "WorkComment"("authorId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'WorkComment_workItemId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "WorkComment" ADD CONSTRAINT "WorkComment_workItemId_fkey"
      FOREIGN KEY ("workItemId") REFERENCES "WorkItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'WorkComment_authorId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "WorkComment" ADD CONSTRAINT "WorkComment_authorId_fkey"
      FOREIGN KEY ("authorId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
