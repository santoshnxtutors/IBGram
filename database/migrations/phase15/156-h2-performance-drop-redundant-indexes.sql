-- Phase 15, lane h2-performance: drop indexes that duplicate another index
-- (gap 156). Every insert and every update of an indexed column writes each of
-- these a second time, and Session and RefreshToken are written on every login
-- and token refresh.
--
-- Only provable cases: an index whose column list is identical to a unique
-- index on the same table, or is the leading part of another index on it.
-- Postgres answers every lookup the dropped index answered from the other one.
--
--   Session_tokenHash_idx                 = Session_tokenHash_key (@unique)
--   RefreshToken_tokenHash_idx            = RefreshToken_tokenHash_key (@unique)
--   FxRate_currency_asOf_idx              = FxRate_currency_asOf_key (@@unique)
--   Conversation_studentId_idx            leading column of Conversation_studentId_tutorId_key (@@unique)
--   AuditLog_entityType_idx               leading column of AuditLog_entityType_entityId_createdAt_idx (file 150)
--   GeneratedPage_status_idx              leading column of GeneratedPage_status_pageType_updatedAt_idx (file 150)
--
-- The last two are dropped only once their replacement exists, so running this
-- file before 150 removes nothing a query needs.
--
-- Not dropped although redundant: DemoBooking_tutorId_idx, the leading column of
-- DemoBooking_tutorId_answeredAt_idx, which lane g2 adds in this same phase
-- (130-g2-...). Drop it in a later release, once that index is live.
--
-- The @@index lines are gone from database/prisma/schema.prisma too, so
-- `prisma db push` would drop the same indexes on the next deploy; this file
-- does it ahead of that and records it. Idempotent (IF EXISTS). DROP INDEX
-- needs a brief exclusive lock on the table: lock_timeout keeps it from
-- queueing logins behind a long transaction.

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS "Session_tokenHash_idx";
DROP INDEX IF EXISTS "RefreshToken_tokenHash_idx";
DROP INDEX IF EXISTS "FxRate_currency_asOf_idx";
DROP INDEX IF EXISTS "Conversation_studentId_idx";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
     WHERE schemaname = current_schema() AND indexname = 'AuditLog_entityType_entityId_createdAt_idx'
  ) THEN
    DROP INDEX IF EXISTS "AuditLog_entityType_idx";
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
     WHERE schemaname = current_schema() AND indexname = 'GeneratedPage_status_pageType_updatedAt_idx'
  ) THEN
    DROP INDEX IF EXISTS "GeneratedPage_status_idx";
  END IF;
END $$;
