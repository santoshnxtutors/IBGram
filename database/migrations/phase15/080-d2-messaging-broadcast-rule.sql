-- Phase 15, lane d2-messaging: a default in-app rule for broadcast.sent (gap 62).
--
-- A broadcast always lands in each recipient's messages (their thread seat).
-- Without an enabled `broadcast.sent` rule nothing else happened: no bell
-- notification, no email, and the sender was told "Delivered in-app" anyway.
-- These rows make the in-app notification the default for every customer
-- audience. Email stays opt-in: an operator adds the email channel on
-- /admin/system/notifications, because a broadcast email to every student is a
-- decision, not a default.
--
-- Staff are not seeded: a staff announcement already asks each of them for a
-- "Got it" in team chat.
--
-- Data only, no schema change. Safe to run twice: ON CONFLICT on the
-- (eventType, audience, audienceRef) unique key leaves a rule an operator
-- already made, or switched off, exactly as it is. Unqualified names: they
-- land in the connection's schema (ibgram_app).

INSERT INTO "NotificationRule"
  ("id", "eventType", "audience", "audienceRef", "channels", "templateKey",
   "throttleMinutes", "dryRun", "enabled", "createdAt", "updatedAt")
VALUES
  ('nr_default_broadcast_student', 'broadcast.sent', 'student', '',
   ARRAY['inapp']::TEXT[], NULL, 0, false, true, NOW(), NOW()),
  ('nr_default_broadcast_tutor', 'broadcast.sent', 'tutor', '',
   ARRAY['inapp']::TEXT[], NULL, 0, false, true, NOW(), NOW()),
  ('nr_default_broadcast_parent', 'broadcast.sent', 'parent', '',
   ARRAY['inapp']::TEXT[], NULL, 0, false, true, NOW(), NOW())
ON CONFLICT ("eventType", "audience", "audienceRef") DO NOTHING;
