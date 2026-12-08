-- Phase 15, lane h1-security (gap 140): mark the accounts Google sign-in created.
--
-- hasKnownPassword() (backend/src/modules/auth/auth.service.ts) used to treat any
-- account without a register/change/set audit row as "password unknown", which let
-- /api/auth/set-password replace a staff-issued password with nothing but a session
-- cookie. It now asks the opposite question: only a Google sign-up (or the squatter
-- check that retires a password) leaves a random password, and the backend writes
-- `google.register.success` when Google creates an account.
--
-- This backfills that row for accounts Google created before the change, so they
-- keep their "Set a password" option. Google creation writes `google.login.success`
-- in the same request, so an account whose FIRST own audit row is that one, written
-- within minutes of the User row, was made by Google. The time limit leaves out a
-- staff-created account whose owner later signed in with Google first: that owner
-- was emailed a password, so it must stay "known". One missed here fails safe (the
-- owner uses forgot-password to choose one).
--
-- Data only, no schema change. Idempotent: the NOT EXISTS skips accounts already
-- marked, and the id is derived from the user id. Unqualified names land in the
-- connection's schema (ibgram_app).

INSERT INTO "AuditLog" ("id", "actorId", "action", "entityType", "entityId", "metadata", "createdAt")
SELECT
  'h1sec_' || md5(u."id"),
  u."id",
  'google.register.success',
  'User',
  u."id",
  '{"backfill": "140-h1-security-google-signup-marker"}'::jsonb,
  first_row."createdAt"
FROM "User" u
CROSS JOIN LATERAL (
  SELECT a."action", a."createdAt"
  FROM "AuditLog" a
  WHERE a."actorId" = u."id"
  ORDER BY a."createdAt" ASC, a."id" ASC
  LIMIT 1
) first_row
WHERE first_row."action" = 'google.login.success'
  AND first_row."createdAt" <= u."createdAt" + interval '10 minutes'
  AND NOT EXISTS (
    SELECT 1 FROM "AuditLog" g
    WHERE g."actorId" = u."id" AND g."action" = 'google.register.success'
  );
