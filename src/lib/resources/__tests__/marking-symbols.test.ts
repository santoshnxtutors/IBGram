import { describe, expect, it } from "vitest";
import { markExpr, markNum } from "../marking";
import type { Part } from "../types";

const expr = (e: string): Part => ({ label: "a", text: "t", marks: 1, kind: "expr", expr: e, solution: "s" });
const num = (answer: number[]): Part => ({ label: "a", text: "t", marks: 1, kind: "num", answer, solution: "s" });

describe("marker reads π and √ next to letters", () => {
  it.each([
    ["pi*x^2", "πr²"],
    ["pi*x^2", "π r^2"],
    ["330/(pi*x^2)", "330/(πr²)"],
    ["x*sqrt(13)", "n√13"],
    ["x*sqrt(13)", "nsqrt(13)"],
    ["sqrt(x)", "√k"],
    ["2*sqrt(x)", "2√x"],
    ["sqrt(x+1)", "√(x+1)"],
  ])("%s accepts %s", (want, typed) => {
    expect(markExpr(expr(want), typed).correct).toBe(true);
  });

  it("still reads numbers with π and √", () => {
    expect(markNum(num([18 * Math.PI]), "18π").correct).toBe(true);
    expect(markNum(num([Math.sqrt(34)]), "√34").correct).toBe(true);
    expect(markNum(num([2 * Math.sqrt(3)]), "2√3").correct).toBe(true);
    expect(markNum(num([240 + 36 * Math.PI]), "240 + 36π").correct).toBe(true);
  });

  it("accepts 3 s.f. answers on the rounding line", () => {
    expect(markNum(num([17.25]), "17.3").correct).toBe(true);
    expect(markNum(num([0.2375]), "0.238").correct).toBe(true);
    expect(markNum(num([43.25]), "43.3").correct).toBe(true);
    expect(markNum(num([17.25]), "17.4").correct).toBe(false);
  });
});
