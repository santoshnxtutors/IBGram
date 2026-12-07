import { describe, expect, it } from "vitest";

import {
  TEACHING_QUALITY_BANDS,
  TEACHING_QUALITY_MINIMUM_SAMPLE,
  TEACHING_QUALITY_WEIGHTS,
  computeTeachingQuality,
  toQualityTally,
  type QualitySession,
} from "../quality";
import { computeQualityScore } from "@/lib/tutors/quality-score";

/**
 * The teaching-quality score.
 *
 * What is being pinned down here is not the arithmetic — it is the handling of
 * ABSENCE, because that is where this score can do real damage. A number that
 * reads "0" for a tutor nobody has watched teach pushes them to the bottom of
 * a ranking board, and the board decides who gets offered work. So the tests
 * below are mostly pairs: the same thin record scored honestly (null, or
 * excluded) against the way it would look if the absence had been read as a
 * zero.
 */

const SLOT = new Date("2026-03-02T10:00:00.000Z");

/** Minutes offset from the slot, as a start time. */
const startedAfter = (minutes: number) => new Date(SLOT.getTime() + minutes * 60_000);

const FULL_NOTE = { topicsCovered: "Quadratics: completing the square", homework: "Ex 4B q1-10" };

const session = (overrides: Partial<QualitySession> = {}): QualitySession => ({
  status: "completed",
  scheduledAt: SLOT,
  durationMinutes: 60,
  ...overrides,
});

/** n copies of one session shape. */
const many = (count: number, overrides: Partial<QualitySession> = {}) =>
  Array.from({ length: count }, () => session(overrides));

/** A perfect record: delivered, on time, written up, student there. */
const perfect = (count: number) =>
  many(count, {
    status: "completed",
    startedAt: startedAfter(0),
    note: FULL_NOTE,
    studentAttendance: "present",
  });

describe("a tutor with no history", () => {
  it("scores null, not zero", () => {
    /**
     * The single most important line in this file. Zero is a verdict — it says
     * we looked and found nothing good. Null says we have not looked. A new
     * tutor ranked bottom of the board on no evidence loses work they were
     * never given the chance to lose, and the type is what forces a caller to
     * tell the two apart.
     */
    const result = computeTeachingQuality({ sessions: [], reviews: [] });

    expect(result.score).toBeNull();
    expect(result.excluded).toEqual([...TEACHING_QUALITY_BANDS]);
  });

  it("still explains every band, so a surface can say WHY there is no score", () => {
    // Returning null for the whole object would have been the obvious shape and
    // the wrong one: "no result" cannot tell a new tutor which bands are thin.
    const result = computeTeachingQuality(null);

    for (const band of TEACHING_QUALITY_BANDS) {
      expect(result.bands[band].score).toBeNull();
      expect(result.bands[band].sample).toBe(0);
      expect(result.bands[band].explanation).toMatch(/nothing to measure yet/i);
    }
  });

  it("is distinguishable from a tutor who genuinely scored zero", () => {
    // Six classes, every one cancelled by the tutor. That IS a zero: we looked,
    // and the record is as bad as the record gets. It must not come back null,
    // or the score would be unable to report a real failure.
    const result = computeTeachingQuality({
      sessions: many(6, { status: "cancelled", cancelledBy: "tutor" }),
    });

    expect(result.score).toBe(0);
    expect(result.bands.completion.score).toBe(0);
  });
});

