-- Phase 11 — the Studio. See docs/adminplan.md §5.7.
--
-- Three new tables, one new nullable relation. Additive only: nothing is
-- dropped, nothing is retyped, no existing column changes. Phases 1-10 cannot
-- be affected by applying this.
--
-- Safe to run twice: every statement is IF NOT EXISTS.
--
-- Rehearse first, read the output, then apply:
--   node scripts/apply-migration.mjs database/migrations/phase11/001-studio.sql --dry-run
--   node scripts/apply-migration.mjs database/migrations/phase11/001-studio.sql
--   npx prisma generate --schema database/prisma/schema.prisma
--
-- `prisma generate` is not optional — without it the client does not know these
-- models and every query against them fails at runtime while typecheck passes,
-- because the types and the query engine are generated separately.

CREATE TABLE IF NOT EXISTS "StudioRoom" (
  "id"             TEXT PRIMARY KEY,
  "sessionId"      TEXT NOT NULL,
  "provider"       TEXT NOT NULL DEFAULT 'livekit',
  "providerRoomId" TEXT,
  -- scheduled | open | live | ended. `open` means the doors are unlocked;
  -- `live` means somebody is actually in it. A room nobody joined is a class
  -- that did not happen, and it looks identical to a healthy one without that
  -- distinction.
  "status"         TEXT NOT NULL DEFAULT 'scheduled',
  "openedAt"       TIMESTAMP(3),
  "startedAt"      TIMESTAMP(3),
  "endedAt"        TIMESTAMP(3),
  "boardDocId"     TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One room per class. Two rooms for one class is two places for a student to
-- sit alone wondering whether the tutor is coming.
CREATE UNIQUE INDEX IF NOT EXISTS "StudioRoom_sessionId_key" ON "StudioRoom" ("sessionId");
CREATE INDEX IF NOT EXISTS "StudioRoom_status_openedAt_idx" ON "StudioRoom" ("status", "openedAt");
CREATE INDEX IF NOT EXISTS "StudioRoom_providerRoomId_idx" ON "StudioRoom" ("providerRoomId");

CREATE TABLE IF NOT EXISTS "StudioParticipant" (
  "id"              TEXT PRIMARY KEY,
  "roomId"          TEXT NOT NULL,
  "userId"          TEXT NOT NULL,
  "role"            TEXT NOT NULL,
  -- An operations observer the room must not see. Invisible to the room,
  -- never invisible to the audit: every observed room writes an AccessLog row.
  "invisible"       BOOLEAN NOT NULL DEFAULT false,
  "joinedAt"        TIMESTAMP(3),
  "leftAt"          TIMESTAMP(3),
  -- A flaky connection that rejoins four times is ONE attendance, not four.
  "rejoinCount"     INTEGER NOT NULL DEFAULT 0,
  -- Reported, never scored against a tutor: it measures their ISP.
  "connectionGrade" TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS "StudioParticipant_roomId_userId_key"
  ON "StudioParticipant" ("roomId", "userId");
CREATE INDEX IF NOT EXISTS "StudioParticipant_userId_joinedAt_idx"
  ON "StudioParticipant" ("userId", "joinedAt");
CREATE INDEX IF NOT EXISTS "StudioParticipant_roomId_invisible_idx"
  ON "StudioParticipant" ("roomId", "invisible");

-- The append-only record of what happened in a room.
--
-- This is what replaces recording (§5.7.8). No video is kept, so this is the
-- only evidence a dispute can be answered from — "the tutor never showed",
-- "the student was abusive" — and it is what makes attendance evidence-based
-- rather than asserted. Kilobytes per class instead of gigabytes.
CREATE TABLE IF NOT EXISTS "StudioEvent" (
  "id"          TEXT PRIMARY KEY,
  "roomId"      TEXT NOT NULL,
  "actorUserId" TEXT,
  "kind"        TEXT NOT NULL,
  "payload"     JSONB NOT NULL DEFAULT '{}',
  "at"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "StudioEvent_roomId_at_idx" ON "StudioEvent" ("roomId", "at");
CREATE INDEX IF NOT EXISTS "StudioEvent_kind_at_idx" ON "StudioEvent" ("kind", "at");

-- Foreign keys last, so a partially-applied run leaves usable tables rather
-- than constraints pointing at nothing.
--
-- `StudioRoom -> TeachingSession` cascades: deleting a class takes its room
-- with it, because a room for a class that no longer exists is a room nobody
-- can reach or reason about.
--
-- `StudioParticipant -> User` cascades for the same reason the thread
-- participants do. Note the consequence, which bit Phase 7: deleting an
-- account removes their participant rows, so any count derived from them
-- changes retroactively. Attendance is derived from `StudioEvent`, which is
-- append-only and keeps `actorUserId` nullable precisely so the timeline
-- survives the account being deleted.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StudioRoom_sessionId_fkey') THEN
    ALTER TABLE "StudioRoom"
      ADD CONSTRAINT "StudioRoom_sessionId_fkey"
      FOREIGN KEY ("sessionId") REFERENCES "TeachingSession"("id") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StudioParticipant_roomId_fkey') THEN
    ALTER TABLE "StudioParticipant"
      ADD CONSTRAINT "StudioParticipant_roomId_fkey"
      FOREIGN KEY ("roomId") REFERENCES "StudioRoom"("id") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StudioParticipant_userId_fkey') THEN
    ALTER TABLE "StudioParticipant"
      ADD CONSTRAINT "StudioParticipant_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StudioEvent_roomId_fkey') THEN
    ALTER TABLE "StudioEvent"
      ADD CONSTRAINT "StudioEvent_roomId_fkey"
      FOREIGN KEY ("roomId") REFERENCES "StudioRoom"("id") ON DELETE CASCADE;
  END IF;
END $$;
