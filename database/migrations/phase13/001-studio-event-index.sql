-- Phase 13: one kind of event within one room, newest first.
--
-- The classroom's hot reads all ask the same shape of question -- "the
-- newest N events of these kinds in this room": the lobby's knocks and admits,
-- the breakout fold, the admission check in joinStudio, the board's latest
-- still, the IA/EE draft. The only indexes were (roomId, at) and (kind, at), so
-- each of those walked the room's whole timeline -- mostly board stills, chat
-- and saves -- to find the handful of rows it wanted.
--
-- Named exactly as Prisma names `@@index([roomId, kind, at])` on StudioEvent,
-- so `prisma db push` sees this index as the schema's own and leaves it alone.
--
-- Additive. Not CONCURRENTLY: migrate-all runs every file inside a
-- transaction, where Postgres refuses that keyword. StudioEvent is small, and
-- the build holds off writes to it for well under a second. If it is ever
-- large, run the statement by hand at psql with CONCURRENTLY first; this file
-- is then a no-op.
CREATE INDEX IF NOT EXISTS "StudioEvent_roomId_kind_at_idx"
  ON "StudioEvent" ("roomId", "kind", "at");
