import { describe, expect, it } from "vitest";
import { markExpr } from "../marking";
import type { Part } from "../types";

const part = (expr: string, extra: Partial<Part> = {}) =>
  ({ label: "a", text: "", marks: 2, kind: "expr", expr, solution: "", scheme: [], ...extra }) as Part;
const right = (expr: string, given: string, extra: Partial<Part> = {}) => markExpr(part(expr, extra), given).correct;

describe("answers in two or more letters", () => {
  it.each([
    ["2*x - k/x^2", "2x - k/x^2"],
    ["2*x - k/x^2", "2x - k x^-2"],
    ["2*x - k/x^2", "f'(x) = (2x^3 - k)/x^2"],
    ["3*y^5/x^2", "3x^(-2)y^5"],
    ["2k cos(2t)", "2kcos(2t)"],
    ["2k cos(2t)", "2k(1 - 2sin(t)^2)"],
    ["40(ln(T))^(n+1)/(n+1)", "40/(n+1) (ln T)^(n+1)"],
  ])("%s accepts %s", (key, given) => expect(right(key, given)).toBe(true));

  it.each([
    ["2*x - k/x^2", "2k - x/k^2"],
    ["2*x - k/x^2", "2x - x/x^2"],
    ["3*y^5/x^2", "3x^5/y^2"],
    ["2k cos(2t)", "2t cos(2k)"],
    ["40(ln(T))^(n+1)/(n+1)", "40(ln(n))^(T+1)/(T+1)"],
  ])("%s rejects %s", (key, given) => expect(right(key, given)).toBe(false));

  it("keeps + C working with a second letter", () => {
    expect(right("k*x^2/2", "k x^2/2 + C", { constant: true })).toBe(true);
    expect(right("k*x^2/2", "x k^2/2 + C", { constant: true })).toBe(false);
  });

  it("still takes any single letter in a one-letter answer", () => {
    expect(right("(12 - t)/3", "4 - x/3")).toBe(true);
  });
});
