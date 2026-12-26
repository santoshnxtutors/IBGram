import { describe, expect, it } from "vitest";

import { nextBand, RUBRIC_BANDS, rubricFor, type AnyBand } from "../criterion-rubric";
import { levelFor } from "../marking";
import { profileFor } from "../subjects";

const subjects = ["Mathematics", "Biology", "Chemistry", "Physics", "Integrated sciences"];

describe("criterion rubric", () => {
  it.each(subjects)("%s: every criterion says what each band looks like and what to do next", (subject) => {
    for (const key of Object.keys(profileFor(subject).criteria).filter((k) => /^[A-D]$/.test(k))) {
      const rubric = rubricFor(profileFor(subject), key)!;
      expect(rubric.about.length).toBeGreaterThan(20);
      const bands = RUBRIC_BANDS.map((b) => rubric.bands[b]);
      const steps = (["0", ...RUBRIC_BANDS] as AnyBand[]).map((b) => rubric.next[b]);
      expect(new Set([...bands, ...steps]).size).toBe(9);
      for (const line of [...bands, ...steps]) expect(line).toMatch(/^[A-Z].{20,190}[.?]$/);
    }
  });

  it("gives the sciences their own words, and nothing for DP objectives", () => {
    expect(rubricFor(profileFor("Physics"), "B")!.about).toMatch(/investigation/);
    expect(rubricFor(profileFor("Mathematics"), "B")!.about).toMatch(/pattern/);
    expect(rubricFor(profileFor("Mathematics"), "AO1")).toBeNull();
    expect(rubricFor(profileFor("Mathematics"), "toString")).toBeNull();
  });

  it("knows the next band for every level a student can be shown", () => {
    const shown = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((got) => nextBand(levelFor(got, 8)!.band));
    expect(shown).toEqual(["1–2", "3–4", "3–4", "5–6", "5–6", "7–8", "7–8", null, null]);
  });
});
