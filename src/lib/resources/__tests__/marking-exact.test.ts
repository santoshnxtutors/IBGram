import { describe, expect, it } from "vitest";

import { asksExact, markNum, markPart, ROUNDED_NOTE } from "../marking";
import type { Part } from "../types";

const part = (text: string, answer: number[], over: Partial<Part> = {}) =>
  ({ label: "a", text, marks: 3, kind: "num", answer, solution: "", scheme: ["M1 Method", "A2 Answer"], ...over }) as unknown as Part;

describe("a part that asks for an exact value", () => {
  const root2 = part("Find the exact value of $x$.", [Math.SQRT2]);

  it("gives an exact form full marks, however it is typed", () => {
    for (const typed of ["√2", "sqrt(2)", "sqrt2", "2/√2", "2^0.5", "2^(1/2)", "x = √2"]) expect(markNum(root2, typed), typed).toMatchObject({ got: 3, correct: true });
    for (const typed of ["3π/4", "3pi/4", "0.75π"]) expect(markNum(part("Find the exact area.", [(3 * Math.PI) / 4]), typed), typed).toMatchObject({ got: 3, correct: true });
    for (const typed of ["ln 5", "ln5", "ln(5)"]) expect(markNum(part("Find the exact time.", [Math.log(5)]), typed), typed).toMatchObject({ got: 3, correct: true });
    expect(markNum(part("Find the exact value.", [2 * Math.E]), "2e").correct).toBe(true);
    expect(markNum(part("Find the exact area.", [18 * Math.sqrt(3)], { unit: "cm²" }), "18√3 cm²").correct).toBe(true);
  });

  it("takes one mark off a rounded decimal and says why", () => {
    for (const typed of ["1.41", "1.414", "1.4142135623", "x = 1.41"]) expect(markNum(root2, typed), typed).toEqual({ got: 2, correct: false, note: ROUNDED_NOTE });
    expect(markNum({ ...root2, marks: 1 } as Part, "1.41").got).toBe(0);
    expect(markNum(part("Find the exact area.", [18 * Math.sqrt(3)], { unit: "cm²" }), "31.2 cm²").got).toBe(2);
    expect(markNum(part("Find the exact volume.", [100000 * Math.PI]), "3.14 × 10^5").got).toBe(2);
    expect(markNum(part("Find the exact volume.", [100 * Math.PI]), "314").got).toBe(2);
  });

  it("accepts a decimal that is the whole answer", () => {
    expect(markNum(part("Find the exact value.", [0.0625]), "0.0625").correct).toBe(true);
    expect(markNum(part("Find the exact value.", [0.0625]), "1/16").correct).toBe(true);
    expect(markNum(part("Find the exact value.", [1996.09375]), "2000").got).toBe(2);
  });

  it("still gives a wrong answer nothing", () => {
    for (const typed of ["1.5", "√3", ""]) expect(markNum(root2, typed).got, typed).toBe(0);
  });

  it("takes the mark once, not once per value", () => {
    const pair = part("Find the exact values of $x$.", [Math.SQRT2, -Math.SQRT2], { marks: 4 });
    expect(markNum(pair, "√2, -√2").got).toBe(4);
    expect(markNum(pair, "±√2").got).toBe(4);
    expect(markNum(pair, "1.41, -1.41").got).toBe(3);
    expect(markNum(pair, "√2, -1.41").got).toBe(3);
  });

  it("does not show a rounded answer as the expected one", () => {
    expect(markPart(root2, "2").expected).toBe("≈ 1.41 (exact value in the solution)");
    expect(markPart(part("Find $x$.", [Math.SQRT2]), "2").expected).toBe("≈ 1.41");
  });
});

describe("which parts ask for an exact value", () => {
  it("reads the wording", () => {
    for (const text of ["Hence find the exact value of $k$.", "Solve $f(x) = 20$. Give your answers in exact form.", "Find, for $0.5 < x < 3$, the exact area of $R$.", "Solve it, giving your answers exactly.", "Find the exact coordinates of the point nearest to $O$."])
      expect(asksExact(text), text).toBe(true);
    for (const text of [
      "There are exactly two solutions. Find them.",
      "Find the value of $k$ for which there are exactly 3 roots.",
      "Give your answer exactly or to 3 significant figures.",
      "Find the exact cost, to the nearest euro.",
      "Find the largest $r$ for which the estimate is within $0.5$ of the exact value.",
      "Find the percentage error, taking the model value as exact.",
      "Find the mean of the values exactly as typed.",
      "Find $x$.",
    ])
      expect(asksExact(text), text).toBe(false);
  });

  it("leaves a part alone when only one of its answers has to be exact", () => {
    expect(asksExact("Find the exact volume, and the percentage error of the estimate.", 2)).toBe(false);
    expect(asksExact("Find the exact rainfall, and hence the mean rate.", 2)).toBe(false);
    expect(asksExact("Find the exact coordinates of $P$.", 2)).toBe(true);
    expect(asksExact("Find the exact value of $a$ and the exact value of $b$.", 2)).toBe(true);
  });
});
