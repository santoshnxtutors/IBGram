-- Phase 8: teaching quality joins the Phase 3 tutor score.
--
-- One additive column. `TutorQuality` holds a per-component breakdown so the
-- board can explain a score rather than just assert it, and Phase 8 adds a
-- seventh component: completion, punctuality, lesson-note quality and class
-- attendance over the tutor's recent taught classes.
--
-- Without this column the board would show six of seven components and the
-- seventh would silently vanish from the "why" panel — which is worse than not
-- having it, because a score nobody can account for is a score nobody trusts.
--
-- Safe to run twice: `IF NOT EXISTS`.
--
-- ## Why the default is 0 and that is not a verdict
--
-- `DEFAULT 0` fills existing rows, and 0 would be the WORST possible teaching
-- score if anything read it as one. Nothing does. The score is recomputed from
-- `missingInputs`, and a tutor who has taught nothing has `teaching` in that
-- list — so the component is dropped from the weighted mean entirely rather
-- than counted as zero. The column is a cache of the last computation, never
-- an input to the next one.
--
-- Recompute after applying this, or every existing row will report a stale
-- breakdown that omits teaching until each tutor is next touched:
--
--   open /admin/quality and use "Recompute", or run the recompute action.

ALTER TABLE "TutorQuality"
  ADD COLUMN IF NOT EXISTS "teachingScore" DOUBLE PRECISION NOT NULL DEFAULT 0;