describe("small samples do not produce confident scores", () => {
  it("excludes a band under its minimum instead of scoring it", () => {
    /**
     * Four classes, one of them cancelled by the tutor. Scored naively that is
     * 75%, stated with a confidence four observations cannot support. The band
     * leaves the formula; the minimum and the sample come back so the surface
     * can say "not enough classes yet" rather than inventing a number.
     */
    const result = computeTeachingQuality({
      sessions: [
        ...many(3, { status: "completed" }),
        session({ status: "cancelled", cancelledBy: "tutor" }),
      ],
    });

    expect(TEACHING_QUALITY_MINIMUM_SAMPLE.completion).toBe(5);
    expect(result.bands.completion.sample).toBe(4);
    expect(result.bands.completion.score).toBeNull();
    expect(result.bands.completion.weight).toBe(0);
    expect(result.bands.completion.explanation).toMatch(/4 of the 5 observations/);
  });

  it("re-weights over what is left rather than scoring the gap as zero", () => {
    /**
     * The mechanism, shown as a pair. Four perfect bands and NO reviews scores
     * 100 — the review weight leaves the formula entirely. The same four
     * perfect bands with three one-star reviews scores 85, because now the
     * review band is real and carries its 0.15.
     *
     * If an absent band were scored as a zero, the first case would come back
     * at 85 too, and a tutor would be punished for not having been reviewed.
     */
    const sessions = perfect(6);

    const noReviews = computeTeachingQuality({ sessions });
    expect(noReviews.bands.reviews.score).toBeNull();
    expect(noReviews.score).toBe(100);

    const worstReviews = computeTeachingQuality({
      sessions,
      reviews: Array.from({ length: 3 }, () => ({ rating: 1, status: "published" })),
    });
    expect(worstReviews.bands.reviews.score).toBe(0);
    expect(worstReviews.score).toBe(85);
  });

  it("gives the included bands weights that sum to one", () => {
    // Renormalising is the whole trick, so the invariant is worth asserting
    // directly: whatever was measurable carries the entire score between it.
    const result = computeTeachingQuality({ sessions: perfect(6) });
    const total = TEACHING_QUALITY_BANDS.reduce((sum, band) => sum + result.bands[band].weight, 0);

    expect(total).toBeCloseTo(1, 10);
    expect(result.bands.reviews.weight).toBe(0);
  });
});

describe("completion", () => {
  it("counts a cancellation the TUTOR caused against them", () => {
    const result = computeTeachingQuality({
      sessions: [
        ...many(3, { status: "completed" }),
        ...many(3, { status: "cancelled", cancelledBy: "tutor" }),
      ],
    });

    expect(result.bands.completion.score).toBeCloseTo(0.5, 10);
    expect(result.bands.completion.sample).toBe(6);
  });

  it("does NOT count a cancellation the student caused", () => {
    /**
     * Six classes the family cancelled. The denominator is empty, so the band
     * is unmeasured and the score is null. Were the family's cancellations
     * counted, this tutor would score 0 — punished for being available to
     * someone whose plans changed.
     */
    const result = computeTeachingQuality({
      sessions: many(6, { status: "cancelled", cancelledBy: "student" }),
    });

    expect(result.bands.completion.sample).toBe(0);
    expect(result.score).toBeNull();
  });

  it("does not count one the business cancelled, or one nobody is named for", () => {
    // "operations" is our doing. An unattributed cancellation is an unknown,
    // and reading null as "the tutor's fault" would retroactively punish every
    // tutor whose rows predate the attribution.
    for (const cancelledBy of ["operations", "no-show", null, undefined] as const) {
      const result = computeTeachingQuality({
        sessions: many(6, { status: "cancelled", cancelledBy }),
      });
      expect(result.bands.completion.sample).toBe(0);
    }
  });

  it("treats a student no-show as a class the tutor delivered", () => {
    // `resolveAttendance` writes `no_show` when the tutor was present and the
    // student was not. The tutor held the hour and was paid for it; scoring it
    // against them would drop their rating every time a family slept in.
    const result = computeTeachingQuality({ sessions: many(6, { status: "no_show" }) });

    expect(result.bands.completion.score).toBe(1);
    expect(result.bands.completion.sample).toBe(6);
  });

  it("ignores a rescheduled row, because its replacement is the one that happened", () => {
    // Counting both charges the tutor twice for one move, which would make a
    // tutor who accommodates a family score worse than one who refuses.
    const result = computeTeachingQuality({
      sessions: [...perfect(6), ...many(4, { status: "rescheduled" })],
    });

    expect(result.bands.completion.sample).toBe(6);
    expect(result.bands.completion.score).toBe(1);
  });

  it("ignores a class that has not come due", () => {
    const result = computeTeachingQuality({
      sessions: [...perfect(6), ...many(5, { status: "scheduled" })],
    });

    expect(result.bands.completion.sample).toBe(6);
  });
});

