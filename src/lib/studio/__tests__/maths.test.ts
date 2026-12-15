import { describe, expect, it } from "vitest";

import { CURVE_COLOURS, MathsSyntaxError, compile, evaluate, parse, readGraph, replacesGraph } from "../maths";

/**
 * The expression parser behind the maths board.
 *
 * ## Why this is a security test as much as a maths one
 *
 * JSXGraph plots a JavaScript function. The obvious way to get one from a
 * string is `new Function("x", "return " + input)` — and the input arrives
 * over a data channel from the other person's browser. That is arbitrary code
 * execution in a participant's session, in a lesson with a child in it.
 *
 * So the first describe block below is the one that matters: things that would
 * run under `eval` must be refused here, not executed.
 *
 * ## And a correctness one
 *
 * A plot that is silently wrong is worse than one that refuses. Two cases
 * where a hand-written parser is usually wrong and nobody notices:
 * right-associative `^` (2^3^2 is 512, not 64) and implicit multiplication
 * (`2x`), which every student writes and most parsers reject.
 */

const at = (input: string, x: number) => compile(input)(x);

describe("it never evaluates code", () => {
  it.each([
    "alert(1)",
    "window",
    "globalThis",
    "process.exit()",
    "constructor",
    "this",
    "fetch('/')",
    "x; alert(1)",
    "[].constructor",
    "__proto__",
    "Math.random()",
  ])("refuses %s", (hostile) => {
    expect(() => parse(hostile)).toThrow(MathsSyntaxError);
  });

  it("refuses a function that is not on the allow-list", () => {
    // `Math.random` would make a plot that differs between the two people
    // looking at it, which is its own kind of broken.
    expect(() => parse("random(x)")).toThrow(MathsSyntaxError);
    expect(() => parse("eval(x)")).toThrow(MathsSyntaxError);
  });

  it("refuses an over-long expression before parsing it", () => {
    expect(() => parse("1+".repeat(400) + "1")).toThrow(/too long/i);
  });

  it("explains itself in words a student can act on", () => {
    // "unexpected token at position 7" teaches nobody anything.
    expect(() => parse("sin x")).toThrow(/brackets/i);
    expect(() => parse("(x + 1")).toThrow(/bracket is not closed/i);
    expect(() => parse("")).toThrow(/Type an expression/i);
  });
});

describe("arithmetic", () => {
  it("evaluates the basics", () => {
    expect(at("2 + 3", 0)).toBe(5);
    expect(at("10 - 4", 0)).toBe(6);
    expect(at("3 * 4", 0)).toBe(12);
    expect(at("12 / 4", 0)).toBe(3);
  });

  it("respects precedence", () => {
    expect(at("2 + 3 * 4", 0)).toBe(14);
    expect(at("(2 + 3) * 4", 0)).toBe(20);
  });

  it("makes ^ right-associative", () => {
    /**
     * 2^3^2 is 2^(3^2) = 512, not (2^3)^2 = 64. Left-associative here gives a
     * plot that is confidently and silently wrong — the worst failure this
     * board can have.
     */
    expect(at("2^3^2", 0)).toBe(512);
  });

  it("binds the exponent TIGHTER than the sign — -x^2 is a DOWNWARD parabola", () => {
    /**
     * The bug this test exists for shipped and was caught in review.
     *
     * The grammar was `power := unary ('^' power)?`, so `unary` ate the minus
     * and the exponent squared it: `-2^2` evaluated to **+4** and `-x^2`
     * plotted an upward parabola on a maths teaching tool. Every maths teacher
     * reads -x² as -(x²).
     *
     * The old suite asserted `-5`, `-(2+3)` and `3 - -2` and passed all three
     * — none of them puts a sign in front of a power, which is why it survived.
     */
    expect(at("-2^2", 0)).toBe(-4);
    expect(at("-x^2", 3)).toBe(-9);
    expect(at("-2^2+1", 0)).toBe(-3);
    // Brackets still mean what they say.
    expect(at("(-2)^2", 0)).toBe(4);
  });

  it("accepts a negative exponent, which is how a reciprocal is written", () => {
    // `2^-3` failed at the minus before the exponent became `unary`.
    expect(at("2^-3", 0)).toBeCloseTo(0.125, 12);
    expect(at("x^-1", 4)).toBeCloseTo(0.25, 12);
  });

  it("handles unary minus, including before a bracket", () => {
    expect(at("-5", 0)).toBe(-5);
    expect(at("-(2 + 3)", 0)).toBe(-5);
    expect(at("3 - -2", 0)).toBe(5);
  });
});

describe("implicit multiplication", () => {
  it.each([
    ["2x", 3, 6],
    ["3(x + 1)", 2, 9],
    ["2sin(0)", 0, 0],
    ["(x)(x)", 4, 16],
  ])("reads %s as multiplication", (input, x, expected) => {
    // Every student writes `2x`. A parser that rejects it is one nobody uses.
    expect(at(input, x)).toBeCloseTo(expected, 10);
  });
});

