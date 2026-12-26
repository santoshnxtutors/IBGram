import { describe, expect, it } from "vitest";

import { GRADE_EVIDENCE_MARKS, estimatedMypGrade, levelFor, mypGradeOf } from "../marking";

/**
 * MYP: each criterion is a level 0–8 in five IB bands (0, 1–2, 3–4, 5–6, 7–8); the four levels
 * add up to 32 and the IB grade boundaries turn that total into a grade 1–7.
 */

describe("criterion level 0–8", () => {
  it("estimates the level from the share of marks and names its IB band", () => {
    expect(levelFor(0, 10)).toEqual({ level: 0, band: "0" });
    expect(levelFor(1, 40)).toEqual({ level: 0, band: "0" });
    expect(levelFor(1, 8)).toEqual({ level: 1, band: "1–2" });
    expect(levelFor(2, 10)).toEqual({ level: 2, band: "1–2" });
    expect(levelFor(4, 10)).toEqual({ level: 3, band: "3–4" });
    expect(levelFor(6, 10)).toEqual({ level: 5, band: "5–6" });
    expect(levelFor(3, 4)).toEqual({ level: 6, band: "5–6" });
    expect(levelFor(9, 10)).toEqual({ level: 7, band: "7–8" });
    expect(levelFor(10, 10)).toEqual({ level: 8, band: "7–8" });
    expect(levelFor(0, 0)).toBeNull();
  });
});

describe("MYP grade from the total out of 32", () => {
  it("follows the IB grade boundaries", () => {
    const edges: [number, number][] = [
      [0, 1], [5, 1], [6, 2], [9, 2], [10, 3], [14, 3], [15, 4], [18, 4], [19, 5], [23, 5], [24, 6], [27, 6], [28, 7], [32, 7],
    ];
    for (const [total, grade] of edges) expect([total, mypGradeOf(total)]).toEqual([total, grade]);
  });

  it("estimates a grade only when all four criteria have enough work", () => {
    const enough = GRADE_EVIDENCE_MARKS;
    const rows = [
      { key: "A", got: enough * 0.75, max: enough },
      { key: "B", got: enough * 0.5, max: enough },
      { key: "C", got: enough * 0.625, max: enough },
      { key: "D", got: enough * 0.75, max: enough },
    ];
    expect(estimatedMypGrade(rows)).toEqual({ grade: 5, total: 21, levels: { A: 6, B: 4, C: 5, D: 6 } });
    expect(estimatedMypGrade(rows.slice(0, 3))).toBeNull();
    expect(estimatedMypGrade([...rows.slice(0, 3), { key: "D", got: 5, max: enough - 1 }])).toBeNull();
  });
});
