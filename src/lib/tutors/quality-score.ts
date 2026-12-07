/**
 * The tutor quality score.
 *
 * PURE on purpose: plain functions over plain numbers, no Prisma, no
 * `server-only`, no clock. The database side lives in
 * `src/app/admin/_lib/quality.ts`; this file is the arithmetic, so it can be
 * unit-tested exhaustively and reused anywhere (a job, a report, a tutor-facing
 * "how you're doing" panel) without dragging a database connection along.
 *
 * ── How absence is handled, because it is the whole design ──────────────────
 *
 * A tutor with no reviews yet is not a bad tutor; they are an unmeasured one.
 * Every component therefore returns `number | null`, where `null` means "we
 * could not measure this", and the final score is the weighted mean over the
 * MEASURED components only — the weights are renormalised across whatever was
 * measurable. So a tutor with no reviews is scored on the other components as
 * if the review term had never been part of the formula, rather than scoring a
 * zero for it. The unmeasured keys come back in `missingInputs` so a caller can
 * say "band 4 from three of seven inputs" instead of implying it knows more
 * than it does.
 *
 * Two consequences worth stating out loud:
 *   • Scoring absence as 0 would have made every new tutor band 1, which is a
 *     ranking board that only tells you who joined recently.
 *   • With nothing at all measurable the score is the neutral midpoint (band
 *     4), not the floor and not the ceiling. "We don't know" is the honest
 *     answer, and `missingInputs` carries all seven keys to prove it.
 */

/** The seven scored components, in the order they are weighted. */
export const QUALITY_COMPONENTS = [
  "verification",
  "completeness",
  "response",
  "conversion",
  "attendance",
  "review",
  /**
   * Phase 8. How well the teaching itself went: completion, punctuality, note
   * quality, class attendance and published reviews, computed by
   * `src/lib/sessions/quality.ts` and passed in as a tally.
   *
   * A component of its own rather than folded into `attendance`, which is
   * sourced from demo bookings and means something different — a tutor who
   * turns up to demos and then runs ragged lessons should not be able to hide
   * inside one number. Unmeasured for any tutor who has taught nothing, and an
   * unmeasured component leaves the formula entirely rather than scoring zero.
   */
  "teaching",
] as const;

export type QualityComponent = (typeof QUALITY_COMPONENTS)[number];

/** Complaints are a penalty rather than a component, so they get their own key. */
export const COMPLAINTS_INPUT = "complaints";

/** Every input this function can report as unmeasured. */
export type QualityInputKey = QualityComponent | typeof COMPLAINTS_INPUT;

/**
 * A measured fraction kept as a numerator and a denominator rather than a
 * ratio, because `0` and `0 / 0` must not collapse into the same number: one is
 * a tutor who converted none of ten demos, the other is a tutor who has not had
 * a demo yet. Flattening them is exactly the bug this module exists to avoid.
 */
export type Tally = {
  n: number | null | undefined;
  of: number | null | undefined;
};

/**
 * Where a tutor's documents stand.
 *
 * `"none"` (never submitted anything) is deliberately NOT a score of zero — it
 * is unmeasured. `"rejected"` is a real negative finding and does score zero.
 */
export type VerificationState =
  | "approved"
  | "partial"
  | "pending"
  | "more-needed"
  | "rejected"
  | "none";

export type QualityInputs = {
  /** Document verification state. Anything unrecognised counts as unmeasured. */
  verification?: VerificationState | string | null;
  /** Profile fields filled, out of the fields the checklist asks for. */
  completeness?: Tally | null;
  /** Median minutes from a student's message to this tutor's reply. Lower is better. */
  medianResponseMinutes?: number | null;
  /** Demo requests that ended delivered, out of those that reached an outcome. */
  conversion?: Tally | null;
  /** Booked sessions that actually happened, out of those that came due. */
  attendance?: Tally | null;
  /** Mean published review rating on the 1–5 scale, and how many reviews it came from. */
  review?: { average?: number | null; count?: number | null } | null;
  /**
   * Phase 8 teaching quality as a tally, from `toQualityTally()` in
   * `src/lib/sessions/quality.ts`.
   *
   * A tally rather than a 0-100 score so the small-sample prior still applies:
   * passing `{ n: score, of: 100 }` would claim a hundred observations and
   * defeat the shrinkage that stops a tutor with two classes looking proven.
   */
  teaching?: Tally | null;
  /** Upheld complaints in the window. Fewer is better; `null` is unmeasured. */
  complaints?: number | null;
};

