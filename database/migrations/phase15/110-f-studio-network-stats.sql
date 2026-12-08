-- Phase 15, lane f-studio: each seat's last network reading (audit gap 103,
-- "platform console shows relay share and packet loss").
--
-- LiveKit's server API reports neither, so the browser measures them from its
-- own WebRTC stats and sends them with the connection grade it already
-- reports (reportGradeAction). Both are the latest reading, overwritten:
--
--   relayed            true when the selected ICE candidate pair goes through
--                      a TURN relay — the users a firewall pushes onto TURN.
--   packetLossPercent  inbound packets lost as a share of packets expected,
--                      0–100, across the tracks this seat receives.
--
-- NULL means "not measured yet", which every row written before this file
-- is, and the health panel counts only measured seats.
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified names: they land
-- in the connection's schema (ibgram_app).

ALTER TABLE "StudioParticipant" ADD COLUMN IF NOT EXISTS "relayed" BOOLEAN;
ALTER TABLE "StudioParticipant" ADD COLUMN IF NOT EXISTS "packetLossPercent" DOUBLE PRECISION;
