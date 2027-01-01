import katex from "katex";
import { describe, expect, it } from "vitest";

import { keyLatex, previewAnswer } from "../math-preview";

const latex = (s: string) => {
  const p = previewAnswer(s);
  if (!p || !("latex" in p)) throw new Error(`no preview for ${s}: ${JSON.stringify(p)}`);
  // Every preview must be something KaTeX can draw.
  katex.renderToString(p.latex, { throwOnError: true });
  return p.latex.replace(/\s+/g, " ").trim();
};

describe("previewAnswer", () => {
  it("shows how a missing bracket is read", () => {
    expect(latex("x^2-9/x^2+x-6")).toBe("{x}^{2} - \\frac{9}{{x}^{2}} + x - 6");
    expect(latex("(x^2-9)/(x^2+x-6)")).toBe("\\frac{{x}^{2} - 9}{{x}^{2} + x - 6}");
  });

  it("reads roots, π, powers typed as superscripts, and implicit products", () => {
    expect(latex("2√3")).toBe("2 \\sqrt{3}");
    expect(latex("sqrt(x+1)")).toBe("\\sqrt{x + 1}");
    expect(latex("πr²")).toBe("\\pi r^{2}".replace("r^{2}", "{r}^{2}"));
    expect(latex("3(x-2)(x+3)")).toBe("3 \\left(x - 2\\right) \\left(x + 3\\right)");
  });

  it("reads relations and lists", () => {
    expect(latex("x = 5 or x = -8")).toBe("x = 5\\ \\text{or}\\ x = -8");
    expect(latex("3, -2")).toBe("3,\\ -2");
    expect(latex("2x+1<=7")).toBe("2 x + 1 \\le 7");
    expect(latex("2 ± √3")).toBe("2 \\pm \\sqrt{3}");
  });

  it("reads functions, |x| and degrees", () => {
    expect(latex("sin(30°)")).toBe("\\sin\\left(30^{\\circ}\\right)");
    expect(latex("|x-3|")).toBe("\\left|x - 3\\right|");
    expect(latex("log(100)")).toBe("\\log\\left(100\\right)");
  });

  it("says what is wrong instead of guessing", () => {
    expect(previewAnswer("(x+1")).toEqual({ error: "A bracket is not closed." });
    expect(previewAnswer("x+1)")).toMatchObject({ error: expect.stringContaining(")") });
    expect(previewAnswer("sqrt 4")).toMatchObject({ error: expect.stringContaining("brackets") });
  });

  it("stays quiet for empty answers and plain numbers", () => {
    expect(previewAnswer("")).toBeNull();
    expect(previewAnswer("  42 ")).toBeNull();
    expect(previewAnswer("-3.5")).toBeNull();
  });

  it("shows an answer the way the marker reads it: a letter before a bracket is a product", () => {
    expect(previewAnswer("1/h(x+1)")).toEqual({ latex: "\\frac{1}{h}\\mathopen{} \\left(x + 1\\right)" });
  });

  it("keeps the brackets of a power under a fraction bar, and in an exponent", () => {
    expect(previewAnswer("1/(x+1)^2")).toEqual({ latex: "\\frac{1}{{\\left(x + 1\\right)}^{2}}" });
    expect(previewAnswer("2^(x+1)")).toEqual({ latex: "{2}^{x + 1}" });
    expect(previewAnswer("e^((x+1)^2)")).toEqual({ latex: "{e}^{{\\left(x + 1\\right)}^{2}}" });
  });

  it("writes our own answer as a book does", () => {
    expect(keyLatex("(2*x-5)*(3*x+4)")).toBe("\\left(2 x - 5\\right) \\left(3 x + 4\\right)");
    expect(keyLatex("100*0.5^(t/8)")).toBe("100 \\times {0.5}^{\\frac{t}{8}}");
    expect(keyLatex("-2e^{-x^2} + C")).toBe("-2 {e}^{-{x}^{2}} + C");
    expect(keyLatex("2*(x")).toBeNull();
  });
});
