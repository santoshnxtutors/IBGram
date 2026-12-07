-- Phase 7: the notification and email spine.
--
-- Seven new tables, plus one new nullable column and one relaxed constraint on
-- `Notification`. No table is dropped and no existing column is retyped.
--
-- What this replaces: eight hardcoded functions in `src/lib/emails.ts` and an
-- unguarded `sendMail`. The guard is the point of the whole file. SES in
-- ap-south-1 has already put this project in the sandbox once, and the way an
-- account gets there is volume to addresses that bounce. Right now nothing
-- counts sends, nothing remembers a bounce, and nothing can be switched off
-- without a deploy -- so the first mistake would be discovered by Amazon.
--
-- Apply with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/phase7/002-notifications-email.sql
--
-- Rollback: drop the seven tables, drop the check constraint, restore the NOT
-- NULL on "Notification"."staffId" and drop "Notification"."userId". Every
-- existing row keeps its staffId, so the NOT NULL goes back on cleanly as
-- long as no user-facing notification has been written yet.

-- CreateTable: everything that happened, including things no human did.
CREATE TABLE "EventLog" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable: who hears about an event, and how. The coverage matrix as rows,
-- so adding a notification stops being a deploy.
CREATE TABLE "NotificationRule" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "audienceRef" TEXT NOT NULL DEFAULT '',
    "channels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "templateKey" TEXT,
    "throttleMinutes" INTEGER NOT NULL DEFAULT 0,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable: what one person wants to hear about. An empty `channels` array
-- is an explicit opt-out, which is why this is a row and not a null check.
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "channels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "digest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable: an email template as a row.
--
-- `enabled` defaults to FALSE on purpose. Creating a row must not change what
-- customers receive; the built-in function in src/lib/emails.ts keeps sending
-- until somebody looks at the preview and switches the row on.
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable: every saved version, written in the same transaction as the
-- save. "What did we actually send them in March" must not depend on somebody
-- having remembered to keep a copy.
CREATE TABLE "EmailTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '[]',
    "savedById" TEXT,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable: every message sent out, and what became of it.
--
-- The row is written BEFORE the send attempt. A crash mid-send would otherwise
-- leave no trace, and "did we email them?" would have no answer precisely when
-- it matters. Statuses "throttled" and "suppressed" are recorded rather than
-- dropped, because a message the guard stopped is the most useful thing to see
-- when somebody reports not receiving one.
CREATE TABLE "OutboundMessage" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "templateKey" TEXT,
    "toRef" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "providerId" TEXT,
    "error" TEXT,
    "ruleId" TEXT,
    "openedAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable: addresses that must not be emailed again.
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "releasedAt" TIMESTAMP(3),
    "releasedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- AlterTable: notifications can now address a user, not only a staff member.
--
-- `staffId` loses its NOT NULL. That is a relaxation, so every existing row
-- stays valid and no data moves. The check constraint below is what keeps the
-- column pair honest -- without it, a notification addressed to nobody, or to
-- both a staff member and a user, would be a perfectly legal row.
ALTER TABLE "Notification" ADD COLUMN "userId" TEXT;
ALTER TABLE "Notification" ALTER COLUMN "staffId" DROP NOT NULL;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_one_recipient"
    CHECK (("staffId" IS NOT NULL) <> ("userId" IS NOT NULL));

-- CreateIndex
CREATE INDEX "EventLog_type_createdAt_idx" ON "EventLog"("type", "createdAt");
CREATE INDEX "EventLog_subjectType_subjectId_idx" ON "EventLog"("subjectType", "subjectId");
CREATE INDEX "EventLog_createdAt_idx" ON "EventLog"("createdAt");

-- One rule per (event, audience, audienceRef). `audienceRef` is NOT NULL with
-- an empty-string default rather than nullable, because Postgres treats two
-- NULLs as distinct: a nullable column here would let the same rule be
-- inserted twice, and each duplicate would fire its own email.
CREATE UNIQUE INDEX "NotificationRule_eventType_audience_audienceRef_key"
    ON "NotificationRule"("eventType", "audience", "audienceRef");
CREATE INDEX "NotificationRule_eventType_enabled_idx" ON "NotificationRule"("eventType", "enabled");

CREATE UNIQUE INDEX "NotificationPreference_userId_eventType_key" ON "NotificationPreference"("userId", "eventType");

CREATE UNIQUE INDEX "EmailTemplate_key_key" ON "EmailTemplate"("key");
CREATE INDEX "EmailTemplate_enabled_idx" ON "EmailTemplate"("enabled");

CREATE UNIQUE INDEX "EmailTemplateVersion_templateId_version_key" ON "EmailTemplateVersion"("templateId", "version");
CREATE INDEX "EmailTemplateVersion_templateId_savedAt_idx" ON "EmailTemplateVersion"("templateId", "savedAt");

CREATE INDEX "OutboundMessage_channel_status_createdAt_idx" ON "OutboundMessage"("channel", "status", "createdAt");
CREATE INDEX "OutboundMessage_toRef_createdAt_idx" ON "OutboundMessage"("toRef", "createdAt");
CREATE INDEX "OutboundMessage_providerId_idx" ON "OutboundMessage"("providerId");
CREATE INDEX "OutboundMessage_templateKey_createdAt_idx" ON "OutboundMessage"("templateKey", "createdAt");

CREATE UNIQUE INDEX "EmailSuppression_address_key" ON "EmailSuppression"("address");
CREATE INDEX "EmailSuppression_reason_createdAt_idx" ON "EmailSuppression"("reason", "createdAt");
CREATE INDEX "EmailSuppression_releasedAt_idx" ON "EmailSuppression"("releasedAt");

CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The editor is ON DELETE SET NULL, never CASCADE: removing a staff account
-- must not delete the template they last touched.
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_updatedById_fkey"
    FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailTemplateVersion" ADD CONSTRAINT "EmailTemplateVersion_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "EmailTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailTemplateVersion" ADD CONSTRAINT "EmailTemplateVersion_savedById_fkey"
    FOREIGN KEY ("savedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
