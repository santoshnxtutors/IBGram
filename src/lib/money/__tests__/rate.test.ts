import { describe, expect, it } from "vitest";

import { RATE_MAX, parseCurrency, parseRate } from "../rate";

/**
 * The hourly rate is what every checkout price is multiplied from, so the
 * string that reaches the database is the string a family is charged against.
 *
 * Each case below is a way it was being written wrongly. The backend twin of
 * this rule (backend/src/modules/tutor-profile) is pinned by the same cases.
 */

describe("parseRate", () => {
  it("keeps the rate as the exact decimal string, never a float", () => {
    expect(parseRate("2500")).toEqual({ ok: true, value: "2500" });
    expect(parseRate("1333.33")).toEqual({ ok: true, value: "1333.33" });
    expect(parseRate("  999.5 ")).toEqual({ ok: true, value: "999.5" });
  });

  it("accepts the string the admin rate panel sends — which used to be rejected outright", () => {
    // The admin API validated z.number(); the panel sent "2500"; no rate
    // could be saved from it at all.
    expect(parseRate("2500").ok).toBe(true);
  });

  it("converts an older client's number into the string it should have been", () => {
    expect(parseRate(2500)).toEqual({ ok: true, value: "2500.00" });
    expect(parseRate(1333.33)).toEqual({ ok: true, value: "1333.33" });
  });

  it("treats empty, null and undefined as 'no rate', which is a real answer", () => {
    for (const blank of ["", "   ", null, undefined]) expect(parseRate(blank)).toEqual({ ok: true, value: null });
  });

  it("refuses more than two decimals rather than rounding them away", () => {
    // Rounding 2500.555 silently would change the price the tutor typed.
    expect(parseRate("2500.555").ok).toBe(false);
  });

  it("refuses anything that is not a plain non-negative number", () => {
    for (const bad of ["-5", "2,500", "₹2500", "abc", "1e5", "0x10", "2500.", ".5", Number.NaN, Infinity, -1, {}, []]) {
      expect(parseRate(bad).ok, `${String(bad)} was accepted`).toBe(false);
    }
  });

  it("holds the ceiling", () => {
    expect(parseRate(String(RATE_MAX)).ok).toBe(true);
    expect(parseRate(String(RATE_MAX + 1)).ok).toBe(false);
  });

  it("explains what it wants, rather than zod's bare 'Invalid input'", () => {
    const result = parseRate("2,500");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/number/i);
  });
});

describe("parseCurrency", () => {
  it("accepts any ISO code, not just rupees and dollars", () => {
    // The old rule was ["INR","USD"]: a tutor who picked AED could not save,
    // and one priced in AED by an operator was read back as INR.
    for (const code of ["INR", "USD", "AED", "GBP", "SGD", "JPY"]) expect(parseCurrency(code)).toEqual({ ok: true, value: code });
  });

  it("upper-cases and trims", () => {
    expect(parseCurrency(" aed ")).toEqual({ ok: true, value: "AED" });
  });

  it("refuses something that is not a currency code", () => {
    for (const bad of ["", "RUPEES", "US", "U5D", null, undefined, 42]) expect(parseCurrency(bad).ok).toBe(false);
  });
});
