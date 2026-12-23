import { describe, expect, it } from "vitest";

import { markExpr, markNum, markPart, normaliseMaths, withoutConstant } from "../marking";
import type { Part } from "../types";
import { questionErrors, type ImportQuestion } from "../validate";

/** Maths as DP students type it, found converting the integration bank. */

const expr = (key: string, extra: Partial<Part> = {}) =>
  ({ label: "a", text: "", marks: 2, kind: "expr", expr: key, solution: "", scheme: [], ...extra }) as Part;
const num = (answer: number[], extra: Partial<Part> = {}) =>
  ({ label: "a", text: "", marks: 2, kind: "num", answer, solution: "", scheme: [], ...extra }) as Part;
const right = (part: Part, given: string) => markExpr(part, given).correct;

describe("constant of integration (expr with constant: true)", () => {
  const anti = expr("x^3/3 - cos(x)", { constant: true });

  it("accepts + C, + c, + k and any antiderivative of the same function", () => {
    for (const given of ["x^3/3 - cos x + C", "x^3/3 - cosx + c", "x³/3 − cos x + k", "(x^3 - 3cos x)/3 + C", "x^3/3 - cos x + 7 + C"]) {
      expect(markExpr(anti, given), given).toEqual({ got: 2, correct: true, note: null });
    }
    // Two right answers that differ by a constant: sin²x/2 and −cos²x/2.
    expect(right(expr("-cos(x)^2/2", { constant: true }), "sin^2 x/2 + C")).toBe(true);
    expect(right(expr("ln|x|", { constant: true }), "ln|3x| + C")).toBe(true);
  });

  it("takes one mark for a missing + C, or notes it on a 1-mark part", () => {
    expect(markExpr(anti, "x^3/3 - cos x")).toEqual({ got: 1, correct: false, note: "Add the constant of integration: + C." });
    expect(markExpr({ ...anti, marks: 1 }, "x^3/3 - cos x")).toEqual({ got: 1, correct: true, note: "Add the constant of integration: + C." });
    // Through markPart the missing C still cannot reach full marks by ticking method lines.
    const part = { ...anti, marks: 3, scheme: ["M1 integrates x^2", "M1 integrates sin x", "A1 all correct"] };
    expect(markPart(part, "x^3/3 - cos x", [0, 1]).got).toBe(2);
  });

  it("still rejects wrong antiderivatives", () => {
    for (const given of ["x^3 - cos x + C", "x^3/3 + cos x + C", "x^2 + sin x + C", "C", "x^3/3 - cos x + x + C", "2(x^3/3 - cos x) + C"]) {
      expect(markExpr(anti, given).got, given).toBe(0);
    }
    // ln x is not ln|x|: the modulus is part of the answer.
    const log = markExpr(expr("ln|x|", { constant: true }), "ln x + C");
    expect(log.got).toBe(0);
    expect(log.note).toContain("modulus");
  });

  it("shows the key with + C", () => {
    expect(markPart(anti, "").expected).toBe("x^3/3 - cos(x) + C");
    expect(markPart(expr("x^2 + C", { constant: true }), "").expected).toBe("x^2 + C");
  });

  it("rejects + C where no constant was asked for, and says why", () => {
    const plain = expr("x^3/3 - cos(x)");
    expect(markExpr(plain, "x^3/3 - cos x + C")).toEqual({ got: 0, correct: false, note: "No constant of integration here: this answer has no + C." });
    expect(right(plain, "x^3/3 - cos x")).toBe(true);
    // A key in the variable k is still read as one: "6 + k" is not 6 plus a constant.
    expect(right(expr("6+k"), "6 + k")).toBe(true);
    expect(right(expr("6+k"), "6")).toBe(false);
  });

  it("strips only a trailing constant", () => {
    expect(withoutConstant("x^2 + C")).toEqual({ body: "x^2", constant: true });
    expect(withoutConstant("x^2+c")).toEqual({ body: "x^2", constant: true });
    expect(withoutConstant("C")).toEqual({ body: "C", constant: false });
    expect(withoutConstant("x^2 + 2c")).toEqual({ body: "x^2 + 2c", constant: false });
  });
});