describe("punctuality", () => {
  const punctualityOf = (overrides: Partial<QualitySession>) =>
    computeTeachingQuality({ sessions: many(5, { status: "completed", ...overrides }) }).bands
      .punctuality;

  it("does NOT treat a missing start time as late", () => {
    /**
     * The column is null both for a class that never ran and for one whose
     * start nobody clicked. Neither is evidence of lateness. Read as a zero
     * this would make punctuality the worst band for every tutor on an
     * environment where nobody uses the start button.
     */
    const band = punctualityOf({ startedAt: null });

    expect(band.score).toBeNull();
    expect(band.sample).toBe(0);
    expect(band.weight).toBe(0);
  });

  it("does not drag the overall score down when it is unmeasured", () => {
    // The pair for the above: a perfect record with no start times recorded
    // still scores 100, because the band left the formula instead of zeroing.
    const result = computeTeachingQuality({
      sessions: many(6, {
        status: "completed",
        startedAt: null,
        note: FULL_NOTE,
        studentAttendance: "present",
      }),
    });

    expect(result.bands.punctuality.score).toBeNull();
    expect(result.score).toBe(100);
  });

  it("is forgiving up to the grace period, inclusive", () => {
    expect(punctualityOf({ startedAt: startedAfter(0) }).score).toBe(1);
    expect(punctualityOf({ startedAt: startedAfter(5) }).score).toBe(1);
    expect(punctualityOf({ startedAt: startedAfter(6) }).score).toBeLessThan(1);
  });

  it("gives no credit for starting early", () => {
    // A score you can raise by starting twenty minutes early is a score that
    // tells tutors to start twenty minutes early.
    expect(punctualityOf({ startedAt: startedAfter(-20) }).score).toBe(1);
  });

  it("bottoms out at half an hour late", () => {
    expect(punctualityOf({ startedAt: startedAfter(30) }).score).toBe(0);
    expect(punctualityOf({ startedAt: startedAfter(90) }).score).toBe(0);
  });

  it("scales the penalty to the length of the lesson", () => {
    /**
     * Ten minutes late into a thirty-minute class costs a third of the lesson;
     * the same ten minutes into an hour costs a sixth. A fixed penalty would
     * score them identically.
     */
    const short = punctualityOf({ durationMinutes: 30, startedAt: startedAfter(10) }).score!;
    const hour = punctualityOf({ durationMinutes: 60, startedAt: startedAfter(10) }).score!;

    expect(short).toBeCloseTo(0.5, 10);
    expect(hour).toBeCloseTo(0.8, 10);
    expect(short).toBeLessThan(hour);
  });

  it("only measures classes the tutor actually delivered", () => {
    // A cancelled row with a start time on it is a contradiction in the data,
    // not a punctual class.
    const band = punctualityOf({ status: "cancelled", cancelledBy: "tutor", startedAt: startedAfter(0) });
    expect(band.sample).toBe(0);
  });

  it("survives an unusable date without calling it late", () => {
    const band = punctualityOf({ scheduledAt: new Date("not a date"), startedAt: startedAfter(0) });
    expect(band.score).toBeNull();
  });
});

describe("note quality", () => {
  it("does not count a missing note on a class that never happened", () => {
    /**
     * Five written-up classes plus five the family cancelled. The denominator
     * is five, not ten — otherwise the tutor is punished twice for the
     * family's cancellation: once in completion, once here.
     */
    const result = computeTeachingQuality({
      sessions: [
        ...many(5, { status: "completed", note: FULL_NOTE }),
        ...many(5, { status: "cancelled", cancelledBy: "student" }),
      ],
    });

    expect(result.bands.notes.sample).toBe(5);
    expect(result.bands.notes.score).toBe(1);
  });

  it("does not count a missing note on a class the student skipped", () => {
    // There is nothing to write up about a lesson the student never joined.
    const result = computeTeachingQuality({ sessions: many(6, { status: "no_show" }) });
    expect(result.bands.notes.sample).toBe(0);
  });

  it("rates substance, not presence", () => {
    /**
     * "ok" is a tick in a box. A parent reading it learns nothing about their
     * child's lesson, and a band that cannot tell it from a real write-up
     * teaches tutors to type two characters.
     */
    const result = computeTeachingQuality({
      sessions: [
        session({ note: FULL_NOTE }),
        session({ note: { topicsCovered: "Quadratics: completing the square" } }),
        session({ note: { topicsCovered: "ok", homework: null } }),
      ],
    });

    // 1.0 (topics + homework), 0.7 (topics only), 0.35 (thin topics).
    expect(result.bands.notes.score).toBeCloseTo(2.05 / 3, 10);
  });

  it("scores a class with no note at all as zero, not as unmeasured", () => {
    // The class happened and nothing was written. That is a finding, and the
    // only band where an absence IS the measurement.
    const result = computeTeachingQuality({ sessions: many(4, { status: "completed", note: null }) });

    expect(result.bands.notes.sample).toBe(4);
    expect(result.bands.notes.score).toBe(0);
  });
});

