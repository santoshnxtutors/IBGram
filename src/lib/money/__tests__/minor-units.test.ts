// @vitest-environment node
import { describe, expect, it } from "vitest";

import { MoneyError, toMinorUnits, toMoney } from "../decimal";

describe("toMinorUnits", () => {
  it("converts exactly where float arithmetic drifts, at each currency's own scale", () => {
    // Math.round(1.005 * 100) is 100; Math.round(4500.1 * 100) happens to land,
    // but 4500.1 * 100 is 450009.99999999994 on the way.
    expect(toMinorUnits(toMoney("1.005"), 100)).toBe(101);
    expect(toMinorUnits(toMoney(4500.1), 100)).toBe(450010);
    expect(toMinorUnits(toMoney("10.1255"), 1000)).toBe(10126);
    expect(toMinorUnits(toMoney("1500.4"), 1)).toBe(1500);
  });

  it("refuses zero, a negative and anything past a safe integer", () => {
    for (const amount of ["0", "0.004", "-5", "1e20"]) {
      expect(() => toMinorUnits(toMoney(amount), 100)).toThrow(MoneyError);
    }
  });
});
