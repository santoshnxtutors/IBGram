// @vitest-environment node
import { describe, expect, it } from "vitest";

import { parseRate } from "../rate";

describe("parseRate", () => {
  it("refuses a zero rate, typed or sent as a number: blank is how 'no rate' is said", () => {
    for (const zero of ["0", "0.00", "000", 0, 0.001]) {
      const result = parseRate(zero);
      expect(result.ok, `${String(zero)} was accepted`).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/more than zero/);
    }
    expect(parseRate("0.01")).toEqual({ ok: true, value: "0.01" });
  });
});