describe("the constant flag in the validator", () => {
  const q = (part: Record<string, unknown>): ImportQuestion =>
    ({
      code: "DP-AI-T-01",
      mode: "bank",
      stem: "Find the integral.",
      parts: [{ label: "a", text: "Find $\\int x^2\\,dx$.", marks: 2, kind: "expr", criterion: "AO1", solution: "$x^3/3 + C$", scheme: ["M1 power rule", "A1 $x^3/3 + C$"], ...part }],
    }) as ImportQuestion;
  const errs = (part: Record<string, unknown>) => questionErrors(q(part), undefined, { programme: "DP" }).errors.join("\n");

  it("accepts a flagged antiderivative, with or without + C in the key", () => {
    expect(errs({ expr: "x^3/3", constant: true })).toBe("");
    expect(errs({ expr: "x^3/3 + C", constant: true })).toBe("");
  });

  it("refuses + C without the flag, a constant key, a non-boolean, and the flag off expr", () => {
    expect(errs({ expr: "x^3/3 + C" })).toContain("set constant: true");
    expect(errs({ expr: "5", constant: true })).toContain("must vary with x");
    expect(errs({ expr: "x^3/3", constant: "yes" })).toContain("constant is true or false");
    const numeric = questionErrors(
      q({ kind: "num", answer: [4], check: { values: ["2+2"] }, constant: true }),
      undefined,
      { programme: "DP" },
    ).errors.join();
    expect(numeric).toContain("constant is for expr parts");
  });
});

describe("function names", () => {
  it("reads arcsin, arccos, arctan and the ^-1 forms as inverse functions", () => {
    expect(right(expr("atan(x)"), "arctan x")).toBe(true);
    expect(right(expr("atan(x)"), "arctan(x)")).toBe(true);
    expect(right(expr("atan(x)"), "tan^-1 x")).toBe(true);
    expect(right(expr("atan(x)"), "tan^(-1)(x)")).toBe(true);
    expect(right(expr("asin(x)"), "sin⁻¹x")).toBe(true);
    expect(right(expr("acos(x)"), "arccos x")).toBe(true);
    expect(right(expr("asin(2x)"), "arcsin(2x)")).toBe(true);
    expect(right(expr("2atan(x/2)"), "2arctan(x/2)")).toBe(true);
  });

  it("does not take sin^-1 for 1/sin, nor arcsin for sin", () => {
    expect(right(expr("1/sin(x)"), "sin^-1 x")).toBe(false);
    expect(right(expr("sin(x)"), "arcsin x")).toBe(false);
    expect(right(expr("atan(x)"), "arccos x")).toBe(false);
  });

  it("reads sec, cosec and cot in expressions", () => {
    expect(right(expr("1/cos(x)^2"), "sec^2 x")).toBe(true);
    expect(right(expr("1/cos(x)^2"), "sec²x")).toBe(true);
    expect(right(expr("-1/sin(x)^2"), "-cosec^2(x)")).toBe(true);
    expect(right(expr("1/tan(2x)"), "cot 2x")).toBe(true);
    expect(right(expr("x/cos(x)"), "xsecx")).toBe(true);
    expect(right(expr("1/cos(x)^2"), "cosec^2 x")).toBe(false);
  });
});