export type QualityResult = {
  /** Always 1–7. BandStrip renders a 0 or an 8 as nothing, so neither may escape. */
  band: number;
  /** 0–1, after the complaint penalty. */
  score: number;
  /** Per-component 0–1, or `null` where the input could not be measured. */
  componentScores: Record<QualityComponent, number | null>;
  /** 0–`MAX_COMPLAINT_PENALTY`, subtracted from the weighted mean. */
  complaintPenalty: number;
  /**
   * Which inputs were unmeasured, in a fixed order so the stored Json value is
   * stable and an audit diff only moves when the measurement actually changed.
   */
  missingInputs: QualityInputKey[];
};

/**
 * Weights, summing to 1. Trust carries the most because an unverified tutor on
 * a marketplace is a liability no amount of punctuality offsets; the two
 * outcome measures (did the demo convert, did the session happen) come next
 * because they are the only components a tutor cannot talk their way into.
 */
export const QUALITY_WEIGHTS: Record<QualityComponent, number> = {
  verification: 0.19,
  conversion: 0.15,
  attendance: 0.15,
  /**
   * Phase 8 teaching quality, weighted level with attendance and conversion.
   *
   * Adding a seventh component means the other six had to come down, and they
   * were scaled so that **no component's rank changed**: verification is still
   * highest, review still lowest, and conversion/attendance are still level
   * with each other as they were at 0.18. A rebalance that reshuffled the
   * order would move tutors relative to one another for a reason that has
   * nothing to do with their teaching, and nobody would be able to explain
   * their new position.
   *
   * Scores will still shift, because a real signal has entered the formula.
   * That is the point of the Phase 8 line "feeding the Phase 3 score" — but it
   * shifts because of teaching, not because of arithmetic.
   */
  teaching: 0.15,
  response: 0.14,
  completeness: 0.12,
  review: 0.1,
};

/** Score when nothing was measurable: the midpoint, which lands on band 4. */
export const NEUTRAL_SCORE = 0.5;

/** Per upheld complaint, and the most complaints can take off in total. */
export const COMPLAINT_PENALTY_EACH = 0.15;
export const MAX_COMPLAINT_PENALTY = 0.45;

/** A reply inside this many minutes is as good as it gets. */
export const RESPONSE_FLOOR_MINUTES = 15;
/** At or beyond this, responsiveness scores zero. Two days. */
export const RESPONSE_CEILING_MINUTES = 2880;

/**
 * Pseudo-observations pulling a small sample toward the neutral midpoint.
 *
 * One demo that converted is not a perfect record, it is one demo. Without
 * this, the top of the board would be whoever happened to go 1-for-1 last week,
 * and the board would be useless for its actual job. Three is mild: at ten real
 * observations the shrinkage is already small.
 */
export const SMALL_SAMPLE_PRIOR = 3;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** A finite number, or null. Catches NaN, ±Infinity, null, undefined and strings. */
function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A tally as a 0–1 fraction, shrunk toward neutral, or null when there is
 * nothing to divide by.
 */
