import { describe, expect, it } from "vitest";

import { tutorStanding, type StandingInputs, type StandingMeasureKey } from "../standing";

/**
 * The standing panel.
 *
 * Three things the plan asks for, and they are the three describes below:
 * each input moves its measure in the right direction; the next-action sentence
 * matches the measure; missing inputs degrade gracefully — **a new tutor scores
 * null, not zero.**
 */

const measure = (inputs: StandingInputs, key: StandingMeasureKey) =>
  tutorStanding(inputs).measures.find((m) => m.key === key)!;

/** Enough measured inputs that the quality band is a real number. */
const SCORED: StandingInputs = {
  quality: {
    verification: "approved",
    completeness: { n: 10, of: 12 },
    medianResponseMinutes: 540,
    conversion: { n: 8, of: 10 },
    attendance: { n: 19, of: 20 },
    review: { average: 4.6, count: 11 },
    teaching: { n: 17, of: 20 },
    complaints: 0,
  },
  punctuality: { n: 23, of: 25 },
  profile: { n: 12, of: 12 },
};

describe("a new tutor scores null, not zero", () => {
  it("measures nothing and says so", () => {
    const standing = tutorStanding({});

    expect(standing.unmeasured.sort()).toEqual(["profile", "punctuality", "quality", "response"]);
    for (const m of standing.measures) {
      expect(m.value).toBeNull();
      expect(m.band).toBeNull();
      expect(m.track).toBeNull();
      expect(m.display).toMatch(/Not (measured|scored) yet/);
      expect(m.nextActionKind).toBe("unmeasured");
      expect(m.nextAction.length).toBeGreaterThan(10);
    }
  });

  it("does not show the quality score's neutral fallback as a real band", () => {
    // `computeQualityScore` returns band 4 when nothing is measurable, which is
    // right for a board that has to rank everybody. Showing it to the tutor as
    // "Band 4" would be inventing a result for a measurement nobody took.
    expect(measure({}, "quality").band).toBeNull();
    expect(measure({ quality: { verification: "approved" } }, "quality").band).toBe(7);
  });

  it("survives null, undefined and nonsense without throwing", () => {
    expect(tutorStanding(null).measures).toHaveLength(4);
    expect(tutorStanding(undefined).measures).toHaveLength(4);

    // A denominator of zero is "no demos yet", not "converted none of them".
    expect(measure({ punctuality: { n: 0, of: 0 } }, "punctuality").value).toBeNull();
    expect(measure({ profile: { n: 5, of: null } }, "profile").value).toBeNull();
    expect(measure({ medianResponseMinutes: Number.NaN }, "response").value).toBeNull();
    expect(measure({ medianResponseMinutes: Number.POSITIVE_INFINITY }, "response").value).toBeNull();
  });

  it("clamps a numerator bigger than its denominator instead of showing 120%", () => {
    expect(measure({ punctuality: { n: 30, of: 25 } }, "punctuality").display).toBe("100%");
    expect(measure({ punctuality: { n: -4, of: 25 } }, "punctuality").display).toBe("0%");
  });

  it("counts partial measurement as partial, not as absent", () => {
    const standing = tutorStanding({ punctuality: { n: 23, of: 25 } });
    expect(standing.unmeasured).not.toContain("punctuality");
    expect(standing.unmeasured).toContain("profile");
  });
});

describe("each input moves its own measure in the right direction", () => {
  it("quality: a better verification state raises the band", () => {
    const approved = measure({ quality: { verification: "approved" } }, "quality");
    const rejected = measure({ quality: { verification: "rejected" } }, "quality");

    expect(approved.band!).toBeGreaterThan(rejected.band!);
  });

  it("quality: upheld complaints lower it", () => {
    const clean = measure({ quality: { ...SCORED.quality, complaints: 0 } }, "quality");
    const complained = measure({ quality: { ...SCORED.quality, complaints: 3 } }, "quality");

    expect(complained.value!).toBeLessThan(clean.value!);
  });

  it("punctuality: more classes started on time raises it", () => {
    expect(measure({ punctuality: { n: 25, of: 25 } }, "punctuality").value!).toBeGreaterThan(
      measure({ punctuality: { n: 20, of: 25 } }, "punctuality").value!,
    );
  });

  it("reply speed: faster is better, and the track is the quality score's curve", () => {
    const fast = measure({ medianResponseMinutes: 30 }, "response");
    const slow = measure({ medianResponseMinutes: 600 }, "response");

    // The VALUE is minutes, so it goes up as the tutor gets worse. The TRACK is
    // the meter, so it goes down. Conflating the two is how a panel ends up
    // drawing a full bar for a two-day reply time.
    expect(slow.value!).toBeGreaterThan(fast.value!);
    expect(slow.track!).toBeLessThan(fast.track!);
  });

  it("profile: more fields filled raises it", () => {
    expect(measure({ profile: { n: 12, of: 12 } }, "profile").value!).toBeGreaterThan(
      measure({ profile: { n: 6, of: 12 } }, "profile").value!,
    );
  });

  it("takes reply speed and profile from the quality inputs when not given separately", () => {
    const fromQuality = measure(
      { quality: { medianResponseMinutes: 540, completeness: { n: 9, of: 12 } } },
      "response",
    );
    expect(fromQuality.display).toBe("9h avg");

    expect(
      measure({ quality: { completeness: { n: 9, of: 12 } } }, "profile").display,
    ).toBe("75%");
  });
});

