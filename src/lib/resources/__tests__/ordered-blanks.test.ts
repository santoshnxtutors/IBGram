import { describe, expect, it } from "vitest";

import { markNum } from "../marking";
import type { Part } from "../types";

const part = (answer: number[], over: Partial<Part> = {}) =>
  ({ label: "a", text: "", marks: answer.length, kind: "num", answer, ordered: true, solution: "", scheme: [], ...over }) as unknown as Part;

describe("answers asked for in order", () => {
  const row = part([-4, 8, 3]);

  it("keeps the marks for the ones given when one is left out", () => {
    for (const typed of ["?, 8, 3", "-, 8, 3", "– , 8 ; 3"]) expect(markNum(row, typed)).toMatchObject({ got: 2, correct: false });
    expect(markNum(row, "-4, ?, 3").got).toBe(2);
    expect(markNum(row, "-4, 8, ?").got).toBe(2);
  });

  it("reads a point typed in brackets", () => {
    expect(markNum(row, "(-4, 8), 3")).toMatchObject({ got: 3, correct: true });
    expect(markNum(part([-4, 8]), "(-4, 8)")).toMatchObject({ got: 2, correct: true });
  });

  it("still gives nothing for a blank answer, a wrong order or only skipped values", () => {
    expect(markNum(row, "?, ?, ?").got).toBe(0);
    expect(markNum(row, "8, -4, 3").got).toBe(1);
    expect(markNum(row, "").got).toBe(0);
  });

  it("leaves plain, unordered and single answers as they were", () => {
    expect(markNum(row, "-4, 8, 3")).toMatchObject({ got: 3, correct: true });
    expect(markNum(part([2, 5], { ordered: false }), "5, 2")).toMatchObject({ got: 2, correct: true });
    expect(markNum(part([-4]), "-4")).toMatchObject({ got: 1, correct: true });
    expect(markNum(part([1200, 5]), "1200, 5")).toMatchObject({ got: 2, correct: true });
  });
});