describe("student attendance", () => {
  it("leaves an excused absence out of the denominator", () => {
    /**
     * An agreed absence is the system working, not a missed class. Counting it
     * would mean a tutor scored worse because a student was in hospital — and
     * `resolveAttendance` already draws exactly this distinction when it
     * decides whether to charge.
     */
    const result = computeTeachingQuality({
      sessions: [
        ...many(5, { studentAttendance: "present" }),
        session({ studentAttendance: "excused" }),
      ],
    });

    expect(result.bands.attendance.sample).toBe(5);
    expect(result.bands.attendance.score).toBe(1);
  });

  it("counts a late student as attended", () => {
    // Consistent with `resolveAttendance`: the class happened and the student
    // was in it. Lateness is the punctuality band's business, and only the
    // tutor's.
    const result = computeTeachingQuality({
      sessions: [...many(3, { studentAttendance: "present" }), ...many(3, { studentAttendance: "late" })],
    });

    expect(result.bands.attendance.score).toBe(1);
    expect(result.bands.attendance.sample).toBe(6);
  });

  it("measures real absences", () => {
    const result = computeTeachingQuality({
      sessions: [...many(4, { studentAttendance: "present" }), ...many(4, { studentAttendance: "absent" })],
    });

    expect(result.bands.attendance.score).toBeCloseTo(0.5, 10);
  });

  it("refuses to score too few marked classes", () => {
    const result = computeTeachingQuality({ sessions: many(4, { studentAttendance: "absent" }) });

    expect(result.bands.attendance.score).toBeNull();
    expect(result.bands.attendance.sample).toBe(4);
  });

  it("names the band in the explanation, for the surface", () => {
    const result = computeTeachingQuality({ sessions: many(6, { studentAttendance: "present" }) });
    expect(result.bands.attendance.explanation).toMatch(/excellent/);
  });
});

describe("reviews", () => {
  it("counts approved reviews only", () => {
    /**
     * Three published five-star reviews and one unpublished one-star. If the
     * draft counted, the band would read 0.75 instead of 1 — a moderation
     * queue deciding a tutor's score before anybody approved anything.
     */
    const result = computeTeachingQuality({
      sessions: perfect(6),
      reviews: [
        { rating: 5, status: "published" },
        { rating: 5, status: "published" },
        { rating: 5, status: "published" },
        { rating: 1, status: "draft" },
      ],
    });

    expect(result.bands.reviews.sample).toBe(3);
    expect(result.bands.reviews.score).toBe(1);
  });

  it("does not score a single review", () => {
    const result = computeTeachingQuality({
      sessions: perfect(6),
      reviews: [{ rating: 1, status: "published" }],
    });

    expect(result.bands.reviews.score).toBeNull();
    // And the overall score is unchanged by that one review, rather than
    // dropping because one person had a bad week.
    expect(result.score).toBe(100);
  });

  it("ignores a review row with no rating", () => {
    // Not a one-star review. The column has a default, but a null arriving
    // from a widened query must not become the floor of the scale.
    const result = computeTeachingQuality({
      reviews: [
        { rating: null, status: "published" },
        { rating: null, status: "published" },
        { rating: null, status: "published" },
      ],
    });

    expect(result.bands.reviews.sample).toBe(0);
    expect(result.score).toBeNull();
  });

  it("maps the 1-5 column onto 0-1 and clamps a bad row", () => {
    const threeStars = computeTeachingQuality({
      reviews: Array.from({ length: 3 }, () => ({ rating: 3, status: "published" })),
    });
    expect(threeStars.bands.reviews.score).toBeCloseTo(0.5, 10);

    const impossible = computeTeachingQuality({
      reviews: Array.from({ length: 3 }, () => ({ rating: 99, status: "published" })),
    });
    expect(impossible.bands.reviews.score).toBe(1);
  });
});

