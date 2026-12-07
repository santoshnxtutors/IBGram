/**
 * The quality score's three acceptance criteria, asserted rather than asserted
 * to be true in a comment:
 *
 *   1. every input moves the band in the right direction (property walk),
 *   2. a missing input never throws and is never scored as a zero,
 *   3. the band is always 1–7, including for nonsense.
 */
import { describe, expect, it } from "vitest";

import {
  COMPLAINT_PENALTY_EACH,
  MAX_COMPLAINT_PENALTY,
  NEUTRAL_SCORE,
  QUALITY_COMPONENTS,
  QUALITY_WEIGHTS,
  RESPONSE_CEILING_MINUTES,
  RESPONSE_FLOOR_MINUTES,
  bandFor,
  computeQualityScore,
  qualityInputLabel,
  readMissingInputs,
  type QualityInputs,
} from "../quality-score";

/** A fully measured, middling tutor. Each walk below varies one field of this. */
const MEASURED: QualityInputs = {
  verification: "pending",
  completeness: { n: 6, of: 12 },
  medianResponseMinutes: 240,
  conversion: { n: 5, of: 10 },
  attendance: { n: 5, of: 10 },
  review: { average: 3, count: 10 },
  complaints: 0,
};

/* -------------------------------------------------------------------------- */
/* 1. Direction: a better value never lowers the band                         */
/* -------------------------------------------------------------------------- */

/**
 * Each entry is one input walked from its worst defined value to its best.
 * `direction: "up"` means the band must never go DOWN across the walk.
 *
 * Deliberately a walk over values rather than a random-input fuzz: the thing
 * that can break is the sign of a term, and a monotone walk pins the sign down
 * in a way a failure message can actually name.
 */
const WALKS: Array<{ input: string; values: QualityInputs[] }> = [
  {
    input: "verification",
    // Worst to best. "none" is absent, not worst, so it is not in this walk.
    values: ["rejected", "more-needed", "pending", "partial", "approved"].map((verification) => ({
      ...MEASURED,
      verification,
    })),
  },
  {
    input: "completeness",
    values: Array.from({ length: 13 }, (_, filled) => ({
      ...MEASURED,
      completeness: { n: filled, of: 12 },
    })),
  },
  {
    input: "medianResponseMinutes",
    // Descending minutes, because faster is better: the walk must still be
    // non-decreasing in band.
    values: [5000, 2880, 1440, 720, 240, 90, 45, 16, 15, 5, 0].map((medianResponseMinutes) => ({
      ...MEASURED,
      medianResponseMinutes,
    })),
  },
  {
    input: "conversion",
    values: Array.from({ length: 21 }, (_, converted) => ({
      ...MEASURED,
      conversion: { n: converted, of: 20 },
    })),
  },
  {
    input: "attendance",
    values: Array.from({ length: 21 }, (_, attended) => ({
      ...MEASURED,
      attendance: { n: attended, of: 20 },
    })),
  },
  {
    input: "review",
    // 1.0 to 5.0 in 0.25 steps.
    values: Array.from({ length: 17 }, (_, step) => ({
      ...MEASURED,
      review: { average: 1 + step * 0.25, count: 12 },
    })),
  },
  {
    input: "complaints",
    // Descending complaint count: fewer complaints is better.
    values: [12, 6, 4, 3, 2, 1, 0].map((complaints) => ({ ...MEASURED, complaints })),
  },
];

