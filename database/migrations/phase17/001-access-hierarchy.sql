-- Phase 17: the access hierarchy — roles, record reach, blocks, locked audit.
--
--   AccessRole            a named bundle of capabilities. A Super Admin (L0)
--                         creates, renames and re-shapes them; a person holds one.
--   StaffMember.roleId    the role they hold (null = their level's standard role).
--   StaffMember.dataReach whose owned records they see: all | team | own.
--   StaffGrant.effect     allow (adds a capability) | deny (blocks it whatever
--                         the role gives).
--
-- Then the data, so nobody loses work access the day this ships:
--
--   * The ten default roles, with the fixed ids `DEFAULT_ROLES` in
--     src/app/admin/_lib/capabilities.ts uses. `role-seed.test.ts` fails the
--     build if this file and that list disagree.
--   * Every existing person below L0 gets the role matching their old level
--     baseline. The old L1 baseline carried `money.view`; the Senior Admin role
--     does not. Finance is now given by name, by an L0, or not at all. Explicit
--     money grants already on StaffGrant are untouched.
--   * The legacy fifth level, viewer, keeps its level and gets the Read only
--     role: the new code treats it as view-only L3. It is NOT rewritten to
--     operator, because the old release keeps serving while this runs (and
--     after any rollback), and old code would read an operator as one with
--     the old operator baseline: leads, sessions, content and messages.
--   * Existing people keep "all" record reach (what they had); new people get
--     their level's default from the Add person form.
--
-- Finally a trigger refuses UPDATE and DELETE on audit rows about access
-- (staff, grants, scopes, roles, teams). Erasure only ever rewrites rows about
-- tutors (deletions/sweep.ts, account-control.ts), so it is unaffected.
-- Rows about access are never purged by retention (there is no AuditLog delete
-- anywhere in the app), so DELETE has no legitimate caller either.
--
-- Additive and safe to run twice: IF NOT EXISTS everywhere, the foreign key
-- guarded by a DO block, inserts ON CONFLICT DO NOTHING, updates only where
-- still unset. Names match `prisma migrate diff` for the schema.
--
-- Run by deploy/remote-deploy.sh right after `db push`, before the new release
-- goes live, while the old one serves. Old code ignores roleId, dataReach and
-- effect, so it is unaffected. Once any block exists (effect = 'deny') do not
-- roll back to a release from before this file: old code reads a block as a
-- grant.
--
-- lock_timeout: wait at most 5 s for any table lock (StaffMember, StaffGrant,
-- AuditLog) instead of queueing live queries behind a long-running read. A
-- timeout (55P03) rolls the whole file back and fails the deploy before the
-- switch, so the old release keeps serving and the deploy can simply rerun.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "dataReach" TEXT NOT NULL DEFAULT 'all';
ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "roleId" TEXT;
ALTER TABLE "StaffGrant" ADD COLUMN IF NOT EXISTS "effect" TEXT NOT NULL DEFAULT 'allow';

CREATE TABLE IF NOT EXISTS "AccessRole" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "updatedById" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccessRole_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AccessRole_name_key" ON "AccessRole"("name");
CREATE INDEX IF NOT EXISTS "StaffMember_roleId_idx" ON "StaffMember"("roleId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'StaffMember_roleId_fkey' AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_roleId_fkey"
      FOREIGN KEY ("roleId") REFERENCES "AccessRole"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

INSERT INTO "AccessRole" ("id", "name", "description", "capabilities", "isSystem", "updatedAt") VALUES
    ('role_senior_admin', 'Senior Admin', 'Runs day-to-day operations across every team: people, tutors, students, leads, classes, content and messages. No finance.', ARRAY['people.view', 'people.edit', 'tutors.verify', 'tutors.edit', 'reviews.moderate', 'students.edit', 'families.manage', 'leads.view', 'leads.manage', 'sessions.manage', 'attendance.manage', 'content.edit', 'content.publish', 'seo.manage', 'media.manage', 'convos.view', 'convos.send', 'automation.manage', 'macros.manage', 'logs.view', 'analytics.view']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_manager', 'Manager', 'Leads a team: tutors, students, leads, classes and messages for the people who report to them.', ARRAY['people.view', 'tutors.edit', 'students.edit', 'leads.view', 'leads.manage', 'sessions.manage', 'attendance.manage', 'content.edit', 'media.manage', 'convos.view', 'convos.send', 'analytics.view']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_executive', 'Executive', 'Works their own leads, classes and messages.', ARRAY['people.view', 'leads.view', 'leads.manage', 'sessions.manage', 'attendance.manage', 'content.edit', 'convos.view', 'convos.send']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_read_only', 'Read only', 'Can look at people, leads and conversations. Cannot change anything.', ARRAY['people.view', 'leads.view', 'convos.view']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_admissions', 'Admissions Executive', 'Works enquiries and demo requests through to a booked class.', ARRAY['people.view', 'leads.view', 'leads.manage', 'convos.view', 'convos.send']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_academic_coordinator', 'Academic Coordinator', 'Looks after students and families: schedules, attendance, classes and parent messages.', ARRAY['people.view', 'students.edit', 'families.manage', 'sessions.manage', 'attendance.manage', 'classroom.watch', 'leads.view', 'convos.view', 'convos.send']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_tutor_success', 'Tutor Success Manager', 'Onboards, verifies and supports tutors; watches class quality and reviews.', ARRAY['people.view', 'tutors.verify', 'tutors.edit', 'reviews.moderate', 'sessions.manage', 'attendance.manage', 'classroom.watch', 'convos.view', 'convos.send']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_support', 'Support Executive', 'Answers parents, students and tutors in the inbox.', ARRAY['people.view', 'leads.view', 'convos.view', 'convos.send', 'macros.manage']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_content_seo', 'Content & SEO', 'Writes and publishes pages, blog posts and media; looks after SEO.', ARRAY['content.edit', 'content.publish', 'seo.manage', 'media.manage', 'analytics.view']::TEXT[], true, CURRENT_TIMESTAMP),
    ('role_finance', 'Finance & Accounts', 'Payments, payouts, refunds, rates and approvals. Only a Super Admin can give this role.', ARRAY['people.view', 'money.view', 'money.rates', 'payments.record', 'money.approve', 'payouts.manage', 'leads.refund']::TEXT[], true, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

UPDATE "StaffMember"
SET "roleId" = CASE "level"::text
    WHEN 'lead' THEN 'role_senior_admin'
    WHEN 'manager' THEN 'role_manager'
    WHEN 'operator' THEN 'role_executive'
    WHEN 'viewer' THEN 'role_read_only'
  END
WHERE "roleId" IS NULL AND "level"::text <> 'owner';

-- One change is allowed through: the actor's User being deleted, which the
-- AuditLog_actorId_fkey (ON DELETE SET NULL) applies as an UPDATE that only
-- nulls "actorId". Refusing that would make a user undeletable forever.
CREATE OR REPLACE FUNCTION ibgram_access_audit_is_final() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."actorId" IS NULL
     AND (to_jsonb(NEW) - 'actorId') = (to_jsonb(OLD) - 'actorId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Access audit rows cannot be changed or deleted (AuditLog %).', OLD."id";
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "AuditLog_access_rows_are_final" ON "AuditLog";
CREATE TRIGGER "AuditLog_access_rows_are_final"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW
  WHEN (OLD."entityType" IN ('StaffMember', 'StaffGrant', 'StaffScope', 'AccessRole', 'Team', 'TeamMember'))
  EXECUTE FUNCTION ibgram_access_audit_is_final();
