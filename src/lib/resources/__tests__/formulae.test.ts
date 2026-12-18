import { describe, expect, it } from "vitest";

import { findFormulae, formulaeFor } from "../formulae";

const names = (course: "AA" | "AI" | null) => formulaeFor(course).flatMap((s) => s.lines.map((l) => l.name));
const line = (course: "AA" | "AI", name: string) => formulaeFor(course).flatMap((s) => s.lines).find((l) => l.name === name);

describe("formula booklets", () => {
  it("keeps the MYP booklet when there is no DP course", () => {
    expect(names(null)).toContain("Compound interest");
    expect(names(null)).not.toContain("De Moivre's theorem");
  });

  it("gives each DP course its own lines, in topic order", () => {
    expect(formulaeFor("AA").map((s) => s.title)).toEqual(["Prior learning", "Number and algebra", "Functions", "Geometry and trigonometry", "Statistics and probability", "Calculus"]);
    expect(names("AA")).toContain("Integration by parts");
    expect(names("AA")).not.toContain("Transition matrices");
    expect(names("AI")).toContain("Transition matrices");
    expect(names("AI")).not.toContain("Integration by parts");
  });

  it("marks a line HL only where that course has it at HL", () => {
    expect(line("AA", "Laws of logarithms")?.hl).toBe(false);
    expect(line("AI", "Laws of logarithms")?.hl).toBe(true);
    expect(line("AA", "Bayes' theorem")?.hl).toBe(true);
    expect(line("AI", "Trapezoidal rule")?.hl).toBe(false);
  });

  it("has no repeated names within a booklet (they key the rows)", () => {
    for (const course of [null, "AA", "AI"] as const) expect(new Set(names(course)).size).toBe(names(course).length);
  });

  it("searches by name, by section and by HL", () => {
    const aa = formulaeFor("AA");
    expect(findFormulae(aa, "binomial").flatMap((s) => s.lines.map((l) => l.name))).toEqual(["Binomial coefficient", "Binomial theorem", "Binomial series, any rational n", "Binomial distribution"]);
    expect(findFormulae(aa, "calculus").map((s) => s.title)).toEqual(["Calculus"]);
    expect(findFormulae(aa, "HL").flatMap((s) => s.lines).every((l) => l.hl)).toBe(true);
  });
});