describe("implicit multiplication", () => {
  it("splits a function or e out of a run of letters", () => {
    expect(right(expr("2exp(x)"), "2e^x")).toBe(true);
    expect(right(expr("2x exp(2x)"), "2xe^(2x)")).toBe(true);
    expect(right(expr("x sin(x)"), "xsinx")).toBe(true);
    expect(right(expr("x sin(x)"), "x sin x")).toBe(true);
    expect(right(expr("3x cos(2x)"), "3xcos(2x)")).toBe(true);
    expect(right(expr("x ln(x)"), "xln x")).toBe(true);
    expect(right(expr("x exp(x)"), "x e^x")).toBe(true);
    expect(right(expr("x exp(x)"), "xe^x")).toBe(true);
    expect(right(expr("2 pi x"), "2πr")).toBe(true);
    expect(right(expr("2 pi x"), "2pir")).toBe(true);
    expect(right(expr("sin(x) cos(x)"), "sinxcosx")).toBe(true);
  });

  it("keeps the names that hold other names whole", () => {
    expect(right(expr("exp(2x)"), "exp(2x)")).toBe(true);
    expect(right(expr("sqrt(x)"), "sqrt x")).toBe(true);
    expect(right(expr("sinh(x)"), "sinhx")).toBe(true);
    expect(right(expr("cosh(x)"), "cosh x")).toBe(true);
    expect(right(expr("x^2"), "pi")).toBe(false);
    // log is base 10, as on the IB formula sheet.
    expect(right(expr("ln(x)"), "log x")).toBe(false);
    // "sin x^2" is still sin(x²); "sinx^2" too.
    expect(right(expr("sin(x^2)"), "sinx^2")).toBe(true);
  });

  it("rejects wrong products and leaves words unread", () => {
    expect(right(expr("x exp(2x)"), "2xe^(2x)")).toBe(false);
    expect(right(expr("x sin(x)"), "xcosx")).toBe(false);
    expect(right(expr("x ln(x)"), "ln x")).toBe(false);
    expect(markExpr(expr("x"), "the answer").note).toContain("could not read");
    expect(markExpr(expr("x^2"), "asinh x").got).toBe(0);
  });

  it("leaves units in numeric answers alone", () => {
    expect(normaliseMaths("3 kilograms")).toBe("3 kilograms");
    expect(normaliseMaths("4 metres")).toBe("4 metres");
    expect(markNum(num([5], { unit: "s" }), "5 secs").correct).toBe(true);
  });
});

describe("powers on function names", () => {
  it("reads cos^4 x as (cos x)^4", () => {
    expect(right(expr("cos(x)^4"), "cos^4 x")).toBe(true);
    expect(right(expr("sin(x)^2"), "sin^2(x)")).toBe(true);
    expect(right(expr("cos(x)^2"), "cos²x")).toBe(true);
    expect(right(expr("sin(2x)^3"), "sin^3 2x")).toBe(true);
    expect(right(expr("ln(x)^2"), "ln^2 x")).toBe(true);
    expect(right(expr("2 sin(x) cos(x)^2"), "2sinxcos^2x")).toBe(true);
    expect(normaliseMaths("sin^2(x) + cos^2(x)")).toBe("(sin(x))^2 + (cos(x))^2");
  });

  it("does not read cos^4 x as cos(x^4) or 4cos x", () => {
    expect(right(expr("cos(x^4)"), "cos^4 x")).toBe(false);
    expect(right(expr("4cos(x)"), "cos^4 x")).toBe(false);
  });
});

describe("modulus", () => {
  it("reads |…| and abs()", () => {
    expect(right(expr("abs(x)"), "|x|")).toBe(true);
    expect(right(expr("abs(2x-1)"), "|2x-1|")).toBe(true);
    expect(right(expr("ln(abs(x))"), "ln|x|")).toBe(true);
    expect(right(expr("abs(x)"), "abs(x)")).toBe(true);
    expect(right(expr("abs(x) abs(x-1)"), "|x||x-1|")).toBe(true);
    expect(right(expr("abs(abs(x)-1)"), "||x|-1|")).toBe(true);
    expect(right(expr("2abs(x)"), "2|x|")).toBe(true);
  });

  it("rejects an answer that drops or misplaces the modulus", () => {
    expect(right(expr("abs(x)"), "x")).toBe(false);
    expect(right(expr("abs(2x-1)"), "2|x|-1")).toBe(false);
    expect(right(expr("ln(abs(x))"), "ln x")).toBe(false);
    expect(markExpr(expr("x"), "|x").note).toContain("could not read");
  });
});

