import { describe, expect, it } from "vitest";

import { markNum } from "../marking";
import type { Part } from "../types";

const part = (answer: number[], text = "Find the probability.", over: Partial<Part> = {}) =>
  ({ label: "a", text, marks: answer.length, kind: "num", answer, solution: "", scheme: [], ...over }) as unknown as Part;

describe("a probability typed as a percentage", () => {
  it("is the same number", () => {
    for (const typed of ["74.5%", "74.5 %", "0.745", "P = 74.5%"]) expect(markNum(part([0.745]), typed).correct, typed).toBe(true);
    expect(markNum(part([0.2, 0.05], undefined, { ordered: true }), "20%, 5%").correct).toBe(true);
    expect(markNum(part([0.2, 0.05], undefined, { ordered: true }), "?, 5%").got).toBe(1);
  });

  it("does not turn a wrong answer into a right one", () => {
    for (const typed of ["74.5", "0.745%", "7.45%", "25.5%"]) expect(markNum(part([0.745]), typed).correct, typed).toBe(false);
  });

  it("leaves percentages that are asked for alone", () => {
    expect(markNum(part([0.5], "Find the percentage error."), "0.5%").correct).toBe(true);
    expect(markNum(part([5], "Find the interest rate."), "5%").correct).toBe(true);
    expect(markNum(part([76], "Find it.", { unit: "%" }), "76%").correct).toBe(true);
    expect(markNum(part([1], "Find the rate."), "1%").correct).toBe(true);
  });
});
