import { describe, expect, it } from "vitest";

import { markNum } from "../marking";
import type { Part } from "../types";

/** A value typed after its name, as students write it: "μ = 30.7", "t ≈ 12.5" (found in the DP mock checks, 24 Dec 2026). */

const num = (answer: number[], unit?: string) =>
  ({ label: "a", text: "", marks: 2, kind: "num", answer, unit, solution: "", scheme: [] }) as Part;
const right = (part: Part, given: string) => markNum(part, given).correct;

describe("a name in front of the value", () => {
  it("reads Greek letters and their names", () => {
    for (const given of ["μ = 30.7", "μ=30.7", "mu = 30.7", "\\mu = 30.7", "σ = 30.7", "sigma=30.7", "θ = 30.7", "λ = 30.7"]) expect(right(num([30.7]), given), given).toBe(true);
  });

  it("reads ≈ and subscripts", () => {
    for (const given of ["t ≈ 30.7", "t≈30.7", "x_1 = 30.7", "x_{1} = 30.7"]) expect(right(num([30.7]), given), given).toBe(true);
  });

  it("still marks the value, not the name", () => {
    for (const given of ["μ = 31.9", "t ≈ 29", "sigma = 3.07"]) expect(right(num([30.7]), given), given).toBe(false);
  });

  it("keeps two named values apart", () => {
    expect(right(num([42, 7.8]), "μ = 42, σ = 7.8")).toBe(true);
    expect(right(num([42, 7.8]), "μ = 42, σ = 8.8")).toBe(false);
  });
});
