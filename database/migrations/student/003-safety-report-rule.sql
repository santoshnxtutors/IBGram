-- Student S4: make sure a safety report reaches a person on day one.
--
-- Data only, one row, and idempotent (ON CONFLICT DO NOTHING) — the same
-- pattern phase5/002 uses for the default commission rule.
--
-- ## Why this one rule is seeded when every other cell starts empty
--
-- The notification grid at /admin/system/notifications starts with no rules on
-- purpose: who hears about what is an operations decision, made in the console,
-- not something code should guess. That is right for "a lead went cold".
--
-- It is not right for this. When a child reports or blocks the person teaching
-- them, the report is written and lands in the admin queue — but without a rule
-- nobody is TOLD, so it sits there until someone happens to open the page.
-- "Somebody will configure the rule before launch" is the kind of step that
-- gets missed, and it is the one step here whose miss is a safeguarding
-- failure rather than a slow lead.
--
-- So it is seeded: every ACTIVE staff member, in-app and email, no throttle.
-- It is an ordinary rule row — an operator can narrow it to a staff level, add
-- a template, or switch it off in the grid like any other.

INSERT INTO "NotificationRule"
  ("id", "eventType", "audience", "audienceRef", "channels", "templateKey",
   "throttleMinutes", "dryRun", "enabled", "createdAt", "updatedAt")
VALUES
  ('nr_default_message_reported', 'message.reported', 'staff', '',
   ARRAY['inapp', 'email']::TEXT[], NULL,
   0, false, true, NOW(), NOW())
ON CONFLICT ("eventType", "audience", "audienceRef") DO NOTHING;