describe("the next-action sentence matches the measure", () => {
  it("punctuality at the ceiling congratulates; below it says what is wrong", () => {
    const perfect = measure({ punctuality: { n: 25, of: 25 } }, "punctuality");
    expect(perfect.nextActionKind).toBe("ceiling");
    expect(perfect.nextAction).toBe("On time for all 25 of your last 25 classes.");

    const slipping = measure({ punctuality: { n: 23, of: 25 } }, "punctuality");
    expect(slipping.nextActionKind).toBe("improve");
    expect(slipping.display).toBe("92%");
    expect(slipping.nextAction).toContain("2 of your last 25");
  });

  it("profile says how many fields are left", () => {
    expect(measure({ profile: { n: 12, of: 12 } }, "profile").nextAction).toBe("Complete.");
    expect(measure({ profile: { n: 9, of: 12 } }, "profile").nextAction).toBe(
      "9 of 12 profile fields filled. 3 to go.",
    );
  });

  it("reply speed names the top of its own track", () => {
    const fast = measure({ medianResponseMinutes: 10 }, "response");
    expect(fast.nextActionKind).toBe("ceiling");
    expect(fast.display).toBe("10m avg");

    const slow = measure({ medianResponseMinutes: 540 }, "response");
    expect(slow.nextActionKind).toBe("improve");
    expect(slow.display).toBe("9h avg");
    expect(slow.nextAction).toContain("9h");

    const hopeless = measure({ medianResponseMinutes: 60 * 24 * 3 }, "response");
    expect(hopeless.nextAction).toContain("scores nothing");
  });

  it("quality names the input that would move the band", () => {
    const noReviews = measure(
      {
        quality: {
          verification: "approved",
          completeness: { n: 12, of: 12 },
          medianResponseMinutes: 20,
          conversion: { n: 5, of: 10 },
          attendance: { n: 14, of: 20 },
          teaching: { n: 12, of: 20 },
          complaints: 0,
        },
      },
      "quality",
    );

    // Not already at the ceiling, or "nothing above this" would be the honest
    // sentence and the test would be asserting the wrong branch.
    expect(noReviews.band!).toBeLessThan(7);

    // Reviews are the one unmeasured component, so that is the lever — an input
    // nobody has carries no weight at all, which makes it a bigger move than an
    // input that is merely low.
    expect(noReviews.nextAction).toContain("Reviews");
    expect(noReviews.nextActionKind).toBe("improve");
  });

  it("quality names the weakest MEASURED input once everything is measured", () => {
    const weakResponse = measure(
      {
        quality: {
          verification: "approved",
          completeness: { n: 12, of: 12 },
          medianResponseMinutes: 2000,
          conversion: { n: 10, of: 10 },
          attendance: { n: 20, of: 20 },
          review: { average: 5, count: 20 },
          teaching: { n: 20, of: 20 },
          complaints: 0,
        },
      },
      "quality",
    );

    expect(weakResponse.nextAction).toContain("Response time");
    expect(weakResponse.nextAction).toContain("weakest");
  });

  it("says there is nothing left to do at band 7", () => {
    const top = measure({ quality: { verification: "approved" } }, "quality");
    expect(top.band).toBe(7);
    expect(top.nextActionKind).toBe("ceiling");
    expect(top.nextAction).toContain("nothing above this");
  });

  it("gives every measure a sentence, whatever the inputs", () => {
    for (const inputs of [{}, SCORED, { punctuality: { n: 1, of: 1 } }]) {
      for (const m of tutorStanding(inputs).measures) {
        expect(m.nextAction.trim()).not.toBe("");
        expect(m.label).toBe(
          { quality: "Quality", punctuality: "Punctuality", response: "Reply speed", profile: "Profile" }[m.key],
        );
      }
    }
  });
});

describe("the panel as a whole", () => {
  it("reads top to bottom in the order the design states", () => {
    expect(tutorStanding(SCORED).measures.map((m) => m.key)).toEqual([
      "quality",
      "punctuality",
      "response",
      "profile",
    ]);
  });

  it("renders a fully-measured tutor without a single null", () => {
    const standing = tutorStanding(SCORED);
    expect(standing.unmeasured).toEqual([]);
    expect(standing.measures.map((m) => m.display)).toEqual([
      `Band ${standing.measures[0]!.band}`,
      "92%",
      "9h avg",
      "100%",
    ]);
  });
});
