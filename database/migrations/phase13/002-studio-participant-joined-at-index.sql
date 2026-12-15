-- Phase 13: the last week's seats, across every room.
--
-- The platform console's room-health panel (src/lib/studio/health.ts) asks
-- four questions of every seat joined in the last seven days: the connection
-- grades, the relayed share, the average packet loss and how many lines were
-- lossy. None of them names a room or a person, and every index here starts
-- with one -- (roomId, userId), (userId, joinedAt), (roomId, invisible) -- so
-- each question read the whole table.
--
-- Named exactly as Prisma names `@@index([joinedAt])` on StudioParticipant, so
-- `prisma db push` sees this index as the schema's own and leaves it alone.
--
-- Additive, and safe to run twice. Not CONCURRENTLY: migrate-all runs every
-- file inside a transaction, where Postgres refuses that keyword. Joining a
-- class writes to this table, so a join waits while the index builds, which is
-- brief while the table is small. If it is ever large, run the statement by
-- hand at psql with CONCURRENTLY first; this file is then a no-op.
--
-- lock_timeout: wait at most 10 s for the table lock instead of queueing every
-- join behind a long-running transaction; a timeout fails the file, which can
-- simply be run again.

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS "StudioParticipant_joinedAt_idx"
  ON "StudioParticipant" ("joinedAt");
