-- Phase 10: the integrations hub and the webhook inbox.
--
-- Additive only. Two new tables, nothing dropped, renamed or retyped, so every
-- earlier phase is untouched. Safe to run twice: every statement is guarded by
-- IF NOT EXISTS.
--
-- Apply with:
--   node scripts/apply-migration.mjs database/migrations/phase10/001-integrations.sql
--
-- Rehearse first:
--   node scripts/apply-migration.mjs database/migrations/phase10/001-integrations.sql --dry-run
--
-- The search_path of this database is `ibgram_app`, not `public`. These
-- statements are deliberately unqualified so they land in whatever schema the
-- connection is already using, exactly as Prisma's own migrations do.
--
-- Rollback: drop both tables. Nothing outside /admin/integrations and
-- /admin/webhooks reads them, and the two public webhook routes record into
-- IntegrationEvent best-effort — they keep working if the table is gone.


-- CreateTable: one configured third-party provider.
--
-- "secretsEncrypted" is BYTEA and holds AES-256-GCM ciphertext over a JSON
-- object of every secret this provider needs. Never a plaintext column, and
-- never one column per secret: a provider's secret set changes (Razorpay grew
-- a webhook secret after the key pair) and adding a column each time is how
-- half of them end up back in .env instead.
--
-- There is no "secretsPlain" fallback on purpose. src/lib/integrations/crypto.ts
-- refuses to encrypt without INTEGRATION_ENCRYPTION_KEY rather than degrading
-- to plaintext, because a fallback that writes a live API key in the clear is
-- worse than a feature that will not save.
--
-- "config" is JSONB and holds only the NON-secret settings — a bucket name, a
-- region, a GA4 property id, a Cloudinary cloud name. The split matters: config
-- is rendered back to the operator so they can see what is set, and secrets
-- never are.
--
-- "updatedById" carries no foreign key, deliberately. The cutover owner signs
-- in from the environment and has no User row yet (see RevealLog.staffId for
-- the same decision); a FK here would make the one account that holds every
-- capability during the cutover the one account that cannot save an
-- integration. The audit row written in the same transaction is the
-- authoritative record of who changed what.
CREATE TABLE IF NOT EXISTS "Integration" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- 'live' | 'disabled' | 'error'
    "status" TEXT NOT NULL DEFAULT 'disabled',
    "config" JSONB NOT NULL DEFAULT '{}',
    "secretsEncrypted" BYTEA,
    "lastCheckAt" TIMESTAMP(3),
    "lastCheckOk" BOOLEAN,
    "lastError" TEXT,
    "rotatedAt" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Integration_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Integration_key_key" ON "Integration"("key");
CREATE INDEX IF NOT EXISTS "Integration_status_idx" ON "Integration"("status");


-- CreateTable: every call in or out of a provider.
--
-- One table for both directions rather than two. An inbound Razorpay webhook
-- and an outbound "test connection" are the same question asked twice — did
-- this provider and this system manage to talk to each other — and splitting
-- them means the one screen an operator opens during an incident has to union
-- two tables to answer it.
--
-- ## Why the raw body is stored, and why the verdict is stored beside it
--
-- "we received it and rejected it" is a different fact from "we never received
-- it", and today the difference is unknowable: the Razorpay route answers 401
-- to a bad signature and keeps no record, so a webhook secret rotated on one
-- side and not the other looks exactly like Razorpay never calling. So
-- "signatureOk" is stored with "rawBody" — the bytes that were actually signed
-- over — and a rejected delivery is a row, not a silence.
--
-- "rawBody" is the verbatim request body, which is the only thing a signature
-- can be re-checked against: re-serialising parsed JSON changes key order and
-- whitespace and every HMAC over it fails.
--
-- ## dedupeKey
--
-- The provider's own id for the delivery (Razorpay's x-razorpay-event-id,
-- SNS's MessageId), falling back to a SHA-256 of the body. Unique per source,
-- so a provider redelivering the same event updates one row instead of filling
-- the inbox with copies, and a replay increments a counter on that row rather
-- than inventing a second delivery that never happened.
--
-- Nullable because Postgres treats NULLs as distinct in a unique index, which
-- is the behaviour we want if a key ever cannot be computed: such a row is kept
-- rather than dropped.
CREATE TABLE IF NOT EXISTS "IntegrationEvent" (
    "id" TEXT NOT NULL,
    -- Nullable: a webhook can arrive before anybody configures the provider in
    -- the hub, and losing that delivery is the exact failure this table exists
    -- to prevent. "source" always says which provider it was.
    "integrationId" TEXT,
    "source" TEXT NOT NULL,
    -- 'in' | 'out'
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    -- 'received' | 'rejected' | 'failed' | 'ok'
    "status" TEXT NOT NULL,
    "error" TEXT,
    "rawBody" TEXT,
    "signatureOk" BOOLEAN,
    "dedupeKey" TEXT,
    "replayCount" INTEGER NOT NULL DEFAULT 0,
    "lastReplayAt" TIMESTAMP(3),
    "lastReplayById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id"),

    -- SET NULL rather than CASCADE: the event log outlives the configuration
    -- row. Deleting an integration must not erase the evidence of what it did
    -- — the delivery still happened, and "source" still says who sent it.
    --
    -- Declared INSIDE the CREATE TABLE, like Phase 8's holidays migration,
    -- rather than as a following ALTER. Postgres has no IF NOT EXISTS form of
    -- that statement, so an ALTER would be the one line in this file that is
    -- not safe to run twice.
    CONSTRAINT "IntegrationEvent_integrationId_fkey"
        FOREIGN KEY ("integrationId") REFERENCES "Integration"("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "IntegrationEvent_source_dedupeKey_key"
    ON "IntegrationEvent"("source", "dedupeKey");

-- The inbox's own query: newest first, filtered by direction.
CREATE INDEX IF NOT EXISTS "IntegrationEvent_direction_createdAt_idx"
    ON "IntegrationEvent"("direction", "createdAt" DESC);

-- The failure queue.
CREATE INDEX IF NOT EXISTS "IntegrationEvent_status_createdAt_idx"
    ON "IntegrationEvent"("status", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "IntegrationEvent_source_createdAt_idx"
    ON "IntegrationEvent"("source", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "IntegrationEvent_integrationId_createdAt_idx"
    ON "IntegrationEvent"("integrationId", "createdAt" DESC);

-- There is deliberately no DO block anywhere in this file.
-- scripts/apply-migration.mjs splits it on a semicolon at end of line, which
-- would cut a procedural block into fragments that are each a syntax error.
-- Every statement here is a single one.
