import { describe, expect, it } from "vitest";

import { ladderState, markExpr, markNum, markPart, parseNumbers, schemeItems } from "../marking";
import { niceRound, priceLabel } from "../money";
import { buildPlan, splitWeeks, weeksBetween, type PlannerContent } from "../planner";
import { accessLabel, type Part } from "../types";
import { validateImport } from "../validate";

/**
 * The parts of Resources that decide a mark or a price. Everything a student
 * sees as a score comes through markPart; everything charged comes through
 * niceRound. A regression in either is a wrong grade or a wrong bill.
 */

const num = (answer: number[], extra: Partial<Part> = {}): Part => ({
  label: "a",
  text: "",
  marks: 2,
  kind: "num",
  answer,
  scheme: ["M1 Method", "A1 Answer"],
  solution: "s",
  ...extra,
});

describe("parseNumbers: what students type", () => {
  it.each([
    ["x = 5 or x = -8", [5, -8]],
    ["−1/2 and 2", [-0.5, 2]],
    ["(2, 3)", [2, 3]],
    ["4 s", [4]],
    ["12 cm^2", [12]],
    ["1,250", [1250]],
    ["2 ± √3", [2 + Math.sqrt(3), 2 - Math.sqrt(3)]],
    ["(8 ± √20)/2", [(8 + Math.sqrt(20)) / 2, (8 - Math.sqrt(20)) / 2]],
    ["4 3/5", [4.6]],
    ["7.5e7", [7.5e7]],
    ["7.5 x 10^7", [7.5e7]],
    ["105sqrt3/26", [(105 * Math.sqrt(3)) / 26]],
    ["2pi", [2 * Math.PI]],
  ])("%s", (typed, expected) => {
    const got = parseNumbers(typed);
    expect(got).not.toBeNull();
    expect(got!.length).toBe(expected.length);
    got!.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 9));
  });

  it("refuses a half-readable answer rather than marking part of it", () => {
    expect(parseNumbers("5 or banana")).toBeNull();
    expect(parseNumbers("")).toBeNull();
  });
});

describe("markNum", () => {
  it("gives full marks for every root, in any order", () => {
    expect(markNum(num([2, 3]), "x=3, x=2")).toMatchObject({ got: 2, correct: true });
  });
  it("costs a mark for each extra value", () => {
    expect(markNum(num([2, 3]), "2, 3, 4")).toMatchObject({ got: 1, correct: false });
  });
  it("keeps order when the answer is a coordinate", () => {
    expect(markNum(num([4, -2.5], { ordered: true }), "(-2.5, 4)").got).toBe(0);
    expect(markNum(num([4, -2.5], { ordered: true }), "(4, -2.5)").got).toBe(2);
  });
  it("accepts 3 significant figures for an irrational answer", () => {
    expect(markNum(num([Math.sqrt(2)]), "1.41").correct).toBe(true);
    expect(markNum(num([Math.sqrt(2)]), "1.4").correct).toBe(false);
  });
});

describe("markExpr", () => {
  const expr = (e: string, form: Part["form"] = null): Part => ({ label: "a", text: "", marks: 2, kind: "expr", expr: e, form, solution: "s" });
  it("accepts any equivalent form, in the question's own letter", () => {
    expect(markExpr(expr("(24-8t^2)/(t^2+3)^2"), "(24 - 8t²)/(t² + 3)²").correct).toBe(true);
    expect(markExpr(expr("n^2+3n"), "n(n+3)").correct).toBe(true);
    expect(markExpr(expr("x^2+5x+6"), "y = (x+2)(x+3)").correct).toBe(true);
  });
  it("holds a 'factorised' part to a product, and an 'expanded' one to no brackets", () => {
    expect(markExpr(expr("x^2+5x+6", "factorised"), "x^2+5x+6").got).toBe(0);
    expect(markExpr(expr("x^2+5x+6", "factorised"), "(x+3)(x+2)").got).toBe(2);
    expect(markExpr(expr("(x+2)(x+3)", "expanded"), "(x+2)(x+3)").got).toBe(0);
  });
  it("does not take '1*(…)' or '-1*(…)' as factorised, but takes real factor forms", () => {
    const f = expr("x^2-5x+6", "factorised");
    expect(markExpr(f, "1*(x^2-5x+6)").got).toBe(0);
    expect(markExpr(f, "(x^2-5x+6)*1").got).toBe(0);
    expect(markExpr(expr("-x^2+5x-6", "factorised"), "-1*(x^2-5x+6)").got).toBe(0);
    expect(markExpr(f, "(x-2)(x-3)").got).toBe(2);
    expect(markExpr(expr("2x+4", "factorised"), "2(x+2)").got).toBe(2);
    expect(markExpr(expr("x^2-6x+9", "factorised"), "(x-3)^2").got).toBe(2);
    expect(markExpr(expr("x^2+5x", "factorised"), "x(x+5)").got).toBe(2);
  });
  it("rejects a different expression", () => {
    expect(markExpr(expr("x^2+5x+6"), "x^2+5x+7").got).toBe(0);
  });
});

