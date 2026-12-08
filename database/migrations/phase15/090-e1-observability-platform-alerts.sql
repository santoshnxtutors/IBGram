-- Phase 15, lane e1-observability: PlatformAlert (gap 82).
--
-- What `sweepPlatformAlerts` (src/lib/platform/alerts.ts) raises on the tick:
-- Postgres connections above 80, a pm2 restart loop, a 5xx rate, SES bounce
-- and complaint rates, disk above 85%, TLS expiry, a failed deploy, failed
-- inbound webhooks, and email stuck in the queue.
--
-- One row per occurrence. "openKey" is kind:key while the alert is open and
-- NULL once it resolves, so the unique index allows one open row per
-- condition and any number of resolved ones: two overlapping ticks cannot
-- both open the same alert.
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified names: they
-- land in the connection's schema (ibgram_app). Not CONCURRENTLY: migrate-all
-- runs each file in a transaction. Names match `prisma migrate diff`.

CREATE TABLE IF NOT EXISTS "PlatformAlert" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL DEFAULT 'warn',
    "message" TEXT NOT NULL,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "openKey" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PlatformAlert_openKey_key" ON "PlatformAlert"("openKey");
CREATE INDEX IF NOT EXISTS "PlatformAlert_resolvedAt_createdAt_idx" ON "PlatformAlert"("resolvedAt", "createdAt");
CREATE INDEX IF NOT EXISTS "PlatformAlert_kind_createdAt_idx" ON "PlatformAlert"("kind", "createdAt");
