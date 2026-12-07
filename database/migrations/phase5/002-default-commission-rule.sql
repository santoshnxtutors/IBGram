-- The global commission rule, made visible.
--
-- `src/lib/money/commission.ts` falls back to DEFAULT_COMMISSION_PERCENTAGE
-- when no rule matches, which is correct and is what the spec asks for. But a
-- rate that exists only as a constant in a source file is a rate nobody can
-- review, change or date — the commission console shows an empty table while
-- 20% is quietly taken from every tutor.
--
-- Seeding it as an ordinary row makes the ladder's bottom rung visible and
-- editable, and changes nothing about what is actually charged: the resolver
-- returns the same 20% either way. The highest priority number so that every
-- specific rule added later is evaluated first.
INSERT INTO "CommissionRule"
  ("id", "scope", "refId", "percentage", "appliesTo", "priority", "effectiveFrom", "enabled", "note", "createdAt", "updatedAt")
VALUES
  ('cr_default_tuition', 'global', NULL, 20.00, 'tuition', 1000, NOW(), true,
   'The standard fee split. Seeded with Phase 5 so the rate is visible and dated rather than living only in code.',
   NOW(), NOW()),
  ('cr_default_package', 'global', NULL, 20.00, 'package', 1000, NOW(), true,
   'The same split for prepaid package teaching, resolved when a session is delivered.',
   NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