describe("the score is inspectable", () => {
  it("returns all five bands with their own score, sample, minimum and weight", () => {
    /**
     * An opaque 0-100 is useless the moment a tutor asks why — and they do ask,
     * because this number decides who gets offered work. Every band has to be
     * readable on its own, including the ones that did not count.
     */
    const result = computeTeachingQuality({
      sessions: perfect(6),
      reviews: Array.from({ length: 3 }, () => ({ rating: 4, status: "published" })),
    });

    expect(Object.keys(result.bands).sort()).toEqual([...TEACHING_QUALITY_BANDS].sort());
    for (const band of TEACHING_QUALITY_BANDS) {
      expect(result.bands[band].minimum).toBe(TEACHING_QUALITY_MINIMUM_SAMPLE[band]);
      expect(result.bands[band].explanation.length).toBeGreaterThan(0);
    }
    expect(result.sessionsConsidered).toBe(6);
  });

  it("declares weights that sum to one", () => {
    const total = TEACHING_QUALITY_BANDS.reduce(
      (sum, band) => sum + TEACHING_QUALITY_WEIGHTS[band],
      0,
    );
    expect(total).toBeCloseTo(1, 10);
  });

  it("reports an integer, so two identical tutors never look different", () => {
    const result = computeTeachingQuality({
      sessions: [...perfect(4), ...many(3, { status: "cancelled", cancelledBy: "tutor" })],
    });

    expect(Number.isInteger(result.score)).toBe(true);
  });

  it("is reproducible, because it takes no clock", () => {
    // A disputed score has to be re-checkable. Same rows in, same number out.
    const input = {
      sessions: [...perfect(5), session({ status: "cancelled", cancelledBy: "tutor" })],
      reviews: Array.from({ length: 4 }, () => ({ rating: 4, status: "published" })),
    };

    expect(computeTeachingQuality(input).score).toBe(computeTeachingQuality(input).score);
  });

  it("survives junk input without throwing", () => {
    for (const junk of [null, undefined, {}, { sessions: null, reviews: null }]) {
      expect(computeTeachingQuality(junk as never).score).toBeNull();
    }
  });
});

describe("feeding the Phase 3 tutor score", () => {
  it("hands over a tally whose denominator is the real evidence count", () => {
    /**
     * `@/lib/tutors/quality-score` takes a numerator and a denominator rather
     * than a ratio, precisely so "0 of 10" and "0 of 0" cannot collapse. A
     * tally of `{ n: score, of: 100 }` would claim a hundred observations and
     * defeat that module's small-sample shrinkage.
     */
    const result = computeTeachingQuality({ sessions: perfect(6) });
    const tally = toQualityTally(result)!;

    expect(tally.of).toBe(6);
    expect(tally.n).toBeCloseTo(6, 10);
  });

  it("hands over null when there is no score, so Phase 3 reports it unmeasured", () => {
    const tally = toQualityTally(computeTeachingQuality(null));
    expect(tally).toBeNull();

    // And the consuming end does the right thing with it: an absent input is
    // listed as missing rather than scored as a zero.
    const phase3 = computeQualityScore({ attendance: tally });
    expect(phase3.componentScores.attendance).toBeNull();
    expect(phase3.missingInputs).toContain("attendance");
  });

  it("is consumed by the Phase 3 score, shrunk toward neutral on a thin record", () => {
    // Six perfect classes is a good record, not a perfect tutor. Phase 3's
    // prior pulls it back from 1.0, which is the behaviour the handover shape
    // exists to preserve.
    const tally = toQualityTally(computeTeachingQuality({ sessions: perfect(6) }));
    const phase3 = computeQualityScore({ attendance: tally });

    expect(phase3.componentScores.attendance).not.toBeNull();
    expect(phase3.componentScores.attendance!).toBeGreaterThan(0.8);
    expect(phase3.componentScores.attendance!).toBeLessThan(1);
    expect(phase3.missingInputs).not.toContain("attendance");
  });
});
