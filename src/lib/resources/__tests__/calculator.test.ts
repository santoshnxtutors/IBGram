import { describe, expect, it } from "vitest";
import { asFraction, CalcError, evaluate, formatResult } from "../calculator";

const ev = (s: string, angle: "deg" | "rad" = "deg", ans = 0) => evaluate(s, { angle, ans });

describe("calculator", () => {
  it.each([
    ["sin(30)", 0.5],
    ["cos(60)", 0.5],
    ["tan(45)", 1],
    ["2^-1", 0.5],
    ["−2^2", -4],
    ["(−2)^2", 4],
    ["2^3^2", 512],
    ["5!", 120],
    ["3!+1", 7],
    ["2π", 2 * Math.PI],
    ["√(16)+3", 7],
    ["∛(27)", 3],
    ["cos⁻¹(0.5)", 60],
    ["log(1000)", 3],
    ["ln(e)", 1],
    ["3×10^(4)", 30000],
    ["(1+2)(3+4)", 21],
    ["5C2", 10],
    ["5P2", 20],
    ["6÷3×2", 4],
    ["7−−2", 9],
    ["4²", 16],
    ["  ", 0],
  ])("%s = %s", (input, want) => {
    expect(ev(input)).toBeCloseTo(want, 10);
  });

  it("uses Ans and radians", () => {
    expect(ev("Ans×2", "deg", 7)).toBe(14);
    expect(ev("sin(π÷2)", "rad")).toBeCloseTo(1, 12);
    expect(ev("sin(180)")).toBe(0);
    expect(ev("AnsC2", "deg", 5)).toBe(10);
    expect(ev("AnsP2×2", "deg", 5)).toBe(40);
  });

  it.each(["1÷0", "√(−4)", "log(0)", "sin⁻¹(2)", "(1+2", "1+2)", "3+", "foo(2)", "1.2.3", "(−3)!", "tan(90)"])(
    "refuses %s with a readable message",
    (input) => {
      expect(() => ev(input)).toThrow(CalcError);
    },
  );

  it("formats like a school calculator", () => {
    expect(formatResult(1 / 3)).toBe("0.3333333333");
    expect(formatResult(0.1 + 0.2)).toBe("0.3");
    expect(formatResult(12345678901)).toBe("1.23456789×10^10");
    expect(formatResult(0.0000001234)).toBe("1.234×10^-7");
    expect(formatResult(0)).toBe("0");
  });

  it("turns decimals back into fractions", () => {
    expect(asFraction(0.75)).toBe("3/4");
    expect(asFraction(-1 / 3)).toBe("−1/3");
    expect(asFraction(2)).toBeNull();
    expect(asFraction(Math.PI)).toBeNull();
  });
});
