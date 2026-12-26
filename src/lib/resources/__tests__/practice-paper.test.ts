import { describe, expect, it } from "vitest";

import { buildPractice, fitsChoice, practiceKey, practiceOf, practiceTitle, type PracticeCandidate } from "../practice-paper";
import { paperOfMock } from "../programme";

const q = (id: string, extra: Partial<PracticeCandidate> = {}): PracticeCandidate => ({ id, topic: "algebra/one", difficulty: 2, paper: null, marks: 5, by: { B: 5 }, tried: false, ...extra });
const many = (n: number, make: (i: number) => Partial<PracticeCandidate>) => Array.from({ length: n }, (_, i) => q(`q${i}`, make(i)));
const fixed = () => 0.5;

describe("a practice paper's key", () => {
  it("holds the whole choice, there and back", () => {
    expect(practiceOf(practiceKey({ minutes: 60, focus: "D" }))).toEqual({ minutes: 60, area: null, criterion: "D", paper: null });
    expect(practiceOf(practiceKey({ minutes: 30, area: "number-and-algebra", focus: "P1" }))).toEqual({ minutes: 30, area: "number-and-algebra", criterion: null, paper: "P1" });
  });
  it("is read as its DP paper by the exam room, so the calculator rule holds", () => {
    expect(paperOfMock("practice-30-in-calculus-p1")).toBe("P1");
    expect(paperOfMock("practice-60-d")).toBeNull();
  });
  it("refuses anything else, mock keys included", () => {
    for (const key of ["mock-1", "hl-mock-1-p1", "practice-45-d", "practice-30-e", "practice-30-in-../x-d", "practice-30-p4", "", null]) expect(practiceOf(key)).toBeNull();
  });
  it("names the paper", () => {
    expect(practiceTitle(practiceOf("practice-60-d")!, null)).toBe("Criterion D practice");
    expect(practiceTitle(practiceOf("practice-30-in-calculus-p2")!, "Calculus")).toBe("Paper 2 practice: Calculus");
  });
});

describe("choosing the questions", () => {
  const b30 = practiceOf("practice-30-b")!;

  it("takes only questions with at least half their marks on the criterion", () => {
    expect(fitsChoice(q("x", { marks: 6, by: { B: 3, C: 3 } }), b30)).toBe(true);
    expect(fitsChoice(q("x", { marks: 6, by: { B: 2, C: 4 } }), b30)).toBe(false);
  });
  it("fills the time, easier first", () => {
    const paper = buildPractice(many(40, (i) => ({ topic: `algebra/${i % 8}`, difficulty: 1 + (i % 4) })), b30, { random: fixed })!;
    expect(paper).toMatchObject({ marks: 25, minutes: 30 });
    const levels = paper.ids.map((id) => 1 + (Number(id.slice(1)) % 4));
    expect(levels).toEqual([...levels].sort());
    expect(new Set(paper.ids).size).toBe(paper.ids.length);
  });
  it("takes new questions before tried ones, and spreads the topics", () => {
    const paper = buildPractice(many(40, (i) => ({ topic: `algebra/${i % 10}`, tried: i < 20 })), b30, { random: fixed })!;
    expect(paper.ids.every((id) => Number(id.slice(1)) >= 20)).toBe(true);
    expect(new Set(paper.ids.map((id) => Number(id.slice(1)) % 10)).size).toBe(paper.ids.length);
  });
  it("stays inside one topic area", () => {
    const pool = many(40, (i) => ({ topic: `${i % 2 ? "algebra" : "geometry"}/${i % 6}` }));
    const paper = buildPractice(pool, practiceOf("practice-30-in-geometry-b")!, { random: fixed })!;
    expect(paper.ids.every((id) => Number(id.slice(1)) % 2 === 0)).toBe(true);
  });
  it("gives a thin area a shorter paper with a shorter clock, and too thin a one none", () => {
    expect(buildPractice(many(3, () => ({})), b30, { random: fixed })).toMatchObject({ marks: 15, minutes: 20 });
    expect(buildPractice(many(2, () => ({})), b30, { random: fixed })).toBeNull();
  });
  it("sets AA papers as Section A short questions, then Section B long ones", () => {
    const pool = [...many(60, (i) => ({ paper: "P1", topic: `calculus/${i % 9}`, marks: 4 + (i % 14) }))];
    const paper = buildPractice(pool, practiceOf("practice-60-p1")!, { sections: true, random: fixed })!;
    const marks = paper.ids.map((id) => 4 + (Number(id.slice(1)) % 14));
    const firstLong = marks.findIndex((m) => m >= 12);
    expect(firstLong).toBeGreaterThan(0);
    expect(marks.slice(0, firstLong).every((m) => m <= 9)).toBe(true);
    expect(marks.slice(firstLong).every((m) => m >= 12)).toBe(true);
    expect(Math.abs(paper.marks - 55)).toBeLessThanOrEqual(2);
  });
  it("sets Paper 3 as one or two long questions", () => {
    const pool = many(30, (i) => ({ paper: "P3", topic: `calculus/${i % 9}`, marks: i < 10 ? 15 : 25 + (i % 5) }));
    expect(buildPractice(pool, practiceOf("practice-60-p3")!, { sections: true, random: fixed })!.ids).toHaveLength(2);
    expect(buildPractice(pool, practiceOf("practice-30-p3")!, { sections: true, random: fixed })!.ids).toHaveLength(1);
  });
});
