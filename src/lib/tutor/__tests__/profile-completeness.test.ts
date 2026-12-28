import { describe, expect, it } from "vitest";

import {
  FIELD_WEIGHTS,
  MIN_INTRO_CHARS,
  PROFILE_FIELDS,
  PUBLISH_THRESHOLD,
  type ProfileSnapshot,
  assessProfile,
  weightsProblem,
} from "../profile-completeness";

/**
 * The plan names two claims: the track moves per field, and the published
 * threshold is enforced.
 *
 * "Per field" is the one with teeth. A bar that only moves on save, or only in
 * quarters, teaches a tutor nothing about what to do next — so every field is
 * tested for its own contribution, and the heaviest field is tested for moving
 * twice.
 */

const EMPTY: ProfileSnapshot = {
  subjects: [],
  curricula: [],
  locationCount: 0,
  modes: [],
  languages: [],
  hourlyRate: null,
  experienceYears: null,
  education: null,
  intro: null,
  assetCount: 0,
};

const INTRO = "I have taught IB Diploma Mathematics for nine years, mostly HL, and most of my students arrive needing to rebuild their fundamentals before we touch past papers.";

const FULL: ProfileSnapshot = {
  subjects: [{ name: "Mathematics", level: "HL" }],
  curricula: ["IB"],
  locationCount: 2,
  modes: ["online", "home"],
  languages: ["English"],
  hourlyRate: "1500.00",
  experienceYears: 9,
  education: "MSc Mathematics, Delhi University",
  intro: INTRO,
  assetCount: 1,
};

/** The one field under test, filled in, and nothing else. */
const only = (patch: Partial<ProfileSnapshot>): ProfileSnapshot => ({ ...EMPTY, ...patch });

describe("the weights themselves", () => {
  it("add up to 100, so a finished profile can actually reach 100%", () => {
    expect(weightsProblem()).toBeNull();
    expect(assessProfile(FULL).percent).toBe(100);
  });

  it("refuses a tuned set that cannot reach 100", () => {
    expect(weightsProblem({ ...FIELD_WEIGHTS, intro: 1 })).toContain("add up to 100");
  });

  it("covers every field exactly once", () => {
    expect(Object.keys(FIELD_WEIGHTS).sort()).toEqual([...PROFILE_FIELDS].sort());
  });
});

describe("the track moves per field", () => {
  it("is at zero on an untouched profile and names every field as missing", () => {
    const verdict = assessProfile(EMPTY);

    expect(verdict.percent).toBe(0);
    expect(verdict.missing).toEqual([...PROFILE_FIELDS]);
    expect(verdict.fields.every((f) => f.hint !== null)).toBe(true);
  });

  it("moves by exactly that field's weight, one field at a time", () => {
    const cases: Array<[keyof typeof FIELD_WEIGHTS, Partial<ProfileSnapshot>]> = [
      ["curricula", { curricula: ["IB"] }],
      ["locations", { locationCount: 1 }],
      ["modes", { modes: ["online"] }],
      ["languages", { languages: ["English"] }],
      ["rates", { hourlyRate: "1500.00" }],
      ["experience", { experienceYears: 9 }],
      ["education", { education: "MSc Mathematics" }],
      ["intro", { intro: INTRO }],
      ["assets", { assetCount: 1 }],
    ];

    for (const [field, patch] of cases) {
      expect(assessProfile(only(patch)).percent).toBe(FIELD_WEIGHTS[field]);
    }
  });

  it("moves twice for subjects — once for the subject, once for the level", () => {
    const named = assessProfile(only({ subjects: [{ name: "Mathematics", level: null }] }));
    const levelled = assessProfile(only({ subjects: [{ name: "Mathematics", level: "HL" }] }));

    expect(named.percent).toBe(Math.round(FIELD_WEIGHTS.subjects / 2));
    expect(named.missing).toContain("subjects");
    expect(levelled.percent).toBe(FIELD_WEIGHTS.subjects);
    expect(levelled.missing).not.toContain("subjects");
  });

  it("does not credit a subject with a level while another has none", () => {
    const verdict = assessProfile(
      only({
        subjects: [
          { name: "Mathematics", level: "HL" },
          { name: "Physics", level: null },
        ],
      }),
    );

    expect(verdict.fields.find((f) => f.field === "subjects")!.done).toBe(false);
  });

  it("counts zero years of experience as an answer", () => {
    // A tutor in their first year has answered the question. `!years` would
    // have refused to let them ever finish this field.
    expect(assessProfile(only({ experienceYears: 0 })).percent).toBe(FIELD_WEIGHTS.experience);
  });

  it("does not credit an introduction that is one line long", () => {
    const short = "I teach maths.";
    expect(short.length).toBeLessThan(MIN_INTRO_CHARS);
    expect(assessProfile(only({ intro: short })).percent).toBe(0);
  });

  it("ignores whitespace-only values", () => {
    expect(assessProfile(only({ education: "   ", hourlyRate: "  ", intro: "   " })).percent).toBe(0);
  });
});

describe("admin-created profiles reach 100% when levels are set", () => {
  it("gives 100% when every subject has a level", () => {
    const verdict = assessProfile(FULL);
    expect(verdict.percent).toBe(100);
    expect(verdict.missing).not.toContain("subjects");
  });

  it("gives 91% when subjects exist but have no levels (the admin form bug)", () => {
    const noLevels = { ...FULL, subjects: [{ name: "Mathematics", level: null }] };
    const verdict = assessProfile(noLevels);
    expect(verdict.percent).toBe(100 - FIELD_WEIGHTS.subjects + Math.round(FIELD_WEIGHTS.subjects / 2));
  });
});

describe("the published threshold is enforced", () => {
  it("publishes a finished profile", () => {
    const verdict = assessProfile(FULL);

    expect(verdict.canPublish).toBe(true);
    expect(verdict.blocking).toEqual([]);
    expect(verdict.summary).toContain("ready for families");
  });

  it("refuses below the threshold", () => {
    const verdict = assessProfile(only({ subjects: [{ name: "Maths", level: "HL" }], intro: INTRO }));

    expect(verdict.percent).toBeLessThan(PUBLISH_THRESHOLD);
    expect(verdict.canPublish).toBe(false);
  });

  it("refuses a profile over the threshold that is missing a required field", () => {
    // Everything except the subjects. The percentage clears the bar; the
    // profile is still unmatchable, which is why the required list exists
    // alongside the threshold rather than instead of it.
    const verdict = assessProfile({ ...FULL, subjects: [] });

    expect(verdict.percent).toBeGreaterThanOrEqual(PUBLISH_THRESHOLD);
    expect(verdict.canPublish).toBe(false);
    expect(verdict.blocking).toEqual(["subjects"]);
    expect(verdict.summary).toContain("cannot publish");
  });

  it("does not block on an optional field", () => {
    const verdict = assessProfile({ ...FULL, languages: [], assetCount: 0 });

    expect(verdict.missing).toEqual(["languages", "assets"]);
    expect(verdict.blocking).toEqual([]);
    expect(verdict.canPublish).toBe(true);
  });
});
