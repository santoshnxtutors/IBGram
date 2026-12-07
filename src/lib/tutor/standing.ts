import {
  computeQualityScore,
  qualityInputLabel,
  QUALITY_COMPONENTS,
  QUALITY_WEIGHTS,
  RESPONSE_CEILING_MINUTES,
  RESPONSE_FLOOR_MINUTES,
  type QualityComponent,
  type QualityInputs,
  type Tally,
} from "@/lib/tutors/quality-score";

/**
 * The standing panel: four measures, each with the one sentence that moves it.
 *
 * Pure. No Prisma, no `server-only`, no clock.
 *
 * ## Why a tutor gets to see this at all
 *
 * A tutor's livelihood depends on being chosen, and today they cannot see why
 * they were not. Opaque ranking is how a marketplace loses its best suppliers —
 * not because the ranking is wrong, but because nobody can argue with it. So
 * every measure here comes with what it was measured from and what would change
 * it.
 *
 * ## The scoring is borrowed, never re-derived
 *
 * Quality and reply speed come out of `src/lib/tutors/quality-score.ts` — the
 * same function the admin board scores on, called here rather than
 * reimplemented. If this file had its own response curve, a tutor could read
 * "9h avg, band 5" on their own page and be ranked as something else on ours,
 * and both numbers would be defensible. One function, one answer.
 *
 * Punctuality is the one measure that is NOT taken from the quality score, and
 * on purpose: the score's `attendance` is demo-booking attendance, which is a
 * different fact from whether a tutor started the class they were booked for.
 * It is also the one measure shown as a plain ratio with no small-sample prior,
 * because the sentence under it says "on time in 23 of your last 25" — and a
 * shrunk ratio would make that sentence a lie.
 *
 * ## Missing inputs
 *
 * **A new tutor scores null, not zero.** Every measure is `number | null`, a
 * null renders as "not measured yet" with the action that starts measuring it,
 * and nothing is averaged over a figure nobody has. Scoring absence as zero
 * would put every tutor who joined this week at the bottom of a board that then
 * only tells you who is new.
 */

export type StandingMeasureKey = "quality" | "punctuality" | "response" | "profile";

/**
 * Why the sentence says what it says.
 *
 * Carried as a key as well as prose so a surface — and a test — can assert that
 * the action matches the state of the measure without matching on English.
 */
export type NextActionKind = "unmeasured" | "improve" | "ceiling";

export type StandingMeasure = {
  key: StandingMeasureKey;
  label: string;
  /**
   * The measure's own natural number, or null when unmeasured. A ratio for
   * punctuality and profile, the 0–1 score for quality, MINUTES for response.
   */
  value: number | null;
  /** 1–7 for quality, null for the rest. The one place the IB band survives. */
  band: number | null;
  /** 0–1 for the three track meters, null for quality. */
  track: number | null;
  /** "Band 5" · "92%" · "9h avg" · "100%" · "Not measured yet" */
  display: string;
  nextAction: string;
  nextActionKind: NextActionKind;
};

export type StandingInputs = {
  /** Everything the admin quality score is computed from. */
  quality?: QualityInputs | null;
  /** Classes started on time, out of the classes that came due. */
  punctuality?: Tally | null;
  /** Median minutes to reply. Falls back to the one inside `quality`. */
  medianResponseMinutes?: number | null;
  /** Profile fields filled, out of the fields asked for. Falls back likewise. */
  profile?: Tally | null;
};

export type Standing = {
  measures: StandingMeasure[];
  /** The keys that could not be measured, for "3 of 4 measured" copy. */
  unmeasured: StandingMeasureKey[];
};

export const STANDING_LABELS: Record<StandingMeasureKey, string> = {
  quality: "Quality",
  punctuality: "Punctuality",
  response: "Reply speed",
  profile: "Profile",
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A tally as a plain ratio, or null when there is nothing to divide by. */
function ratio(tally: Tally | null | undefined): { hits: number; of: number; value: number } | null {
  if (!tally || typeof tally !== "object") return null;
  const of = finite(tally.of);
  const n = finite(tally.n);
  if (of === null || of < 1) return null;
  const hits = Math.min(Math.max(n ?? 0, 0), of);
  return { hits, of, value: hits / of };
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** "45m avg" · "9h avg" · "2d avg" — the unit a person would say out loud. */
function durationLabel(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)}m avg`;
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)}h avg`;
  return `${Math.round(minutes / (60 * 24))}d avg`;
}

/**
 * The input a tutor should go and fix next.
 *
 * The highest-weighted UNMEASURED component first — an input nobody has is a
 * bigger lever than an input that is merely low, because it is currently
 * carrying no weight at all. Falling back to the weakest measured one.
 */
function weakestQualityInput(
  componentScores: Record<QualityComponent, number | null>,
): { key: QualityComponent; measured: boolean } | null {
  const byWeight = [...QUALITY_COMPONENTS].sort((a, b) => QUALITY_WEIGHTS[b] - QUALITY_WEIGHTS[a]);

  const missing = byWeight.find((key) => componentScores[key] === null);
  if (missing) return { key: missing, measured: false };

  let worst: QualityComponent | null = null;
  for (const key of byWeight) {
    const value = componentScores[key];
    if (value === null) continue;
    if (worst === null || value < componentScores[worst]!) worst = key;
  }
  return worst === null ? null : { key: worst, measured: true };
}

