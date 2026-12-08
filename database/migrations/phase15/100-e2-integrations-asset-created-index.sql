-- Phase 15, lane e2-integrations: the index behind the media library's paging
-- (gap 92, adminplan §9 "cursor pagination above 5,000 rows").
--
-- src/app/admin/_lib/media-admin.ts orders by ("createdAt" DESC, "id" DESC)
-- and, past 5,000 rows, pages with WHERE ("createdAt", "id") < (cursor). With
-- no index on either column every page was a scan and sort of the whole
-- table; with this one it is an index walk of one page.
--
-- Mirrored in schema.prisma as @@index([createdAt, id]) on Asset, so the
-- name is Prisma's default and a later `prisma migrate diff` is empty.
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified name: it lands
-- in the connection's schema (ibgram_app). Not CONCURRENTLY: migrate-all runs
-- each file in a transaction; Asset is thousands of rows, so the write lock
-- while it builds is a moment.

CREATE INDEX IF NOT EXISTS "Asset_createdAt_id_idx" ON "Asset" ("createdAt", "id");
