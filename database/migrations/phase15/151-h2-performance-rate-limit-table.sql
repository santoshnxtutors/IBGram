-- Phase 15, lane h2-performance: one rate-limit budget across every Next.js
-- process (gap 150).
--
-- src/lib/rate-limit.ts `sharedLimit` counts attempts here, one row per
-- "<bucket>:<key>" (bucket = call site, key = client IP or account), with one
-- upsert per attempt. Until this table exists it falls back to the in-memory
-- counter, so the limit holds per process exactly as before.
--
-- UNLOGGED: a counter is worth nothing after a crash, so it skips the WAL and
-- costs far less per write. Postgres empties an unlogged table after a crash,
-- which only resets every window early. Unlogged tables are not replicated to
-- a standby either, which is fine for the same reason.
--
-- TIMESTAMPTZ: the window is compared with the database's now(), an absolute
-- instant, whatever the connection's TimeZone setting is.
--
-- Mirrored as model RateLimitHit in database/prisma/schema.prisma. If
-- `prisma db push` ran first it created an ordinary (logged) table; the DO
-- block below switches it to unlogged. db push does not track persistence, so
-- it leaves the setting alone afterwards. Additive and safe to run twice.

CREATE UNLOGGED TABLE IF NOT EXISTS "RateLimitHit" (
  "key"     TEXT           NOT NULL,
  "count"   INTEGER        NOT NULL,
  "resetAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "RateLimitHit_pkey" PRIMARY KEY ("key")
);

-- For the sweep (sweepRateLimits): lapsed windows, oldest first.
CREATE INDEX IF NOT EXISTS "RateLimitHit_resetAt_idx" ON "RateLimitHit" ("resetAt");

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND c.relname = 'RateLimitHit' AND c.relpersistence = 'p'
  ) THEN
    ALTER TABLE "RateLimitHit" SET UNLOGGED;
  END IF;
END $$;