function qualityMeasure(inputs: QualityInputs | null | undefined): StandingMeasure {
  const result = computeQualityScore(inputs);
  const measured = QUALITY_COMPONENTS.some((key) => result.componentScores[key] !== null);

  if (!measured) {
    const first = weakestQualityInput(result.componentScores);
    return {
      key: "quality",
      label: STANDING_LABELS.quality,
      // Null, NOT the neutral band `computeQualityScore` falls back to. That
      // fallback is right for a board that must rank everybody; showing it to
      // the tutor as "Band 4" would be inventing a result for a measurement
      // nobody has taken.
      value: null,
      band: null,
      track: null,
      display: "Not scored yet",
      nextAction: first
        ? `Nothing is measured yet. ${qualityInputLabel(first.key)} is the quickest to start.`
        : "Nothing is measured yet.",
      nextActionKind: "unmeasured",
    };
  }

  const weakest = weakestQualityInput(result.componentScores);

  let nextAction: string;
  let nextActionKind: NextActionKind;
  if (result.band >= 7) {
    nextAction = "Band 7. There is nothing above this.";
    nextActionKind = "ceiling";
  } else if (weakest && !weakest.measured) {
    nextAction = `${qualityInputLabel(weakest.key)} is not measured yet — adding it is what moves the band.`;
    nextActionKind = "improve";
  } else if (weakest) {
    nextAction = `Your weakest input is ${qualityInputLabel(weakest.key)}. Raising it raises the band.`;
    nextActionKind = "improve";
  } else {
    nextAction = "Keep teaching — the band follows the inputs below.";
    nextActionKind = "improve";
  }

  return {
    key: "quality",
    label: STANDING_LABELS.quality,
    value: result.score,
    band: result.band,
    track: null,
    display: `Band ${result.band}`,
    nextAction,
    nextActionKind,
  };
}

function punctualityMeasure(tally: Tally | null | undefined): StandingMeasure {
  const found = ratio(tally);
  if (!found) {
    return {
      key: "punctuality",
      label: STANDING_LABELS.punctuality,
      value: null,
      band: null,
      track: null,
      display: "Not measured yet",
      nextAction: "No classes have come due yet, so there is nothing to measure.",
      nextActionKind: "unmeasured",
    };
  }

  const missed = found.of - found.hits;
  return {
    key: "punctuality",
    label: STANDING_LABELS.punctuality,
    value: found.value,
    band: null,
    track: found.value,
    display: percent(found.value),
    nextAction:
      missed === 0
        ? `On time for all ${found.of} of your last ${found.of} classes.`
        : `Late or absent for ${missed} of your last ${found.of} classes. Every class you start on time moves this up.`,
    nextActionKind: missed === 0 ? "ceiling" : "improve",
  };
}

function responseMeasure(minutes: number | null): StandingMeasure {
  // Scored by `computeQualityScore`, not by a curve of this file's own — the
  // log decay, the floor and the ceiling all belong to one place.
  const track = computeQualityScore({ medianResponseMinutes: minutes }).componentScores.response;

  if (track === null || minutes === null) {
    return {
      key: "response",
      label: STANDING_LABELS.response,
      value: null,
      band: null,
      track: null,
      display: "Not measured yet",
      nextAction: "No replies measured yet. Answering a student message starts this.",
      nextActionKind: "unmeasured",
    };
  }

  if (minutes <= RESPONSE_FLOOR_MINUTES) {
    return {
      key: "response",
      label: STANDING_LABELS.response,
      value: minutes,
      band: null,
      track,
      display: durationLabel(minutes),
      nextAction: `Replying inside ${RESPONSE_FLOOR_MINUTES} minutes. Nothing faster counts for more.`,
      nextActionKind: "ceiling",
    };
  }

  return {
    key: "response",
    label: STANDING_LABELS.response,
    value: minutes,
    band: null,
    track,
    display: durationLabel(minutes),
    nextAction:
      minutes >= RESPONSE_CEILING_MINUTES
        ? `Replies are taking ${durationLabel(minutes).replace(" avg", "")} or more, which scores nothing. This is the measure that moves fastest.`
        : `Replying in ${durationLabel(minutes).replace(" avg", "")}. Under ${RESPONSE_FLOOR_MINUTES} minutes is the top of this track.`,
    nextActionKind: "improve",
  };
}

function profileMeasure(tally: Tally | null | undefined): StandingMeasure {
  const found = ratio(tally);
  if (!found) {
    return {
      key: "profile",
      label: STANDING_LABELS.profile,
      value: null,
      band: null,
      track: null,
      display: "Not measured yet",
      nextAction: "The profile checklist has not been scored yet.",
      nextActionKind: "unmeasured",
    };
  }

  const left = found.of - found.hits;
  return {
    key: "profile",
    label: STANDING_LABELS.profile,
    value: found.value,
    band: null,
    track: found.value,
    display: percent(found.value),
    nextAction:
      left === 0
        ? "Complete."
        : `${found.hits} of ${found.of} profile fields filled. ${left} to go.`,
    nextActionKind: left === 0 ? "ceiling" : "improve",
  };
}

/**
 * The four measures, in the order the panel reads top to bottom.
 *
 * Quality first because it is the one a student sees; profile last because it
 * is the one entirely within the tutor's control, which makes it the most
 * reassuring place for the eye to stop.
 */
export function tutorStanding(inputs: StandingInputs | null | undefined): Standing {
  const given: StandingInputs = inputs && typeof inputs === "object" ? inputs : {};

  const responseMinutes =
    finite(given.medianResponseMinutes) ?? finite(given.quality?.medianResponseMinutes) ?? null;
  const profileTally = given.profile ?? given.quality?.completeness ?? null;

  const measures: StandingMeasure[] = [
    qualityMeasure(given.quality),
    punctualityMeasure(given.punctuality),
    responseMeasure(responseMinutes),
    profileMeasure(profileTally),
  ];

  return {
    measures,
    unmeasured: measures.filter((m) => m.value === null).map((m) => m.key),
  };
}
