-- Phase 9 lane A: the Search Console index-request queue and its quota ledger.
--
-- Additive only. One new table, three new indexes. Nothing existing is
-- touched, so this can sit applied and unused, or unapplied while the code is
-- deployed — the boards detect the missing table by SQLSTATE and say "the
-- migration has not run" instead of returning a 500.
--
-- Rehearse, then apply:
--   node scripts/apply-migration.mjs database/migrations/phase9/001-gsc-index-queue.sql --dry-run
--   node scripts/apply-migration.mjs database/migrations/phase9/001-gsc-index-queue.sql
--
-- Safe to run twice: table and indexes use IF NOT EXISTS, and the one CHECK
-- constraint is guarded against `pg_constraint` scoped to `current_schema()`
-- — this database's search_path is `ibgram_app`, NOT `public`, and a guard
-- that looks in the wrong schema finds nothing, concludes the constraint is
-- missing, and then fails on the ADD. Every statement below is deliberately
-- unqualified so it lands in whatever schema the connection is already using.
--
-- ## Why one append-only table and not two
--
-- The obvious shape is a queue table plus a daily counter table. It is wrong
-- here. URL Inspection is capped at 2,000 calls a day and what has to be
-- counted is CALLS, not URLs — a queue keyed uniquely on the URL counts one
-- row no matter how many times that URL was inspected, so the quota figure
-- would read low and the board would promise capacity that Google has already
-- spent.
--
-- So this is an append-only log of two kinds of event: somebody queued a URL
-- ('queue'), or an inspection was actually spent against Google ('inspect').
-- The queue board is the latest row per URL; the quota is COUNT(*) of today's
-- 'inspect' rows. One table, no upsert race, and the count is exact because
-- it is the same row that recorded the spend.
--
-- ## Why there is no "request indexing" column
--
-- There is no public API that requests indexing for an ordinary page. The
-- Indexing API covers JobPosting and BroadcastEvent only, and this site
-- deliberately ships no JobPosting schema (see the tutor-jobs page set), so
-- using it would be both ineffective and against its terms. The real
-- "Request indexing" button lives in the Search Console UI and is manual.
--
-- This queue therefore records the decision — who asked for a URL to be
-- looked at and why — runs the inspection that IS available, and links out to
-- the UI for the click. `status` says which of those has happened. Calling
-- the table something that implied it submits to Google would have been the
-- more flattering lie.

CREATE TABLE IF NOT EXISTS "GscIndexRequest" (
  "id"              TEXT PRIMARY KEY,
  -- The absolute URL as Search Console knows it. Not a site path: the
  -- property is a domain property and reports both hosts, and an inspection
  -- is made against the absolute URL.
  "url"             TEXT NOT NULL,
  -- 'queue' = somebody asked for this URL to be looked at.
  -- 'inspect' = a URL Inspection call was actually spent against Google.
  "kind"            TEXT NOT NULL,
  -- queued | inspected | failed | done
  "status"          TEXT NOT NULL DEFAULT 'queued',
  -- Why it was queued. Free text, shown on the board.
  "note"            TEXT,
  -- Google's own words at the moment of the inspection.
  "coverageState"   TEXT,
  "verdict"         TEXT,
  "robotsState"     TEXT,
  "indexingState"   TEXT,
  "googleCanonical" TEXT,
  -- When GOOGLE last looked, which is not when we last asked. Everything in
  -- the columns above is the state at this moment; a page can sit in
  -- "Excluded by noindex" for months after the fix shipped, and without this
  -- column the board would read as a live verdict.
  "lastCrawlTime"   TIMESTAMP(3),
  -- Why an inspection failed, when it did.
  "detail"          TEXT,
  -- Nullable: the cutover owner signs in from the environment and has no User
  -- row, so a NOT NULL here would make the queue unusable for exactly the
  -- person most likely to use it. No foreign key for the same reason.
  "actorId"         TEXT,
  -- Set only on a row that actually spent quota. The daily count reads this,
  -- so a queued-but-never-inspected row cannot inflate it.
  "inspectedAt"     TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The queue board reads the newest row per URL.
CREATE INDEX IF NOT EXISTS "GscIndexRequest_url_createdAt_idx"
  ON "GscIndexRequest" ("url", "createdAt" DESC);

-- The board's default ordering.
CREATE INDEX IF NOT EXISTS "GscIndexRequest_status_createdAt_idx"
  ON "GscIndexRequest" ("status", "createdAt" DESC);

-- The quota count: today's spent inspections. Partial, because rows with a
-- NULL inspectedAt are the majority and never participate in the count.
CREATE INDEX IF NOT EXISTS "GscIndexRequest_inspectedAt_idx"
  ON "GscIndexRequest" ("inspectedAt" DESC)
  WHERE "inspectedAt" IS NOT NULL;

-- A typo'd kind would be counted as neither a queue entry nor a spend, and
-- the quota would silently read low. CHECK cannot take IF NOT EXISTS, hence
-- the guard, and the guard asks current_schema() rather than assuming public.
--
-- ## This DO block is ONE PHYSICAL LINE, and has to stay that way
--
-- scripts/apply-migration.mjs splits the file on /;\s*$/m — a semicolon at the
-- end of a line — and its own comment says it assumes no DO blocks. Spread
-- over several lines, the `;` after the CHECK and the `;` after `END IF` would
-- each end a line, the block would be cut into invalid fragments, and the
-- migration would fail partway. Same rule as phase8/003. Do not prettify it.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GscIndexRequest_kind_check' AND connamespace = current_schema()::regnamespace) THEN ALTER TABLE "GscIndexRequest" ADD CONSTRAINT "GscIndexRequest_kind_check" CHECK ("kind" IN ('queue', 'inspect')); END IF; END $$;
