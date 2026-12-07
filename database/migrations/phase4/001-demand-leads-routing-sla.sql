-- AlterTable
ALTER TABLE "StaffMember" ADD COLUMN     "skills" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'new',
    "source" TEXT,
    "ownerId" TEXT,
    "teamId" TEXT,
    "subject" TEXT,
    "curriculum" TEXT,
    "city" TEXT,
    "language" TEXT,
    "value" DECIMAL(65,30),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "routedByRuleId" TEXT,
    "slaPolicyId" TEXT,
    "slaDueAt" TIMESTAMP(3),
    "firstResponseAt" TIMESTAMP(3),
    "slaBreachedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "nextActionAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoutingRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "surface" TEXT NOT NULL DEFAULT 'leads',
    "priority" INTEGER NOT NULL DEFAULT 100,
    "match" JSONB NOT NULL DEFAULT '{}',
    "strategy" TEXT NOT NULL DEFAULT 'round-robin',
    "targetTeamId" TEXT,
    "targetStaffId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoutingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlaPolicy" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "surface" TEXT NOT NULL DEFAULT 'leads',
    "stage" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "businessHoursOnly" BOOLEAN NOT NULL DEFAULT true,
    "escalateToId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlaPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkItem" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "leadId" TEXT,
    "title" TEXT NOT NULL,
    "notes" TEXT,
    "assigneeId" TEXT,
    "handedFromId" TEXT,
    "dueAt" TIMESTAMP(3),
    "priority" INTEGER NOT NULL DEFAULT 2,
    "status" TEXT NOT NULL DEFAULT 'open',
    "outcome" TEXT,
    "needsHelp" BOOLEAN NOT NULL DEFAULT false,
    "helpAnsweredAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchLog" (
    "id" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "normalised" TEXT NOT NULL,
    "resultCount" INTEGER NOT NULL DEFAULT 0,
    "city" TEXT,
    "curriculum" TEXT,
    "sourcePage" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Lead_stage_createdAt_idx" ON "Lead"("stage", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_ownerId_stage_idx" ON "Lead"("ownerId", "stage");

-- CreateIndex
CREATE INDEX "Lead_routedByRuleId_createdAt_idx" ON "Lead"("routedByRuleId", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_slaDueAt_idx" ON "Lead"("slaDueAt");

-- CreateIndex
CREATE INDEX "Lead_slaBreachedAt_idx" ON "Lead"("slaBreachedAt");

-- CreateIndex
CREATE INDEX "Lead_createdAt_idx" ON "Lead"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_sourceType_sourceId_key" ON "Lead"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "RoutingRule_surface_enabled_priority_idx" ON "RoutingRule"("surface", "enabled", "priority");

-- CreateIndex
CREATE INDEX "SlaPolicy_enabled_idx" ON "SlaPolicy"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "SlaPolicy_surface_stage_key" ON "SlaPolicy"("surface", "stage");

-- CreateIndex
CREATE INDEX "WorkItem_assigneeId_status_dueAt_idx" ON "WorkItem"("assigneeId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "WorkItem_status_dueAt_idx" ON "WorkItem"("status", "dueAt");

-- CreateIndex
CREATE INDEX "WorkItem_leadId_idx" ON "WorkItem"("leadId");

-- CreateIndex
CREATE INDEX "WorkItem_needsHelp_status_idx" ON "WorkItem"("needsHelp", "status");

-- CreateIndex
CREATE INDEX "SearchLog_normalised_createdAt_idx" ON "SearchLog"("normalised", "createdAt");

-- CreateIndex
CREATE INDEX "SearchLog_resultCount_createdAt_idx" ON "SearchLog"("resultCount", "createdAt");

-- CreateIndex
CREATE INDEX "SearchLog_createdAt_idx" ON "SearchLog"("createdAt");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_slaPolicyId_fkey" FOREIGN KEY ("slaPolicyId") REFERENCES "SlaPolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutingRule" ADD CONSTRAINT "RoutingRule_targetTeamId_fkey" FOREIGN KEY ("targetTeamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutingRule" ADD CONSTRAINT "RoutingRule_targetStaffId_fkey" FOREIGN KEY ("targetStaffId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlaPolicy" ADD CONSTRAINT "SlaPolicy_escalateToId_fkey" FOREIGN KEY ("escalateToId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_handedFromId_fkey" FOREIGN KEY ("handedFromId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Defaults, so the phase works the moment it lands.
--
-- Without at least one routing rule every lead resolves to "no matching rule"
-- and sits unowned, which looks exactly like the router being broken. A
-- catch-all at the lowest priority is the backstop: any specific rule added
-- later has a smaller priority number and is evaluated first.
--
-- least-loaded rather than round-robin for the default, because on a team
-- where people join and leave, "fewest open leads" degrades more gracefully
-- than a rotation cursor that keeps pointing at whoever left.
INSERT INTO "RoutingRule" ("id", "name", "surface", "priority", "match", "strategy", "enabled", "createdAt", "updatedAt")
VALUES ('rr_default_catch_all', 'Catch all', 'leads', 1000, '{}'::jsonb, 'least-loaded', true, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;

-- One hour of business time to first response on a new enquiry.
INSERT INTO "SlaPolicy" ("id", "name", "surface", "stage", "minutes", "businessHoursOnly", "enabled", "createdAt", "updatedAt")
VALUES ('sla_leads_new', 'New enquiry — 1 business hour', 'leads', 'new', 60, true, true, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