function fromTally(tally: Tally | null | undefined, prior: number): number | null {
  if (!tally || typeof tally !== "object") return null;
  const of = finite(tally.of);
  const n = finite(tally.n);
  // No denominator is the unmeasured case — not a zero. A negative or
  // fractional denominator is nonsense, so it is unmeasured too.
  if (of === null || of < 1) return null;
  // A numerator larger than the denominator would push the ratio past 1 and a
  // negative one past 0; clamping here keeps every component inside 0–1 before
  // any weighting happens.
  const hits = n === null ? 0 : Math.min(Math.max(n, 0), of);
  if (prior <= 0) return clamp01(hits / of);
  return clamp01((hits + NEUTRAL_SCORE * prior) / (of + prior));
}

const VERIFICATION_SCORES: Record<VerificationState, number> = {
  approved: 1,
  // Some documents cleared, others are still outstanding.
  partial: 0.65,
  // Submitted and waiting on us. A review queue backlog is our delay, not the
  // tutor's failing, so this sits well above zero.
  pending: 0.4,
  "more-needed": 0.25,
  // A reviewer looked and said no. This is the one verification state that is a
  // real negative finding, so it is the one that scores zero.
  rejected: 0,
  // Never submitted anything: unmeasured, handled before this table is read.
  none: 0,
};

function verificationScore(state: QualityInputs["verification"]): number | null {
  if (typeof state !== "string") return null;
  const key = state.trim().toLowerCase();
  // "none" means no documents exist, which is an absence, not a zero.
  if (key === "none" || key === "") return null;
  // Object.hasOwn, not a plain index read: this value comes out of a free-text
  // status column, and `VERIFICATION_SCORES["__proto__"]` returns an object
  // rather than undefined. That exact shape has bitten this codebase twice.
  if (!Object.hasOwn(VERIFICATION_SCORES, key)) return null;
  return VERIFICATION_SCORES[key as VerificationState];
}

/**
 * Responsiveness, decaying on a log scale between the floor and the ceiling.
 *
 * Log rather than linear because the difference between 15 minutes and an hour
 * matters to a waiting parent far more than the difference between 20 hours and
 * 21. Monotonically decreasing in `minutes`, which is what the property test
 * pins down.
 */
function responseScore(minutes: number | null | undefined): number | null {
  const value = finite(minutes);
  // Non-finite includes Infinity. "Never replied" would be a fair zero, but
  // Infinity is not a measurement anybody took — it is a missing one.
  if (value === null) return null;
  if (value <= RESPONSE_FLOOR_MINUTES) return 1;
  if (value >= RESPONSE_CEILING_MINUTES) return 0;
  const span = Math.log(RESPONSE_CEILING_MINUTES / RESPONSE_FLOOR_MINUTES);
  return clamp01(1 - Math.log(value / RESPONSE_FLOOR_MINUTES) / span);
}

/** Mean rating on the 1–5 scale, normalised to 0–1 and shrunk toward neutral. */
function reviewScore(review: QualityInputs["review"]): number | null {
  if (!review || typeof review !== "object") return null;
  const count = finite(review.count);
  const average = finite(review.average);
  if (count === null || count < 1 || average === null) return null;
  const normalised = clamp01((Math.min(Math.max(average, 1), 5) - 1) / 4);
  return clamp01(
    (normalised * count + NEUTRAL_SCORE * SMALL_SAMPLE_PRIOR) / (count + SMALL_SAMPLE_PRIOR),
  );
}

function complaintPenaltyFor(complaints: number | null | undefined): number | null {
  const value = finite(complaints);
  if (value === null) return null;
  // A negative complaint count is nonsense and must not become a bonus.
  const upheld = Math.max(value, 0);
  return Math.min(upheld * COMPLAINT_PENALTY_EACH, MAX_COMPLAINT_PENALTY);
}

/**
 * Score to band.
 *
 * Seven equal slices, so "band 5" means the same width of score everywhere on
 * the strip and a low band is arithmetic somebody can check rather than a curve
 * they have to trust. `Math.ceil` is monotone, so floating-point jitter at a
 * boundary can move a band by one but can never reverse the ordering.
 *
 * ponytail: equal-width slices. Curve them against the real distribution once
 * there are enough computed rows to know what the distribution is.
 */
