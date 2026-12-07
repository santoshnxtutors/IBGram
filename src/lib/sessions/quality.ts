import { type AttendanceStatus, attendanceBand } from "./attendance";
import type { CancellationReason } from "./cancellation";
import type { Tally } from "@/lib/tutors/quality-score";

/**
 * The teaching-quality score.
 *
 * Phase 8 names it: "completion, punctuality, note quality, attendance and
 * review bands feeding the Phase 3 score". This file is the arithmetic and
 * nothing else — no Prisma, no `server-only`, no clock, no money. The caller
 * reads the rows and passes them in, which is what makes every band below
 * testable in isolation; the combinations are the substance, exactly as in
 * `./attendance.ts`.
 *
 * ── Absence is the whole design ────────────────────────────────────────────
 *
 * A tutor nobody has watched teach is not a bad tutor, and the difference
 * between "measured at zero" and "not measured" is the difference between a
 * finding and a guess. So:
 *
 *   • `score` is `number | null`. `null` means no band was measurable at all.
 *     A new tutor ranked bottom of a board on no evidence is a real harm — it
 *     costs them work — and a score of 0 is a verdict the data does not
 *     support. Callers can see the difference because the type makes them.
 *   • Each band states a MINIMUM SAMPLE. Under it the band is excluded and the
 *     remaining weights are renormalised, so a thin sample narrows what the
 *     score claims rather than dragging it down. One cancelled class out of
 *     one is not a 0% completion rate.
 *   • Every band comes back with its own score, sample, weight and a sentence
 *     in plain words. An opaque 72 that nobody can take apart is useless the
 *     moment a tutor asks why — and they do ask, because this number decides
 *     who gets offered work.
 *
 * ── No money ──────────────────────────────────────────────────────────────
 *
 * Deliberately none. Nothing here multiplies a rate, so there is no `Decimal`
 * and no float to drift. If a future band ever needs a rate it takes it as a
 * `string` and converts with `@/lib/money/decimal`, like `./attendance.ts` —
 * a `number` rate in this file would be the first floating-point money in the
 * sessions layer.
 */

/** The five bands, in the order they are weighted and displayed. */
export const TEACHING_QUALITY_BANDS = [
  "completion",
  "punctuality",
  "notes",
  "attendance",
  "reviews",
] as const;

export type TeachingQualityBand = (typeof TEACHING_QUALITY_BANDS)[number];

/**
 * Weights, summing to 1.
 *
 * Completion carries the most because it is the one band a tutor cannot talk
 * their way into: either the class happened or it did not. Notes and reviews
 * sit lowest — a note is written by the person being scored, and a review is
 * written by whoever felt strongly enough to leave one.
 */
export const TEACHING_QUALITY_WEIGHTS: Record<TeachingQualityBand, number> = {
  completion: 0.3,
  punctuality: 0.2,
  notes: 0.15,
  attendance: 0.2,
  reviews: 0.15,
};

/**
 * The minimum observations a band needs before it is allowed to score.
 *
 * Per band rather than one global number, because the bands do not cost the
 * same to observe. Five taught classes is a fortnight of a normal timetable;
 * five published reviews can take a year, and holding reviews to the same bar
 * would leave the band permanently unmeasured for almost everybody.
 *
 * These are small on purpose. The job is to refuse a CONFIDENT score on a
 * sample of one or two, not to withhold the score until a tutor has a
 * semester behind them.
 */
export const TEACHING_QUALITY_MINIMUM_SAMPLE: Record<TeachingQualityBand, number> = {
  completion: 5,
  punctuality: 5,
  notes: 3,
  attendance: 5,
  reviews: 3,
};

/** Started within this many minutes of the slot: on time, no penalty. */
export const PUNCTUALITY_GRACE_MINUTES = 5;

/**
 * Minutes late at which punctuality scores zero, for an ordinary hour.
 *
 * Half the lesson. Scaled DOWN for a shorter class in `punctualityFor` below:
 * ten minutes late into a thirty-minute class costs a third of the lesson, and
 * a fixed thirty-minute floor would score that the same as ten minutes into a
 * two-hour class.
 */
export const PUNCTUALITY_ZERO_MINUTES = 30;

/**
 * A `topicsCovered` shorter than this is a tick in a box, not a note.
 *
 * ponytail: a character count, not a readability measure. It catches "ok" and
 * "done", which is the abuse that actually happens. Upgrade to something that
 * reads the text only if someone starts padding.
 */
