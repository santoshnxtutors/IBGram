-- Phase 15, lane g2-teacher-day (gap 126): the demo response clock.
--
-- answerDemoAction (src/app/(dashboard)/tutor/_lib/t2-actions.ts) stamps when a
-- tutor first answers a family's demo ask (accept, decline or another time), and
-- the quality inputs (src/lib/quality/inputs.ts) fold createdAt -> answeredAt into
-- the reply-speed median beside chat replies.
--
-- Additive and idempotent. No backfill: an answer given before this column existed
-- has no recorded time, and inventing one from updatedAt would credit or punish a
-- tutor for whatever touched the row last. Unqualified names land in the
-- connection's schema (ibgram_app).

ALTER TABLE "DemoBooking" ADD COLUMN IF NOT EXISTS "answeredAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "DemoBooking_tutorId_answeredAt_idx" ON "DemoBooking" ("tutorId", "answeredAt");