describe("markPart: method marks the student claims", () => {
  it("lets a wrong answer claim its M lines but never full marks", () => {
    const part = num([5], { marks: 2, scheme: ["M1 Sets up the equation", "A1 5"] });
    const result = markPart(part, "6", [0, 1]);
    expect(result.claimable).toEqual([true, false]);
    expect(result.got).toBe(1);
  });
  it("gives a blank auto-marked part no method marks to claim", () => {
    const part = num([5], { marks: 2, scheme: ["M1 Sets up the equation", "A1 5"] });
    const result = markPart(part, "  ", [0]);
    expect(result.claimable).toEqual([false, false]);
    expect(result.got).toBe(0);
  });
  it("scores a self-marked part by its ticks", () => {
    const part: Part = { label: "a", text: "", marks: 3, kind: "self", scheme: ["M1 a", "A1 b", "R1 c"], solution: "s" };
    expect(markPart(part, "", [0, 2]).got).toBe(2);
  });
  it("shows a display answer when one is given, else short decimals", () => {
    expect(markPart(num([Math.sqrt(2)]), "").expected).toBe("≈ 1.41");
    expect(markPart(num([2.5]), "").expected).toBe("2.5");
    expect(markPart(num([1], { display: "$4 \\pm \\sqrt{5}$" }), "").expected).toBe("$4 \\pm \\sqrt{5}$");
  });
  it("reads scheme codes and their marks", () => {
    expect(schemeItems(["M1 Uses the formula", "A2 Both roots", "AG Shown"])).toEqual([
      { code: "M1", marks: 1, text: "Uses the formula" },
      { code: "A2", marks: 2, text: "Both roots" },
      { code: "AG", marks: 0, text: "Shown" },
    ]);
  });
});

describe("ladderState", () => {
  it("opens rung n only after 80% on rung n−1", () => {
    const state = ladderState([
      { rung: 1, score: 7, max: 10 },
      { rung: 1, score: 8, max: 10 },
      { rung: 2, score: 5, max: 10 },
    ]);
    expect(state.map((r) => r.open)).toEqual([true, true, false, false, false]);
    expect(state[0].passed).toBe(true);
    expect(state[1].best).toBe(0.5);
  });
});

describe("prices", () => {
  it.each([
    [33.05, 34],
    [7.12, 7.2],
    [745, 750],
    [1412, 1500],
    [9, 9],
  ])("niceRound(%s) = %s, never below the converted price", (value, expected) => {
    expect(niceRound(value)).toBe(expected);
    expect(niceRound(value)).toBeGreaterThanOrEqual(value);
  });
  it("labels prices in the buyer's currency", () => {
    expect(priceLabel(2999, "INR")).toContain("2,999");
    expect(priceLabel(9, "USD")).toContain("9");
  });
});