describe("every input moves the band in the right direction", () => {
  it.each(WALKS)("$input: a better value never lowers the band", ({ input, values }) => {
    const walk = values.map((inputs) => {
      const result = computeQualityScore(inputs);
      return { band: result.band, score: result.score };
    });

    for (let index = 1; index < walk.length; index += 1) {
      const previous = walk[index - 1]!;
      const current = walk[index]!;
      expect(
        current.band,
        `${input} step ${index}: band fell from ${previous.band} to ${current.band} ` +
          `(score ${previous.score} -> ${current.score}) as the value improved`,
      ).toBeGreaterThanOrEqual(previous.band);
      expect(
        current.score,
        `${input} step ${index}: score fell from ${previous.score} to ${current.score} as the value improved`,
      ).toBeGreaterThanOrEqual(previous.score);
    }
  });

  it("actually moves — a walk that never changed the band would prove nothing", () => {
    for (const { input, values } of WALKS) {
      const bands = values.map((inputs) => computeQualityScore(inputs).band);
      const scores = values.map((inputs) => computeQualityScore(inputs).score);
      expect(new Set(scores).size, `${input} changed no score across its whole range`).toBeGreaterThan(1);
      expect(bands.at(-1)!, `${input} reaches no better band than it starts at`).toBeGreaterThan(bands[0]!);
    }
  });

  it("the best tutor outscores the worst, end to end", () => {
    const best = computeQualityScore({
      verification: "approved",
      completeness: { n: 12, of: 12 },
      medianResponseMinutes: 4,
      conversion: { n: 40, of: 40 },
      attendance: { n: 40, of: 40 },
      review: { average: 5, count: 40 },
      complaints: 0,
    });
    const worst = computeQualityScore({
      verification: "rejected",
      completeness: { n: 0, of: 12 },
      medianResponseMinutes: 4000,
      conversion: { n: 0, of: 40 },
      attendance: { n: 0, of: 40 },
      review: { average: 1, count: 40 },
      complaints: 9,
    });

    expect(best.band).toBe(7);
    expect(worst.band).toBe(1);
    expect(best.score).toBeGreaterThan(worst.score);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Missing inputs never throw and are never scored as zero                 */
/* -------------------------------------------------------------------------- */

describe("a missing input is unmeasured, not zero", () => {
  it("never throws on anything, including null and undefined", () => {
    const nasty: unknown[] = [
      undefined,
      null,
      {},
      { verification: null, completeness: null, review: null },
      { completeness: { n: null, of: null } },
      { conversion: {}, attendance: {} },
      { review: { average: null, count: null } },
      { medianResponseMinutes: null, complaints: null },
      { verification: 42, completeness: "nope", review: "nope", conversion: 7 },
      { verification: "__proto__", completeness: { n: "3", of: "12" } },
      { complaints: "many" },
    ];

    for (const inputs of nasty) {
      expect(() => computeQualityScore(inputs as QualityInputs)).not.toThrow();
      const result = computeQualityScore(inputs as QualityInputs);
      expect(Number.isFinite(result.score)).toBe(true);
      expect(Number.isInteger(result.band)).toBe(true);
    }
  });

  it("a tutor with no measurements at all sits at the neutral midpoint, not the floor", () => {
    const result = computeQualityScore({});

    expect(result.score).toBe(NEUTRAL_SCORE);
    expect(result.band).toBe(4);
    expect(result.missingInputs).toEqual([...QUALITY_COMPONENTS, "complaints"]);
    for (const key of QUALITY_COMPONENTS) {
      expect(result.componentScores[key], `${key} should be null, not 0`).toBeNull();
    }
  });

  it("no reviews yet scores the same as having the review term removed", () => {
    const base: QualityInputs = {
      verification: "approved",
      completeness: { n: 12, of: 12 },
      medianResponseMinutes: 10,
      conversion: { n: 18, of: 20 },
      attendance: { n: 19, of: 20 },
      // Supplied so this test still isolates `review`. Phase 8 added
      // `teaching` as a seventh component; leaving it out would make every
      // assertion about missing inputs report two keys instead of one.
      teaching: { n: 18, of: 20 },
      complaints: 0,
    };

    const unmeasured = computeQualityScore({ ...base, review: { average: null, count: 0 } });
    const absentKey = computeQualityScore(base);

    expect(unmeasured.score).toBe(absentKey.score);
    expect(unmeasured.missingInputs).toEqual(["review"]);
    // The distinction that matters: a zero-rated tutor is NOT the same row.
    const rated = computeQualityScore({ ...base, review: { average: 1, count: 20 } });
    expect(rated.score).toBeLessThan(unmeasured.score);
    expect(rated.missingInputs).toEqual([]);
  });

  it("drops an unmeasured component out of the formula instead of zeroing it", () => {
    // Only the three prior-free components are supplied, all of them perfect.
    // All FOUR outcome rates are absent — `teaching` joined them in Phase 8.
    // If absence were scored as zero this would be well under half; if it is
    // excluded and the weights renormalise it is exactly 1, which is the whole
    // mechanism in one assertion. That it still comes to 1 with a fourth
    // component missing is the point: renormalisation does not care how many.
    const result = computeQualityScore({
      verification: "approved",
      completeness: { n: 12, of: 12 },
      medianResponseMinutes: 2,
      complaints: 0,
    });

    expect(result.score).toBe(1);
    expect(result.band).toBe(7);
    expect(result.missingInputs).toEqual(["conversion", "attendance", "review", "teaching"]);
  });

  it("absence is always better for a tutor than a measured worst case", () => {
    // The zero-for-absence bug, stated as a test: for every component, having
    // no data must score strictly higher than having the worst possible data.
    const perfect: QualityInputs = {
      verification: "approved",
      completeness: { n: 12, of: 12 },
      medianResponseMinutes: 2,
      conversion: { n: 50, of: 50 },
      attendance: { n: 50, of: 50 },
      review: { average: 5, count: 50 },
      complaints: 0,
    };

    const cases: Array<[string, QualityInputs, QualityInputs]> = [
      ["verification", { ...perfect, verification: "none" }, { ...perfect, verification: "rejected" }],
      ["completeness", { ...perfect, completeness: null }, { ...perfect, completeness: { n: 0, of: 12 } }],
      ["response", { ...perfect, medianResponseMinutes: null }, { ...perfect, medianResponseMinutes: 9999 }],
      ["conversion", { ...perfect, conversion: { n: 0, of: 0 } }, { ...perfect, conversion: { n: 0, of: 50 } }],
      ["attendance", { ...perfect, attendance: { n: 0, of: 0 } }, { ...perfect, attendance: { n: 0, of: 50 } }],
      ["review", { ...perfect, review: { average: 4.9, count: 0 } }, { ...perfect, review: { average: 1, count: 50 } }],
    ];

    for (const [key, absent, worst] of cases) {
      const unmeasured = computeQualityScore(absent);
      const measured = computeQualityScore(worst);
      expect(unmeasured.missingInputs, `${key} should be reported missing`).toContain(key);
      expect(measured.missingInputs, `${key} should not be reported missing`).not.toContain(key);
      expect(
        unmeasured.score,
        `absent ${key} (${unmeasured.score}) scored no better than ${key} at its worst (${measured.score})`,
      ).toBeGreaterThan(measured.score);
    }
  });

  it("tells a zero rate apart from no data at all", () => {
    const noDemos = computeQualityScore({ conversion: { n: 0, of: 0 } });
    const allLost = computeQualityScore({ conversion: { n: 0, of: 12 } });

    expect(noDemos.componentScores.conversion).toBeNull();
    expect(noDemos.missingInputs).toContain("conversion");
    expect(allLost.componentScores.conversion).not.toBeNull();
    expect(allLost.missingInputs).not.toContain("conversion");
    expect(allLost.score).toBeLessThan(noDemos.score);
  });

  it("an unreviewed document queue is not held against the tutor", () => {
    // A backlog in our review desk is our delay. "pending" must beat "rejected"
    // by a wide margin and must not sit at the floor.
    const pending = computeQualityScore({ verification: "pending" });
    const rejected = computeQualityScore({ verification: "rejected" });
    expect(pending.score).toBeGreaterThan(rejected.score);
    expect(pending.componentScores.verification).toBeGreaterThan(0);
  });

  it("reports an unrecognised verification status as unmeasured rather than guessing", () => {
    for (const status of ["", "none", "NONE", "unknown", "constructor", "__proto__", "toString"]) {
      const result = computeQualityScore({ verification: status });
      expect(result.componentScores.verification, `"${status}" should be unmeasured`).toBeNull();
      expect(result.missingInputs).toContain("verification");
    }
  });

  it("accepts a verification status in any casing, since it comes from a free-text column", () => {
    expect(computeQualityScore({ verification: " Approved " }).componentScores.verification).toBe(1);
    expect(computeQualityScore({ verification: "MORE-NEEDED" }).componentScores.verification).toBe(0.25);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. The band is always 1–7                                                  */
/* -------------------------------------------------------------------------- */

describe("the band never leaves 1-7", () => {
  const EXTREMES: unknown[] = [
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NaN,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
    1e308,
    -1e308,
    0,
    -1,
    -0.0001,
    1.0001,
    null,
    undefined,
    "",
    "NaN",
    {},
    [],
    true,
    false,
  ];

  it("holds for every extreme value in every numeric slot", () => {
    for (const value of EXTREMES) {
      const candidates: QualityInputs[] = [
        { completeness: { n: value as number, of: 12 } },
        { completeness: { n: 6, of: value as number } },
        { medianResponseMinutes: value as number },
        { conversion: { n: value as number, of: value as number } },
        { attendance: { n: 10, of: value as number } },
        { review: { average: value as number, count: 10 } },
        { review: { average: 4, count: value as number } },
        { complaints: value as number },
        {
          verification: value as string,
          completeness: { n: value as number, of: value as number },
          medianResponseMinutes: value as number,
          conversion: { n: value as number, of: value as number },
          attendance: { n: value as number, of: value as number },
          review: { average: value as number, count: value as number },
          complaints: value as number,
        },
      ];

      for (const inputs of candidates) {
        const result = computeQualityScore(inputs);
        const label = `${JSON.stringify(inputs)} -> band ${result.band}, score ${result.score}`;
        expect(Number.isInteger(result.band), label).toBe(true);
        expect(result.band, label).toBeGreaterThanOrEqual(1);
        expect(result.band, label).toBeLessThanOrEqual(7);
        expect(result.score, label).toBeGreaterThanOrEqual(0);
        expect(result.score, label).toBeLessThanOrEqual(1);
        expect(result.complaintPenalty, label).toBeGreaterThanOrEqual(0);
        expect(result.complaintPenalty, label).toBeLessThanOrEqual(MAX_COMPLAINT_PENALTY);
      }
    }
  });

  it("bandFor covers the whole 0-1 range and both ends of nonsense", () => {
    for (let score = -0.5; score <= 1.5; score += 0.01) {
      const band = bandFor(score);
      expect(band, `bandFor(${score})`).toBeGreaterThanOrEqual(1);
      expect(band, `bandFor(${score})`).toBeLessThanOrEqual(7);
    }
    for (const nonsense of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const band = bandFor(nonsense);
      expect(band).toBeGreaterThanOrEqual(1);
      expect(band).toBeLessThanOrEqual(7);
    }
    expect(bandFor(0)).toBe(1);
    expect(bandFor(1)).toBe(7);
    // The neutral midpoint has to land mid-strip or "we don't know" would read
    // as a verdict.
    expect(bandFor(NEUTRAL_SCORE)).toBe(4);
  });

  it("bandFor is monotone, so an ordering by score is an ordering by band", () => {
    let previous = bandFor(0);
    for (let score = 0; score <= 1; score += 0.001) {
      const band = bandFor(score);
      expect(band).toBeGreaterThanOrEqual(previous);
      previous = band;
    }
  });

  it("the stored band always matches the stored score", () => {
    // Both columns are persisted; if they could disagree at a slice boundary
    // the board would sort one way and read the other.
    for (const minutes of [0, 7, 15, 16, 100, 1000, 2879, 2880, 99_999]) {
      for (const filled of [0, 3, 7, 12]) {
        const result = computeQualityScore({ ...MEASURED, medianResponseMinutes: minutes, completeness: { n: filled, of: 12 } });
        expect(bandFor(result.score)).toBe(result.band);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Arithmetic the board's "explain this band" column depends on               */
/* -------------------------------------------------------------------------- */

describe("the components a low band is explained with", () => {
  it("weights sum to 1, so a fully measured score is a plain weighted mean", () => {
    const total = QUALITY_COMPONENTS.reduce((sum, key) => sum + QUALITY_WEIGHTS[key], 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it("response time hits both anchors exactly", () => {
    expect(computeQualityScore({ medianResponseMinutes: RESPONSE_FLOOR_MINUTES }).componentScores.response).toBe(1);
    expect(computeQualityScore({ medianResponseMinutes: RESPONSE_CEILING_MINUTES }).componentScores.response).toBe(0);
    // Log decay: an hour should still be a good score, four hours middling.
    const hour = computeQualityScore({ medianResponseMinutes: 60 }).componentScores.response!;
    const fourHours = computeQualityScore({ medianResponseMinutes: 240 }).componentScores.response!;
    expect(hour).toBeGreaterThan(0.6);
    expect(fourHours).toBeLessThan(hour);
    expect(fourHours).toBeGreaterThan(0.3);
  });

  it("a single lucky demo does not mint a band-7 tutor", () => {
    const oneForOne = computeQualityScore({ conversion: { n: 1, of: 1 } }).componentScores.conversion!;
    const fortyForForty = computeQualityScore({ conversion: { n: 40, of: 40 } }).componentScores.conversion!;
    expect(oneForOne).toBeLessThan(fortyForForty);
    expect(oneForOne).toBeLessThan(0.9);
    // and a single bad demo is not a death sentence either
    const zeroForOne = computeQualityScore({ conversion: { n: 0, of: 1 } }).componentScores.conversion!;
    expect(zeroForOne).toBeGreaterThan(0.1);
  });

  it("complaints cap out instead of flooring the score on their own", () => {
    expect(computeQualityScore({ complaints: 1 }).complaintPenalty).toBeCloseTo(COMPLAINT_PENALTY_EACH, 10);
    expect(computeQualityScore({ complaints: 99 }).complaintPenalty).toBe(MAX_COMPLAINT_PENALTY);
    expect(computeQualityScore({ complaints: -5 }).complaintPenalty).toBe(0);
    // A perfect tutor with the maximum penalty is still above the floor, which
    // is what keeps the penalty a penalty rather than a ban. Built from the
    // three prior-free components so the pre-penalty score is exactly 1.
    const punished = computeQualityScore({
      verification: "approved",
      completeness: { n: 12, of: 12 },
      medianResponseMinutes: 2,
      complaints: 99,
    });
    expect(punished.score).toBeCloseTo(1 - MAX_COMPLAINT_PENALTY, 10);
    expect(punished.band).toBeGreaterThan(1);
  });

  it("labels and stored-Json narrowing survive untrusted keys", () => {
    expect(qualityInputLabel("verification")).toBe("Verification");
    expect(qualityInputLabel("__proto__")).toBe("__proto__");
    expect(qualityInputLabel("constructor")).toBe("constructor");
    expect(readMissingInputs(["review", "nonsense", 7, null, "complaints"])).toEqual(["review", "complaints"]);
    expect(readMissingInputs("not an array")).toEqual([]);
    expect(readMissingInputs(null)).toEqual([]);
  });
});
