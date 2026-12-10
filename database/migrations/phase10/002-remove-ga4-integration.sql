-- Google Analytics is removed from the admin panel (owner decision, 10 Dec
-- 2026). Search Console stays; GA4 has no board, no provider row and no
-- connection test any more. Filed under phase10 because phase10/001 creates
-- the "Integration" table this updates, and migrate-all runs folders in order.
--
-- The hub only lists providers it knows, so a stored "ga4" row would sit there
-- unseen with an encrypted service-account key in it. This wipes the key and
-- the settings and marks the row disabled. It is an UPDATE, not a DELETE, so
-- scripts/migrate-all.mjs runs it in the deploy instead of refusing it; the
-- empty row is harmless. Idempotent: a second run changes nothing that matters.
UPDATE "Integration"
   SET "secretsEncrypted" = NULL,
       "config" = '{}',
       "status" = 'disabled',
       "lastError" = 'Google Analytics was removed from the admin panel.'
 WHERE "key" = 'ga4';