describe("braces and LaTeX", () => {
  it("reads {} as brackets and \\frac", () => {
    expect(right(expr("exp(2x)"), "e^{2x}")).toBe(true);
    expect(right(expr("x^2/4"), "\\frac{x^2}{4}")).toBe(true);
    expect(right(expr("x^2/4 + 1/x"), "\\frac{1}{4}x^{2} + \\frac{1}{x}")).toBe(true);
    expect(right(expr("sqrt(x+1)"), "\\sqrt{x+1}")).toBe(true);
    expect(right(expr("pi x"), "\\pi x")).toBe(true);
    expect(right(expr("exp(2x)"), "e^{x}")).toBe(false);
    expect(right(expr("x^2/4"), "\\frac{4}{x^2}")).toBe(false);
  });
});

describe("compared only where both are defined", () => {
  it("takes 2 ln x for ln(x^2), and the other way", () => {
    expect(right(expr("ln(x^2)"), "2 ln x")).toBe(true);
    expect(right(expr("2ln(x)"), "ln(x^2)")).toBe(true);
    expect(right(expr("ln(x-1)"), "ln(x-1)")).toBe(true);
    expect(right(expr("ln(x^2)"), "3 ln x")).toBe(false);
    expect(right(expr("ln(x^2)"), "2 ln x + 1")).toBe(false);
  });

  it("needs a fair share of the key's domain", () => {
    // Defined at too few sample points to say anything.
    expect(right(expr("x"), "sqrt(x-4)^2 + 4")).toBe(false);
  });
});

describe("π in numeric answers", () => {
  it("reads π with commas, brackets and minus signs", () => {
    expect(markNum(num([Math.PI, -Math.PI]), "π, -π").correct).toBe(true);
    expect(markNum(num([Math.PI, -Math.PI]), "pi, -pi").correct).toBe(true);
    expect(markNum(num([Math.PI, -Math.PI]), "(π, -π)").correct).toBe(true);
    expect(markNum(num([-Math.PI / 6, Math.PI / 6]), "-π/6, π/6").correct).toBe(true);
    expect(markNum(num([Math.PI, 3], { ordered: true }), "(π, 3)").correct).toBe(true);
    expect(markNum(num([Math.PI, -Math.PI]), "π, π").correct).toBe(false);
    expect(markNum(num([-Math.PI / 6, Math.PI / 6]), "-π/3, π/6").correct).toBe(false);
  });

  it("reads a unit after π", () => {
    const m = (answer: number[]) => num(answer, { unit: "m" });
    expect(markNum(m([4 * Math.PI]), "4π m").correct).toBe(true);
    expect(markNum(m([4 * Math.PI]), "4pi m").correct).toBe(true);
    expect(markNum(m([4 * Math.PI]), "4 pi m").correct).toBe(true);
    expect(markNum(m([Math.PI]), "π m").correct).toBe(true);
    expect(markNum(m([25.3, 4 * Math.PI]), "25.3 m, 4π m").correct).toBe(true);
    expect(markNum(m([25.3, 4 * Math.PI]), "25.3 m, 4pi m").correct).toBe(true);
    expect(markNum(m([4 * Math.PI]), "4pi cm").correct).toBe(false);
    expect(markNum(m([4 * Math.PI]), "2pi m").correct).toBe(false);
  });

  it("reads LaTeX answers", () => {
    expect(markNum(num([Math.PI / 6, (5 * Math.PI) / 6]), "\\frac{\\pi}{6}, \\frac{5\\pi}{6}").correct).toBe(true);
    expect(markNum(num([5550, 22200]), "5550, 22\\,200").correct).toBe(true);
  });
});

describe("a sequence name before the answer", () => {
  it("reads u_n =, S_n = and u_{n} = as the left-hand side, not the answer", () => {
    for (const given of ["u_n = 11 - 3n", "u_{n} = 11 - 3n", "U_n=11-3n", "11 - 3n"]) {
      expect(right(expr("11 - 3n"), given), given).toBe(true);
    }
    expect(right(expr("n(n+3)"), "S_n = n^2 + 3n")).toBe(true);
    expect(right(expr("11 - 3n"), "u_n = 11 + 3n")).toBe(false);
  });
});

