-- Phase 16: who granted a parent-for-minor consent.
--
-- `ConsentRecord.grantedByUserId` is new (added by `prisma db push` on deploy).
-- A parental grant now clears the paid-package gate only when it has a grantor
-- — the linked parent's own account, or the staff member who recorded it —
-- because a student could tick "my parent agrees" on their own Account page
-- and buy a package with it (`countsAsRecord` in src/lib/student/privacy.ts).
--
-- Rows staff recorded in /admin before the column existed carry their grantor
-- only on the audit row. This copies it across, matching each consent to the
-- `consent.record` audit entry written in the same request. Self-ticked rows
-- have no such entry and stay without a grantor, which is the point.
--
-- The grantor is the value `recordConsent` writes today. For the env cutover
-- owner, who has no User row, that is "env:" + their username: the audit row
-- stores no actor id for them (src/app/admin/_lib/audit.ts) and keeps the
-- username in metadata.actorUsername. An actor whose User row was deleted
-- since lands there too, under their username; still staff. An audit row
-- with neither gives no grantor.
--
-- A student merge moves the consent to the surviving account but leaves the
-- audit row naming the old one, so the match follows `StudentMerge`, through
-- a chain of merges, too.
--
-- Idempotent: only fills rows whose grantor is still empty.

WITH RECURSIVE merged ("fromId", "toId") AS (
  SELECT "mergedId", "survivorId" FROM "StudentMerge"
  UNION
  SELECT m."fromId", s."survivorId" FROM merged m JOIN "StudentMerge" s ON s."mergedId" = m."toId"
)
UPDATE "ConsentRecord" c
SET "grantedByUserId" = COALESCE(a."actorId", 'env:' || NULLIF(a.metadata->>'actorUsername', ''))
FROM "AuditLog" a
WHERE a.action = 'consent.record'
  AND COALESCE(a."actorId", 'env:' || NULLIF(a.metadata->>'actorUsername', '')) IS NOT NULL
  AND (
    a."afterJson"->>'userId' = c."userId"
    OR (a."afterJson"->>'userId', c."userId") IN (SELECT "fromId", "toId" FROM merged)
  )
  AND a."afterJson"->>'statement' = c.statement
  AND abs(extract(epoch FROM a."createdAt" - c."createdAt")) < 60
  AND c.kind = 'parent-for-minor'
  AND c.granted = true
  AND c."grantedByUserId" IS NULL;