export const NOTE_SUBSTANCE_CHARS = 20;

/**
 * Which review rows count.
 *
 * `TutorReview.status` is this schema's `ContentStatus` enum, and `published`
 * is its approved state. Filtered HERE rather than trusted from the caller:
 * "approved reviews only" is a rule of this score, and a rule enforced in the
 * query is a rule that silently stops applying the day somebody writes a
 * second query.
 */
export const APPROVED_REVIEW_STATUS = "published";

/**
 * One session, as the caller reads it off `TeachingSession`.
 *
 * `status` is a plain `string` because the column is a plain `String` — the
 * union lives in `src/app/admin/_lib/sessions-shared.ts`, and importing it
 * here would point `src/lib` at `src/app`. An unrecognised status is counted
 * in no band at all, which is the honest treatment of a value this module does
 * not understand.
 */
export type QualitySession = {
  /** "scheduled" | "completed" | "cancelled" | "no_show" | "rescheduled" */
  status: string;
  /** UTC, as stored. Only ever subtracted from `startedAt`, never rendered. */
  scheduledAt: Date;
  /** `TeachingSession.durationMinutes`. Scales the punctuality penalty. */
  durationMinutes?: number | null;
  /**
   * When the tutor actually started. Null for a class that never started AND
   * for one nobody recorded — the two are indistinguishable in the column, so
   * neither may be read as "late". Absent is absent.
   */
  startedAt?: Date | null;
  /**
   * Who caused a cancellation, already resolved by the caller.
   *
   * The schema stores `cancelledById`, a user id, so the caller maps it:
   * the tutor's own user id -> "tutor", the student's -> "student", anyone
   * else (staff) -> "operations". Null when the row does not say, and null
   * must never be read as the tutor's fault — see `completionFor`.
   */
  cancelledBy?: CancellationReason | null;
  /** The tutor's `LessonNote` for this session, when there is one. */
  note?: { topicsCovered?: string | null; homework?: string | null } | null;
  /** The STUDENT's attendance mark. The tutor's own is the completion band. */
  studentAttendance?: AttendanceStatus | null;
};

export type QualityReview = {
  /** 1-5, as stored. */
  rating?: number | null;
  /** `TutorReview.status`. Only `published` counts. */
  status?: string | null;
};

export type TeachingQualityInput = {
  /**
   * The sessions in the window being scored.
   *
   * The caller decides the window and filters to sessions that have come due —
   * a confirmed class next Tuesday is not an incomplete one, and counting it
   * would punish a tutor for having a full calendar. That is why this function
   * takes no `now`: given the same rows it returns the same score, which is
   * what makes a disputed number re-checkable.
   */
  sessions?: readonly QualitySession[] | null;
  reviews?: readonly QualityReview[] | null;
};

export type BandResult = {
  /** 0-1, or null when this band was not measurable. */
  score: number | null;
  /** Observations it came from. Reported even when the band was excluded. */
  sample: number;
  /** The minimum this band needs to score. */
  minimum: number;
  /** The weight it actually carried, after renormalising. 0 when excluded. */
  weight: number;
  /** Why it scored what it scored, or why it could not. For a dispute. */
  explanation: string;
};

export type TeachingQualityResult = {
  /**
   * 0-100, or null when no band was measurable.
   *
   * An integer: this is read as a percentage by people, and storing 71.8392
   * invites two identical tutors to look different in an audit diff.
   * `Math.round` is monotone, so the ordering of the board is unchanged.
   */
  score: number | null;
  /** Every band, always all five, measured or not. */
  bands: Record<TeachingQualityBand, BandResult>;
  /** The bands left out, in `TEACHING_QUALITY_BANDS` order. */
  excluded: TeachingQualityBand[];
  /** Sessions that counted toward at least one band. */
  sessionsConsidered: number;
};