export function bandFor(score: number): number {
  const safe = Number.isFinite(score) ? score : NEUTRAL_SCORE;
  const slice = Math.ceil(clamp01(safe) * 7);
  // 1–7, never 0 and never 8: BandStrip clamps a 0 to an empty strip, which
  // reads as "no data" to anybody looking at the board.
  return Math.min(7, Math.max(1, slice));
}

export function computeQualityScore(inputs: QualityInputs | null | undefined): QualityResult {
  const given: QualityInputs = inputs && typeof inputs === "object" ? inputs : {};

  const componentScores: Record<QualityComponent, number | null> = {
    verification: verificationScore(given.verification),
    completeness: fromTally(given.completeness, 0),
    response: responseScore(given.medianResponseMinutes),
    // Outcome rates get the small-sample prior; a filled-in profile does not,
    // because 4 of 12 fields is 4 of 12 and there is no sampling involved.
    conversion: fromTally(given.conversion, SMALL_SAMPLE_PRIOR),
    attendance: fromTally(given.attendance, SMALL_SAMPLE_PRIOR),
    review: reviewScore(given.review),
    // Same prior as the other outcome rates: a tutor with three classes has
    // not yet proven anything, in either direction.
    teaching: fromTally(given.teaching, SMALL_SAMPLE_PRIOR),
  };

  const missingInputs: QualityInputKey[] = [];
  let weighted = 0;
  let measuredWeight = 0;

  for (const key of QUALITY_COMPONENTS) {
    const value = componentScores[key];
    if (value === null) {
      missingInputs.push(key);
      continue;
    }
    // Renormalising over the measured weight is the mechanism that stops an
    // absent input from acting like a zero: an unmeasured component leaves the
    // formula entirely instead of dragging the mean down.
    weighted += value * QUALITY_WEIGHTS[key];
    measuredWeight += QUALITY_WEIGHTS[key];
  }

  const penalty = complaintPenaltyFor(given.complaints);
  if (penalty === null) missingInputs.push(COMPLAINTS_INPUT);
  const complaintPenalty = penalty ?? 0;

  const base = measuredWeight > 0 ? weighted / measuredWeight : NEUTRAL_SCORE;
  // Rounded BEFORE the band is taken, so the stored band is always the band the
  // stored score maps to. Deriving the band from the unrounded value let the two
  // columns disagree at a slice boundary, which is the kind of discrepancy
  // somebody spends an afternoon on. Rounding is monotone, so this costs nothing.
  // 4dp: enough to order the board without storing float noise that makes two
  // identical tutors look different in the audit diff.
  const score = Math.round(clamp01(base - complaintPenalty) * 10_000) / 10_000;

  return {
    band: bandFor(score),
    score,
    componentScores,
    complaintPenalty,
    missingInputs,
  };
}

/** Human label for a component or for the complaints input. */
export function qualityInputLabel(key: string): string {
  const labels: Record<QualityInputKey, string> = {
    verification: "Verification",
    completeness: "Profile completeness",
    response: "Response time",
    conversion: "Demo conversion",
    attendance: "Attendance",
    review: "Reviews",
    teaching: "Teaching quality",
    complaints: "Complaints",
  };
  // Same Object.hasOwn rule: this is called with values read back out of a Json
  // column, so the key is effectively untrusted.
  return Object.hasOwn(labels, key) ? labels[key as QualityInputKey] : key;
}

/**
 * `missingInputs` as it comes back out of the `Json` column: anything at all.
 * Narrowed here rather than at each call site so the page and the recompute
 * agree on what a stored row means.
 */
export function readMissingInputs(value: unknown): QualityInputKey[] {
  if (!Array.isArray(value)) return [];
  const known = new Set<string>([...QUALITY_COMPONENTS, COMPLAINTS_INPUT]);
  return value.filter((entry): entry is QualityInputKey => typeof entry === "string" && known.has(entry));
}
