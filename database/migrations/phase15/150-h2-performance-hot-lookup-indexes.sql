-- Phase 15, lane h2-performance: indexes for the hot audit, activity, event
-- and page-list lookups (gaps 91, 147, 148; adminplan §9).
--
--   AuditLog (entityType, entityId, createdAt)
--       One record's history, newest first: the tutor and student 360 pages,
--       the inspector, account-control and the tutor's own visibility route
--       all ask `entityType = ? AND entityId = ? ORDER BY createdAt DESC`.
--       The old single-column (entityType) index matched every row of a type.
--   AuditLog (entityId)
--       The student 360 audit trail asks `entityId IN (...)` with no type.
--   ActivityLog (entityId, createdAt)
--       The 360 pages' "who looked at this" panels: `entityId IN (...)`,
--       newest first. ActivityLog had no entityId index at all.
--   EventLog (actorId, type, createdAt)
--       The student schedule's homework ticks: `actorId = ? AND type IN (...)`,
--       newest first. Without it the query read every student's events.
--   GeneratedPage (status, pageType, updatedAt)
--       The plan's page-list index: filter by status and type, newest first.
--
-- Mirrored in database/prisma/schema.prisma under Prisma's default names, so
-- `prisma db push` finds them already there and leaves them alone. The
-- single-column indexes these make redundant are dropped in
-- 156-h2-performance-drop-redundant-indexes.sql, after this file.
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified names: they land
-- in the connection's schema (ibgram_app). Not CONCURRENTLY: migrate-all runs
-- each file in a transaction, and a plain CREATE INDEX blocks writes to its
-- table (not reads) while it builds. To avoid even that on a large ActivityLog,
-- run each statement by hand first with CONCURRENTLY added, outside a
-- transaction; this file and db push then find the index and do nothing.
--
-- lock_timeout: wait at most 10 s for the table lock instead of queueing every
-- later query behind a long-running transaction; a timeout fails the file,
-- which can simply be run again.

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS "AuditLog_entityType_entityId_createdAt_idx"
  ON "AuditLog" ("entityType", "entityId", "createdAt");

CREATE INDEX IF NOT EXISTS "AuditLog_entityId_idx"
  ON "AuditLog" ("entityId");

CREATE INDEX IF NOT EXISTS "ActivityLog_entityId_createdAt_idx"
  ON "ActivityLog" ("entityId", "createdAt");

CREATE INDEX IF NOT EXISTS "EventLog_actorId_type_createdAt_idx"
  ON "EventLog" ("actorId", "type", "createdAt");

CREATE INDEX IF NOT EXISTS "GeneratedPage_status_pageType_updatedAt_idx"
  ON "GeneratedPage" ("status", "pageType", "updatedAt");