describe("planner", () => {
  const content: PlannerContent = {
    phases: [
      { key: "gaps", name: "Close the gaps", share: 0.35, focus: "f", tasks: ["Revise {topic} in {subject}."] },
      { key: "practice", name: "Practice", share: 0.35, focus: "f", tasks: ["Questions on {topic}."] },
      { key: "mocks", name: "Mocks", share: 0.2, focus: "f", tasks: ["A timed {subject} paper."] },
      { key: "final", name: "Final", share: 0.1, focus: "f", tasks: ["Light review of {subject}."] },
    ],
    subjects: [{ name: "Maths", programme: "IB DP", topics: ["Algebra", "Calculus"] }],
  };

  it("splits weeks by share, every phase at least one, totals exact", () => {
    const split = splitWeeks([0.35, 0.35, 0.2, 0.1], 10);
    expect(split.reduce((a, b) => a + b, 0)).toBe(10);
    expect(split.every((n) => n >= 1)).toBe(true);
  });
  it("builds one week per week to the exam and keeps to the later phases when time is short", () => {
    expect(weeksBetween("2027-01-04", "2027-03-01")).toBe(8);
    const long = buildPlan(content, { start: "2027-01-04", exam: "2027-03-01", subjects: ["Maths"], hours: 10 });
    expect(long.error).toBeNull();
    expect(long.weeks).toHaveLength(8);
    expect(long.weeks[0].items[0].task).toBe("Revise Algebra in Maths.");
    const short = buildPlan(content, { start: "2027-01-04", exam: "2027-01-18", subjects: ["Maths"], hours: 10 });
    expect(short.weeks.map((w) => w.phase.key)).toEqual(["mocks", "final"]);
  });
  it("says why when it cannot plan", () => {
    expect(buildPlan(content, { start: "2027-01-04", exam: "2027-01-01", subjects: ["Maths"], hours: 5 }).error).toMatch(/at least a few days/);
    expect(buildPlan(content, { start: "2027-01-04", exam: "2027-03-01", subjects: [], hours: 5 }).error).toMatch(/subject/);
  });
});

describe("validateImport", () => {
  const product = {
    slug: "test-practice",
    kind: "practice",
    programme: "IB DP",
    title: "Test practice",
    summary: "A short test.",
    description: "Long description.",
    details: {},
    priceInr: 299,
    priceUsd: 5,
    status: "draft",
    position: 1,
  };
  const question = {
    code: "TST-01",
    mode: "paper",
    stem: "Solve $x^2 - 5x + 6 = 0$.",
    difficulty: 2,
    calculator: false,
    parts: [{ label: "a", text: "Find $x$.", marks: 2, kind: "num", answer: [2, 3], check: { zeros: "x^2-5x+6" }, scheme: ["M1 Factorises", "A1 Both roots"], solution: "$(x-2)(x-3)=0$" }],
  };

  it("passes a well-formed file", () => {
    const v = validateImport({ format: "ibgram-resources/1", product, questions: [question] });
    expect(v.errors).toEqual([]);
    expect(v.marks).toBe(2);
  });
  it("recomputes a numeric answer instead of trusting it", () => {
    const wrong = { ...question, parts: [{ ...question.parts[0], answer: [2, 4] }] };
    expect(validateImport({ format: "ibgram-resources/1", product, questions: [wrong] }).errors.join(" ")).toMatch(/zeros|check/);
  });
  it("refuses claims the site may not make", () => {
    const official = { ...product, summary: "An official IB past paper." };
    expect(validateImport({ format: "ibgram-resources/1", product: official, questions: [question] }).errors.length).toBeGreaterThan(0);
  });
  it("reads an expression in the question's letter, as the marker does", () => {
    const expr = { ...question, parts: [{ label: "a", text: "t", marks: 1, kind: "expr", expr: "n^2+3n", scheme: ["A1 n(n+3)"], solution: "s" }] };
    expect(validateImport({ format: "ibgram-resources/1", product, questions: [expr] }).errors).toEqual([]);
  });
  it("reports a question that is not an object instead of throwing", () => {
    const v = validateImport({ format: "ibgram-resources/1", product, questions: [null, question] });
    expect(v.errors).toContain("questions[0] is not an object");
  });
});

describe("accessLabel", () => {
  it.each([
    [365, "1 year"],
    [730, "2 years"],
    [182, "6 months"],
    [30, "1 month"],
    [45, "45 days"],
    [1, "1 day"],
  ])("%i days -> %s", (days, label) => {
    expect(accessLabel(days)).toBe(label);
  });
});