/** A finite number, or null. Catches NaN, ±Infinity, null, undefined, strings. */
function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** A real `Date`, or null. An `Invalid Date` is not a measurement. */
function instant(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Completion: did the classes happen?
 *
 * The denominator is only the sessions whose outcome the TUTOR owns:
 *
 *   • `completed` — delivered.
 *   • `no_show` — also delivered. `resolveAttendance` writes this status when
 *     the tutor was present and the student was not; the tutor taught nothing
 *     but they turned up, held the hour and were paid for it. Scoring it
 *     against them would mean a tutor's rating fell every time a family slept
 *     in.
 *   • `cancelled` BY THE TUTOR — counts against. This is the band's point.
 *
 * Everything else is excluded from the denominator entirely, not scored as a
 * miss:
 *
 *   • `cancelled` by the student, by operations, or by nobody the row names.
 *     A family cancelling is not a fact about the tutor, and an unattributed
 *     cancellation is an unknown — reading null as "the tutor's fault" would
 *     silently punish every tutor whose row predates the attribution.
 *   • `scheduled` — not resolved yet.
 *   • `rescheduled` — the replacement row is the one that happened. Counting
 *     both would charge the tutor twice for one move, which is how a tutor who
 *     accommodates a family ends up scoring worse than one who refuses.
 */
function completionFor(sessions: readonly QualitySession[]): { delivered: number; of: number } {
  let delivered = 0;
  let of = 0;

  for (const session of sessions) {
    if (session.status === "completed" || session.status === "no_show") {
      delivered += 1;
      of += 1;
      continue;
    }
    if (session.status === "cancelled" && session.cancelledBy === "tutor") {
      of += 1;
    }
  }

  return { delivered, of };
}

/**
 * One session's punctuality, 0-1, or null when there is nothing to measure.
 *
 * Linear between the grace period and the zero point, not logarithmic: what a
 * late start costs is the lesson time it eats, and that is linear. (Response
 * time in the Phase 3 score decays on a log scale for the opposite reason —
 * there, the first fifteen minutes of a parent's wait matter far more than the
 * twentieth hour.)
 *
 * Starting EARLY scores a full 1 and never more. There is no credit above the
 * ceiling, because a score you can raise by starting twenty minutes early is a
 * score that tells tutors to start twenty minutes early.
 */
function punctualityFor(session: QualitySession): number | null {
  const startedAt = instant(session.startedAt);
  const scheduledAt = instant(session.scheduledAt);
  // No start time is the unmeasured case and must never be the late case. The
  // column is null both for a class that never ran and for one whose start
  // nobody clicked, and neither is evidence of lateness.
  if (!startedAt || !scheduledAt) return null;
  // A cancelled class that still has a start time is a contradiction in the
  // row; only a class the tutor actually delivered has a punctuality to score.
  if (session.status !== "completed" && session.status !== "no_show") return null;

  const minutesLate = (startedAt.getTime() - scheduledAt.getTime()) / 60_000;
  if (minutesLate <= PUNCTUALITY_GRACE_MINUTES) return 1;

  const duration = finite(session.durationMinutes);
  // Scaled to the lesson, floored just above the grace period so the band can
  // never divide by zero or invert on a one-minute "session".
  const zeroAt = Math.max(
    PUNCTUALITY_GRACE_MINUTES + 1,
    duration !== null && duration > 0
      ? Math.min(PUNCTUALITY_ZERO_MINUTES, duration / 2)
      : PUNCTUALITY_ZERO_MINUTES,
  );
  if (minutesLate >= zeroAt) return 0;

  return clamp01(
    1 - (minutesLate - PUNCTUALITY_GRACE_MINUTES) / (zeroAt - PUNCTUALITY_GRACE_MINUTES),
  );
}

/**
 * One session's note, 0-1.
 *
 * Only ever called for `completed` sessions — see `computeTeachingQuality`.
 * "No note on a class that never happened" is not a deficiency, and a band
 * that counted it would punish a tutor for a family's cancellation twice: once
 * in completion, once here.
 *
 * Additive rather than a table, because the two facts are independent: what
 * was taught, and what was set to do next. A note with topics and no homework
 * is a good note (0.7) — plenty of lessons do not set homework — and the
 * difference between that and nothing at all is the difference this band
 * exists to show.
 */
function noteScoreFor(session: QualitySession): number {
  const note = session.note;
  if (!note || typeof note !== "object") return 0;

  const topics = hasText(note.topicsCovered) ? note.topicsCovered.trim() : "";
  if (topics.length === 0) return 0;

  // A note has to say something. "ok" is a tick in a box, and a parent reading
  // it learns nothing about their child's lesson.
  const topicScore = topics.length >= NOTE_SUBSTANCE_CHARS ? 0.7 : 0.35;
  const homeworkScore = hasText(note.homework) ? 0.3 : 0;
  return clamp01(topicScore + homeworkScore);
}

/**
 * Student attendance, as a band.
 *
 * Reuses `attendanceBand` from `./attendance.ts` rather than recomputing a
 * rate: that function already encodes this codebase's answer to "how few
 * classes is too few to judge" and already returns null below it.
 *
 * `late` counts as attended, consistent with `resolveAttendance` — the class
 * happened and the student was in it. `excused` leaves the denominator
 * entirely: an agreed absence is the system working, not a missed class, and
 * counting it would mean a tutor scored worse for a student's hospital stay.
 *
 * This band is a signal about the TUTOR only in aggregate, and only weakly: no
 * tutor controls whether a ten-year-old logs on. It is in the score because a
 * tutor whose students quietly stop coming is a real pattern worth surfacing,
 * and it is weighted accordingly rather than treated as the tutor's own
 * attendance.
 */
function attendanceFor(sessions: readonly QualitySession[]): { attended: number; of: number } {
  let attended = 0;
  let of = 0;

  for (const session of sessions) {
    const mark = session.studentAttendance;
    if (mark === "present" || mark === "late") {
      attended += 1;
      of += 1;
      continue;
    }
    if (mark === "absent") of += 1;
  }

  return { attended, of };
}

/** Approved reviews only, normalised from the 1-5 column to 0-1. */
function reviewsFor(reviews: readonly QualityReview[]): { mean: number | null; count: number } {
  let total = 0;
  let count = 0;

  for (const review of reviews) {
    if (review.status !== APPROVED_REVIEW_STATUS) continue;
    const rating = finite(review.rating);
    // A review row with no rating is not a 1-star review. The column has a
    // default, but a null arriving from a widened query must not become the
    // floor of the scale.
    if (rating === null) continue;
    // Clamped to the scale the column documents, so a bad row cannot push the
    // band outside 0-1 before any weighting happens.
    total += (Math.min(Math.max(rating, 1), 5) - 1) / 4;
    count += 1;
  }

  return { mean: count > 0 ? total / count : null, count };
}

/**
 * The teaching-quality score for one tutor.
 *
 * Returns a result in every case, including the "we know nothing" case — where
 * `score` is null and all five bands carry their own explanation. Returning
 * null for the whole object would have been the obvious shape and the wrong
 * one: the surface still has to tell a new tutor WHY they have no score, and
 * "no result" cannot say which bands were thin.
 */
export function computeTeachingQuality(
  input: TeachingQualityInput | null | undefined,
): TeachingQualityResult {
  const given: TeachingQualityInput = input && typeof input === "object" ? input : {};
  const sessions = Array.isArray(given.sessions) ? given.sessions.filter(Boolean) : [];
  const reviews = Array.isArray(given.reviews) ? given.reviews.filter(Boolean) : [];

  const completion = completionFor(sessions);

  const punctualityScores = sessions
    .map(punctualityFor)
    .filter((value): value is number => value !== null);

  // Notes are scored over DELIVERED classes only — `completed`, not `no_show`:
  // there is nothing to write up about a lesson the student never joined.
  const notedSessions = sessions.filter((session) => session.status === "completed");
  const noteScores = notedSessions.map(noteScoreFor);

  const attendance = attendanceFor(sessions);
  const attendanceResult = attendanceBand({
    attended: attendance.attended,
    total: attendance.of,
    minimumForScore: TEACHING_QUALITY_MINIMUM_SAMPLE.attendance,
  });

  const reviewStats = reviewsFor(reviews);

  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;

  /**
   * Each band as a measured score and a sample size. The sample is what the
   * minimum is tested against below — never the length of the input array, so
   * a tutor with forty cancelled-by-the-family classes does not get a
   * confident completion score off a denominator of zero.
   */
  const measured: Record<TeachingQualityBand, { score: number | null; sample: number; detail: string }> = {
    completion: {
      score: completion.of > 0 ? clamp01(completion.delivered / completion.of) : null,
      sample: completion.of,
      detail: `${completion.delivered} of ${completion.of} classes the tutor was answerable for were delivered`,
    },
    punctuality: {
      score: punctualityScores.length > 0 ? clamp01(mean(punctualityScores)) : null,
      sample: punctualityScores.length,
      detail: `${punctualityScores.length} classes have a recorded start time`,
    },
    notes: {
      score: noteScores.length > 0 ? clamp01(mean(noteScores)) : null,
      sample: noteScores.length,
      detail: `${noteScores.filter((value) => value > 0).length} of ${noteScores.length} completed classes have a lesson note`,
    },
    attendance: {
      // `attendanceBand` returns null below its own minimum, which is the same
      // number passed in above — so the sample gate below and the band agree.
      score: attendanceResult ? clamp01(attendanceResult.rate / 100) : null,
      sample: attendance.of,
      detail: attendanceResult
        ? `students attended ${attendanceResult.rate}% of marked classes (${attendanceResult.band})`
        : `${attendance.attended} of ${attendance.of} marked classes were attended`,
    },
    reviews: {
      score: reviewStats.mean,
      sample: reviewStats.count,
      detail: `${reviewStats.count} approved reviews`,
    },
  };

  // First pass: decide what is measurable, and total the weight it carries. The
  // weights are renormalised over that total, which is the mechanism that keeps
  // an absent band from acting like a zero.
  const included: TeachingQualityBand[] = [];
  const excluded: TeachingQualityBand[] = [];
  let measuredWeight = 0;

  for (const band of TEACHING_QUALITY_BANDS) {
    const minimum = TEACHING_QUALITY_MINIMUM_SAMPLE[band];
    if (measured[band].score !== null && measured[band].sample >= minimum) {
      included.push(band);
      measuredWeight += TEACHING_QUALITY_WEIGHTS[band];
      continue;
    }
    excluded.push(band);
  }

  const bands = {} as Record<TeachingQualityBand, BandResult>;
  let weighted = 0;

  for (const band of TEACHING_QUALITY_BANDS) {
    const { score, sample, detail } = measured[band];
    const minimum = TEACHING_QUALITY_MINIMUM_SAMPLE[band];
    const isIncluded = included.includes(band);
    const weight = isIncluded && measuredWeight > 0 ? TEACHING_QUALITY_WEIGHTS[band] / measuredWeight : 0;

    if (isIncluded) weighted += score! * weight;

    bands[band] = {
      score: isIncluded ? score : null,
      sample,
      minimum,
      weight,
      explanation: isIncluded
        ? `${detail}.`
        : sample === 0
          ? `Not scored: nothing to measure yet (${detail}).`
          : `Not scored: ${sample} of the ${minimum} observations this band needs (${detail}).`,
    };
  }

  return {
    // Null, not zero, and not a neutral midpoint either. Zero is a verdict;
    // a midpoint is a claim that the tutor is average. Neither is supported by
    // an empty record.
    score: included.length > 0 ? Math.round(clamp01(weighted) * 100) : null,
    bands,
    excluded,
    sessionsConsidered: sessions.length,
  };
}

/**
 * The score as a `Tally`, for the Phase 3 tutor score.
 *
 * `@/lib/tutors/quality-score` takes its measured fractions as a numerator and
 * a denominator rather than a ratio, specifically so that "0 of 10" and "0 of
 * 0" cannot collapse into the same number. The denominator here is the real
 * evidence count, so Phase 3's `SMALL_SAMPLE_PRIOR` shrinks a thin teaching
 * record toward neutral exactly as it does for every other tally — passing
 * `{ n: score, of: 100 }` would have claimed a hundred observations and
 * defeated the shrinkage.
 *
 * Returns null when there is no score, which Phase 3 reports in
 * `missingInputs` instead of scoring as a zero.
 */
export function toQualityTally(result: TeachingQualityResult): Tally | null {
  if (result.score === null) return null;
  // The bands do not all draw on the same sessions, so there is no single
  // sample size. The largest included band is the right denominator: it is the
  // most evidence any part of this score actually rests on, and understating
  // it would shrink an established tutor toward neutral forever.
  const evidence = Math.max(
    0,
    ...TEACHING_QUALITY_BANDS.filter((band) => result.bands[band].score !== null).map(
      (band) => result.bands[band].sample,
    ),
  );
  if (evidence < 1) return null;
  return { n: (result.score / 100) * evidence, of: evidence };
}

/** Human label for a band, for a surface that lists the breakdown. */
export const TEACHING_QUALITY_LABELS: Record<TeachingQualityBand, string> = {
  completion: "Classes delivered",
  punctuality: "Started on time",
  notes: "Lesson notes",
  attendance: "Student attendance",
  reviews: "Reviews",
};
