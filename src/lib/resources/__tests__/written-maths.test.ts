import katex from "katex";
import { describe, expect, it } from "vitest";

import { previewAnswer } from "../math-preview";
import { readAnswer, readWritten } from "../written-maths";

/** Words as they are, maths between ‹ and ›. */
const shown = (text: string) =>
  readWritten(text)
    .map((line) => line.map((p) => ("text" in p ? p.text : (katex.renderToString(p.latex, { throwOnError: true }), `‹${p.latex.replace(/\s+/g, " ").trim()}›`))).join(""))
    .join("\n");

describe("words and maths in one line", () => {
  it("draws the maths and leaves the words", () => {
    expect(shown("Same base: add, so x^2 × x^3 = x^5.")).toBe("Same base: add, so ‹{x}^{2} \\times {x}^{3} = {x}^{5}›.");
    expect(shown("The gradient is 1/2 and y = mx + c")).toBe("The gradient is ‹\\frac{1}{2}› and ‹y = m x + c›");
    expect(shown("Use sin(x)/cos(x) = tan(x)")).toBe("Use ‹\\frac{\\sin\\left(x\\right)}{\\cos\\left(x\\right)} = \\tan\\left(x\\right)›");
  });

  it("keeps the two products of vectors apart, and reads points", () => {
    expect(shown("n = a × b, and r · n = 6")).toBe("‹n = a \\times b›, and ‹r \\cdot n = 6›");
    expect(shown("r . n = a . n")).toBe("‹r \\cdot n = a \\cdot n›");
    expect(shown("Put in A(2, 1, 1): 2 + 2 + 2 = 6")).toBe("Put in ‹A\\mathopen{} \\left(2,\\ 1,\\ 1\\right)›: ‹2 + 2 + 2 = 6›");
    expect(shown("the vector (1, -2, 2) is normal")).toBe("the vector ‹\\left(1,\\ -2,\\ 2\\right)› is normal");
    expect(shown("AB ⊥ n")).toBe("‹A B \\perp n›");
  });

  it("knows roots and Greek letters by name", () => {
    expect(shown("lambda = sqrt(2) and theta <= pi/2")).toBe("‹\\lambda = \\sqrt{2}› and ‹\\theta \\le \\frac{\\pi}{2}›");
    expect(shown("sqrt 5 => f'(x) = 2x")).toBe("‹\\sqrt{5}› ‹\\Rightarrow› ‹f'\\mathopen{}\\left(x\\right) = 2 x›");
  });

  it("does not take words for maths", () => {
    for (const words of ["I think a plane is flat.", "Why? Try it by hand - it's a good idea.", "I had 3 of 5 right (not 4).", "Use log rules, and/or a table.", "On 12/05/2026 I did Papers 1, 2 and 3.", "1) Read it", "- add the powers", "HL or SL? 50% done!", "don't, can't, we'll", ""]) expect(shown(words)).toBe(words);
  });

  it("draws one letter in a sentence, but not the words a and I", () => {
    expect(shown("where x is a number")).toBe("where ‹x› is a number");
    expect(shown("I call x a variable")).toBe("I call ‹x› a variable");
    expect(shown("a = 3")).toBe("‹a = 3›");
    expect(shown("the x-axis")).toBe("the ‹x›-axis");
  });

  it("stays calm while a line is half typed", () => {
    expect(shown("x^")).toBe("‹x›^");
    expect(shown("x^2 + ")).toBe("‹{x}^{2}› + ");
    expect(shown("so (x+1")).toBe("so ‹\\left(x + 1\\right)›");
    expect(shown("y = ")).toBe("‹y› = ");
    expect(shown("sqrt(")).toBe("sqrt(".replace("sqrt", "√"));
    expect(shown("(see x = 2) now")).toBe("(see ‹x = 2›) now");
  });

  it("reads every line for itself", () => {
    expect(shown("x = 2\n\nDone")).toBe("‹x = 2›\n\nDone");
  });
});

