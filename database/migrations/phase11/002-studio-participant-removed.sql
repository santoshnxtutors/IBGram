-- Phase 11 moderation: a removal that sticks.
--
-- `decideJoin` has refused on a `removed` flag since the admission gate was
-- closed, but the column did not exist -- the flag was only ever a field on a
-- TypeScript type that nothing populated. So "remove this person from the
-- lesson" had no durable effect: the SFU disconnected them and the next page
-- load let them straight back in.
--
-- NOT merged into `leftAt`, deliberately. `leaveStudio` sets `leftAt` for any
-- exit, so refusing on it locked out a tutor who pressed Leave to refill a
-- glass of water -- permanently, from a lesson a family had paid for. Leaving
-- is recoverable and removal is not, and they need separate columns to stay
-- separate facts.
--
-- Additive and defaulted, so it is safe to run against a live database while
-- classes are in progress: existing rows become `false`, which is what they
-- already meant.
ALTER TABLE "StudioParticipant"
  ADD COLUMN IF NOT EXISTS "removed" BOOLEAN NOT NULL DEFAULT false;