describe("an inverse function name before the answer", () => {
  it("reads f^-1(x) =, f⁻¹(x) = and the other ways students type it as the left-hand side", () => {
    for (const given of ["f^-1(x) = 2x+3", "f^(-1)(x) = 2x+3", "f^{-1}(x) = 2x+3", "f⁻¹(x) = 2x+3", "H^-1(x) = 2x+3", "f^−1(x) = 2x+3", "f^-1 (x) = 2x+3", "f^-1 = 2x+3", "f-1(x) = 2x+3", "f inverse(x) = 2x+3"]) {
      expect(right(expr("2x+3"), given), given).toBe(true);
    }
    expect(right(expr("2x+3"), "f^-1(x) = 2x-3")).toBe(false);
    expect(right(expr("asin(x)"), "sin^-1(x)")).toBe(true);
  });
});

describe("very large and very small numbers", () => {
  it("marks a whole number past 10^10 to 3 s.f., and smaller whole numbers exactly", () => {
    expect(markNum(num([7943282347242815]), "7.94 × 10^15").correct).toBe(true);
    expect(markNum(num([7943282347242815]), "7.95 × 10^15").correct).toBe(false);
    expect(markNum(num([41924]), "41900").correct).toBe(false);
    expect(markNum(num([41924]), "41924").correct).toBe(true);
  });

  const q = (part: Record<string, unknown>): ImportQuestion =>
    ({
      code: "DP-AI-T-02",
      mode: "bank",
      stem: "Find the mass.",
      parts: [{ label: "a", text: "Find the mass in kg.", marks: 2, kind: "num", criterion: "AO1", solution: "$1.67\\times10^{-27}$", scheme: ["M1 method", "A1 answer"], ...part }],
    }) as ImportQuestion;
  const errs = (part: Record<string, unknown>) => questionErrors(q(part), undefined, { programme: "DP" }).errors.join("\n");

  it("the validator catches a tiny answer stored as 0 or with the wrong power", () => {
    expect(errs({ answer: [1.67e-27], check: { values: ["1.67*10^(-27)"] } })).toBe("");
    expect(errs({ answer: [0], check: { values: ["1.67*10^(-27)"] } })).toContain("check.values");
    expect(errs({ answer: [1.67e-26], check: { values: ["1.67*10^(-27)"] } })).toContain("check.values");
    expect(errs({ answer: [0], check: { values: ["2-2"] } })).toBe("");
  });
});

describe("the answer's own variable on the left", () => {
  it("refuses x = -2y + 12 for y = -2x + 12, and still accepts y = and f(x) =", () => {
    expect(right(expr("-2x + 12"), "x = -2y + 12")).toBe(false);
    expect(right(expr("-2x + 12"), "y = -2x + 12")).toBe(true);
    expect(right(expr("-2x + 12"), "f(x) = -2x + 12")).toBe(true);
    expect(right(expr("11 - 3n"), "n = 11 - 3u")).toBe(false);
    expect(right(expr("11 - 3n"), "u_n = 11 - 3n")).toBe(true);
    expect(right(expr("3h + 2"), "t = 3h + 2")).toBe(true);
  });
});

describe("several values, each with a compound unit", () => {
  const part = (unit: string, answer: number[]) => ({ label: "a", text: "", marks: 2, kind: "num", answer, unit }) as unknown as Part;

  it("reads a unit typed after every value", () => {
    expect(markNum(part("kg m/s", [3.2, 4.1]), "3.2 kg m/s, 4.1 kg m/s").correct).toBe(true);
    expect(markNum(part("N s", [12, 18]), "12 N s and 18 N s").correct).toBe(true);
    expect(markNum(part("kPa cm3", [1500, 3000]), "1500 kPa cm3; 3000 kPa cm3").correct).toBe(true);
  });

  it("still reads the plain forms", () => {
    expect(markNum(part("kg m/s", [3.2, 4.1]), "3.2, 4.1").correct).toBe(true);
    expect(markNum(part("kg m/s", [3.2, 4.1]), "3.2, 4.1 kg m/s").correct).toBe(true);
  });

  it("does not accept a wrong unit on one of the values", () => {
    expect(markNum(part("kg m/s", [3.2, 4.1]), "3.2 kg m/s, 4.1 N").correct).toBe(false);
  });
});