describe("the preview under an answer", () => {
  it("reads a point as one value, and a list of points as a list", () => {
    expect(previewAnswer("(2, 3)")).toEqual({ latex: "\\left(2,\\ 3\\right)" });
    expect(previewAnswer("(2, 3) or (1, 0)")).toEqual({ latex: "\\left(2,\\ 3\\right)\\ \\text{or}\\ \\left(1,\\ 0\\right)" });
  });

  it("reads a power on a function, a base, and a small number below the line", () => {
    const tex = (line: string) => readWritten(line).flat().map((p) => ("latex" in p ? p.latex : `[${p.text}]`)).join("");
    expect(tex("sin^2 x + cos^2 x = 1")).toBe("\\sin^{2} x + \\cos^{2} x = 1");
    expect(tex("log_2 8 = 3")).toBe("\\log_{2} 8 = 3");
    expect(tex("log_2(x+1)")).toBe("\\log_{2}\\left(x + 1\\right)");
    expect(tex("u_n = u_1 + (n - 1)d")).toBe("u_{n} = u_{1} + \\left(n - 1\\right) d");
    expect(tex("x₁² = 4")).toBe("{x_{1}}^{2} = 4");
    expect(tex("It takes 10 sec")).toBe("[It takes 10 sec]");
    expect(tex("P(A|B) = P(A ∩ B)/P(B)")).toBe("P\\mathopen{}\\left(A \\mid B\\right) = \\frac{P\\mathopen{}\\left(A \\cap B\\right)}{P\\mathopen{}\\left(B\\right)}");
    expect(tex("y = 1/f'(x)")).toBe("y = \\frac{1}{f'\\mathopen{}\\left(x\\right)}");
    // A blank to fill in is not maths.
    expect(tex("The answer is ____")).toBe("[The answer is ____]");
  });
});

describe("what a student writes every day", () => {
  const tex = (line: string) => readWritten(line).flat().map((p) => ("latex" in p ? `‹${p.latex}›` : p.text)).join("");
  it("keeps short products whole", () => {
    expect(tex("b^2 - 4ac = 0")).toBe("‹{b}^{2} - 4 a c = 0›");
    expect(tex("ax^2 + bx + c = 0")).toBe("‹{a x}^{2} + b x + c = 0›");
    expect(tex("v = u + at")).toBe("‹v = u + a t›");
    expect(tex("x = (-b ± √(b^2 - 4ac))/(2a)")).toBe("‹x = \\frac{-b \\pm \\sqrt{{b}^{2} - 4 a c}}{2 a}›");
    expect(tex("so x = 4 as it is, at 10am")).toBe("so ‹x = 4› as it is, at 10am");
  });
  it("writes a speed as a unit, and leaves formulas, addresses and part names", () => {
    expect(tex("v = 12 m/s")).toBe("‹v = 12 \\,\\text{m/s}›");
    expect(tex("CO2 and 2H2O, see https://a.b/c")).toBe("CO2 and 2H2O, see https://a.b/c");
    expect(tex("(a) x = 5")).toBe("(a) ‹x = 5›");
    expect(tex("the nth term")).toBe("the nth term");
  });
});

describe("a typed answer", () => {
  const tex = (value: string, kind: "num" | "expr" | "chem" | "self") => readAnswer(value, kind).map((l) => l.map((p) => ("latex" in p ? `‹${p.latex}›` : p.text)).join(""));
  it("is drawn the way the marker reads it", () => {
    expect(tex("(x+1)/(x-2)", "expr")).toEqual(["‹\\frac{x + 1}{x - 2}›"]);
    expect(tex("1/f(x)", "expr")).toEqual(["‹\\frac{1}{f}\\mathopen{} \\left(x\\right)›"]);
    expect(tex("x = 5 or x = -8", "num")).toEqual(["‹x = 5\\ \\text{or}\\ x = -8›"]);
  });
  it("stays as typed when it is a plain number, words, chemistry or not finished", () => {
    for (const [value, kind] of [["7", "num"], ["5 cm", "num"], ["yes", "num"], ["no solution", "expr"], ["(x+1", "expr"], ["2H2O", "chem"], ["", "expr"]] as const) expect(tex(value, kind)).toEqual([]);
  });
});