describe("x and constants", () => {
  it("plots in x", () => {
    expect(at("x^2", 4)).toBe(16);
    expect(at("x^2 - 3x + 2", 2)).toBe(0);
  });

  it("knows pi and e", () => {
    expect(at("pi", 0)).toBeCloseTo(Math.PI, 10);
    expect(at("e", 0)).toBeCloseTo(Math.E, 10);
    expect(at("sin(pi)", 0)).toBeCloseTo(0, 10);
  });
});

describe("functions", () => {
  it("evaluates the IB set", () => {
    expect(at("sin(0)", 0)).toBe(0);
    expect(at("cos(0)", 0)).toBe(1);
    expect(at("sqrt(x)", 9)).toBe(3);
    expect(at("abs(x)", -4)).toBe(4);
    expect(at("ln(e)", 0)).toBeCloseTo(1, 10);
    expect(at("log(100)", 0)).toBeCloseTo(2, 10);
  });

  it("nests", () => {
    expect(at("sin(cos(0))", 0)).toBeCloseTo(Math.sin(1), 10);
  });
});

describe("outside the domain", () => {
  it("returns NaN rather than throwing, so the plot draws a gap", () => {
    /**
     * JSXGraph draws a gap for NaN, which is the correct picture for ln(x) at
     * x = -1. Throwing would take the whole plot down because one sampled
     * point was outside the domain — and the sampler visits hundreds.
     */
    expect(Number.isNaN(at("ln(x)", -1))).toBe(true);
    expect(Number.isNaN(at("sqrt(x)", -1))).toBe(true);
  });

  it("treats division by zero as a gap, not Infinity", () => {
    // Infinity makes JSXGraph rescale the whole axis to something unreadable.
    expect(Number.isNaN(at("1/x", 0))).toBe(true);
  });
});

describe("parse then evaluate", () => {
  it("reuses one tree across many samples", () => {
    // The plot samples hundreds of points; re-parsing per point would be the
    // difference between a smooth curve and a janky one on a phone.
    const tree = parse("x^2 + 1");
    expect(evaluate(tree, 0)).toBe(1);
    expect(evaluate(tree, 3)).toBe(10);
    expect(evaluate(tree, -3)).toBe(10);
  });
});

describe("a graph off the wire", () => {
  const curve = (id: string, rest: object = {}) => ({ id, expression: "x^2", colour: CURVE_COLOURS[0], ...rest });

  it("reads what our own screens send", () => {
    const sent = { v: 3, curves: [curve("a"), curve("b", { colour: CURVE_COLOURS[1] })] };
    expect(readGraph(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
    // Everything taken off it, which is news too.
    expect(readGraph({ v: 4, curves: [] })).toEqual({ v: 4, curves: [] });
  });

  it.each([
    ["nothing", null],
    ["a bare list", [curve("a")]],
    ["no count", { curves: [] }],
    ["a count that cannot be counted from", { v: Number.MAX_VALUE, curves: [] }],
    ["a count of zero", { v: 0, curves: [] }],
    ["curves that are not a list", { v: 1, curves: { length: 2 } }],
  ])("refuses %s", (_what, raw) => {
    expect(readGraph(raw)).toBeNull();
  });

  it.each([
    ["an expression that is an object, which took the classroom down", { expression: { toString: "x" } }],
    ["an empty expression", { expression: "" }],
    ["a page of one", { expression: "x+".repeat(400) }],
    ["a colour that fetches", { colour: "url(https://example.com/seen)" }],
    ["an id that is a number", { id: 7 }],
    ["an id as long as a message", { id: "a".repeat(65) }],
  ])("leaves out a curve with %s, and keeps the rest", (_what, bad) => {
    expect(readGraph({ v: 1, curves: [null, curve("bad", bad), curve("good")] })?.curves).toEqual([curve("good")]);
  });

  it("copies nothing it did not name, holds one curve to an id and five at most", () => {
    expect(readGraph({ v: 1, curves: [curve("a", { href: "https://example.com" })] })?.curves).toEqual([curve("a")]);
    expect(readGraph({ v: 1, curves: [curve("a"), curve("a", { expression: "2x" })] })?.curves).toHaveLength(1);
    expect(readGraph({ v: 1, curves: ["a", "b", "c", "d", "e", "f"].map((id) => curve(id)) })?.curves).toHaveLength(5);
  });

  it("takes the newer graph, and of two made at once the same one on both screens", () => {
    const at = (v: number, id: string) => ({ v, curves: [curve(id) as never] });
    expect(replacesGraph(at(1, "a"), at(2, "b"))).toBe(true);
    expect(replacesGraph(at(2, "a"), at(1, "b"))).toBe(false);
    expect(replacesGraph(at(2, "a"), at(2, "b"))).not.toBe(replacesGraph(at(2, "b"), at(2, "a")));
    expect(replacesGraph(at(2, "a"), at(2, "a"))).toBe(false);
  });
});
