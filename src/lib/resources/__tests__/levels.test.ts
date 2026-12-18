import { describe, expect, it } from "vitest";

import { LEVELS, levelInfo, levelOf } from "../levels";
import { markNum } from "../marking";
import type { Part } from "../types";

describe("levels", () => {
  it("reads the level from difficulty 1–5", () => {
    expect([1, 2, 3, 4, 5].map(levelOf)).toEqual(["easy", "easy", "medium", "hard", "extra"]);
    expect(levelOf(null)).toBe("easy");
  });

  it("has four levels with grade bands", () => {
    expect(LEVELS.map((l) => l.band)).toEqual(["Grade 4", "Grades 5–6", "Grade 7", "Beyond 7"]);
    expect(levelInfo("extra").name).toBe("Extra hard");
  });
});

describe("volume and mass units", () => {
  const part = (unit: string) => ({ label: "a", text: "", marks: 1, kind: "num", answer: [18.8], tolerance: 0.05, unit }) as Part;
  it("reads L, litres, mL and kilograms as the same units", () => {
    expect(markNum(part("litres"), "18.8 L").got).toBe(1);
    expect(markNum(part("L"), "18.8 litres").got).toBe(1);
    expect(markNum(part("kg"), "18.8 kilograms").got).toBe(1);
    expect(markNum(part("litres"), "18.8 mL").got).toBe(0);
  });

  it("reads a superscript power followed by a worded unit", () => {
    const cells = { label: "a", text: "", marks: 1, kind: "num", answer: [2.25e6], tolerance: 0.01e6, unit: "cells per cm²" } as Part;
    expect(markNum(cells, "2.25 × 10⁶ cells per cm²").got).toBe(1);
    expect(markNum(cells, "2.25 × 10⁶ cells per mm²").got).toBe(0);
  });

  it("reads 93,144 as two numbers when two are asked for, and 93,144 as one when one is", () => {
    const two = { label: "a", text: "", marks: 2, kind: "num", answer: [93, 144], ordered: true } as Part;
    expect(markNum(two, "93,144").got).toBe(2);
    const one = { label: "a", text: "", marks: 1, kind: "num", answer: [93144] } as Part;
    expect(markNum(one, "93,144").got).toBe(1);
  });
});

describe("units typed the way students type them", () => {
  const part = (unit: string, answer: number) => ({ label: "a", text: "", marks: 1, kind: "num", answer: [answer], unit }) as Part;
  it("accepts per for /, um for µm, words for symbols, and commas in big numbers", () => {
    expect(markNum(part("µm", 8.4), "8.4 um").got).toBe(1);
    expect(markNum(part("µm", 8.4), "8.4 micrometres").got).toBe(1);
    expect(markNum(part("cells per cm²", 2250000), "2,250,000 cells/cm²").got).toBe(1);
    expect(markNum(part("bacteria per mL", 23578.5), "2.36 × 10⁴ per mL").got).toBe(1);
    expect(markNum(part("µg/mL", 1.744), "1.74 ug per mL").got).toBe(1);
    expect(markNum(part("m/s", 3), "3 m per s").got).toBe(1);
  });

  it("still rejects a different unit", () => {
    expect(markNum(part("µm", 8.4), "8.4 mm").got).toBe(0);
    expect(markNum(part("cells per cm²", 2250000), "2250000 cells per mm²").got).toBe(0);
    expect(markNum(part("mol/dm³", 2), "2 g/dm³").got).toBe(0);
    expect(markNum(part("mol/dm³", 2), "2 cells/dm³").got).toBe(0);
    expect(markNum(part("m/s", 3), "3 km/h").got).toBe(0);
  });
});


describe("powers written after a unit", () => {
  const part = (unit: string, answer: number): Part => ({ label: "a", text: "", marks: 1, kind: "num", criterion: "A", answer: [answer], unit, tolerance: answer / 100 }) as Part;
  const ok = (unit: string, answer: number, typed: string) => markNum(part(unit, answer), typed).correct;

  it("does not let the power of a wrong unit slip through as part of the number", () => {
    for (const typed of ["3 cm^2", "3 cm2", "3 km^2", "3 mm²"]) expect(ok("m²", 3, typed)).toBe(false);
    expect(ok("m³", 3, "3 cm^3")).toBe(false);
    expect(ok("m/s²", 9.8, "9.8 m/s")).toBe(false);
  });

  it("accepts the right unit with its power typed any usual way", () => {
    for (const typed of ["3 m^2", "3 m2", "3m2", "3 m^(2)", "3 m²"]) expect(ok("m²", 3, typed)).toBe(true);
    for (const typed of ["9.8 m/s^2", "9.8 m/s2", "9.8 m s^-2", "9.8 m s⁻²"]) expect(ok("m/s²", 9.8, typed)).toBe(true);
    for (const typed of ["0.5 mol dm^-3", "0.5 mol/dm3"]) expect(ok("mol/dm³", 0.5, typed)).toBe(true);
    for (const typed of ["4 s^-1", "4 /s"]) expect(ok("s⁻¹", 4, typed)).toBe(true);
  });

  it("keeps e-notation, powers of ten and roots as numbers", () => {
    for (const typed of ["600", "6e2", "6E2 cm", "6 × 10^2 cm", "6x10^2"]) expect(ok("cm", 600, typed)).toBe(true);
    for (const typed of ["sqrt3", "sqrt(3) cm"]) expect(ok("cm", Math.sqrt(3), typed)).toBe(true);
    expect(ok("J", 3e-5, "3E-5 J")).toBe(true);
  });
});

describe("Standard and Extended maths", () => {
  it("hides Extended-only topics and questions from Standard holders only", async () => {
    const { inTier } = await import("../suite-tree");
    expect(inTier(true, false)).toBe(false);
    expect(inTier(true, true)).toBe(true);
    expect(inTier(false, false)).toBe(true);
    expect(inTier(undefined, false)).toBe(true);
  });

  it("gives each tier its own mocks plus the shared ones", async () => {
    const { mockInTier } = await import("../suite-tree");
    expect(mockInTier(null, false)).toBe(true);
    expect(mockInTier(null, true)).toBe(true);
    expect(mockInTier("standard", false)).toBe(true);
    expect(mockInTier("standard", true)).toBe(false);
    expect(mockInTier("extended", true)).toBe(true);
    expect(mockInTier("extended", false)).toBe(false);
  });

  it("reads tier and elite on mocks from the tree", async () => {
    const { readSuite } = await import("../suite-tree");
    const tree = readSuite({
      branches: [{ slug: "number", title: "Number", topics: [{ slug: "surds", title: "Surds", year: 5, extended: true, subtopics: [] }] }],
      skills: [],
      mocks: [
        { key: "elite-1", title: "Level up 1", year: 5, minutes: 120, tier: "extended", elite: true, summary: "" },
        { key: "myp4-test-1", title: "MYP 4 test", year: 4, minutes: 90, summary: "" },
      ],
    });
    expect(tree.mocks.map((m) => [m.key, m.tier, m.elite])).toEqual([["elite-1", "extended", true], ["myp4-test-1", null, false]]);
  });
});
