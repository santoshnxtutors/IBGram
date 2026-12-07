import { describe, expect, it, vi } from "vitest";

// The service module imports the database client; these tests exercise only
// the two pure rules, so nothing here may touch it.
vi.mock("../../../lib/prisma", () => ({ prisma: {} }));

const { parseCurrency, parseRate } = await import("../tutor-profile.service");

/**
 * The backend twin of src/lib/money/rate.ts, pinned by the SAME cases. The two
 * cannot share a module (the shared package is backend-only), so this file is
 * what stops them drifting: change one rule and the other's test still holds
 * the old line.
 *
 * Each case is a way the rate or currency was being written wrongly here:
 * a float for money, and every currency but USD read back as INR — which meant
 * a tutor's own save overwrote the currency an operator had set.
 */

describe("parseRate", () => {
  it("keeps the exact decimal string", () => {
    expect(parseRate("2500")).toEqual({ ok: true, value: "2500" });
    expect(parseRate("1333.33")).toEqual({ ok: true, value: "1333.33" });
  });

  it("turns an older client's number into the string it should have been", () => {
    expect(parseRate(2500)).toEqual({ ok: true, value: "2500.00" });
  });

  it("treats blank as no rate", () => {
    for (const blank of ["", "  ", null, undefined]) expect(parseRate(blank)).toEqual({ ok: true, value: null });
  });

  it("refuses what is not a plain non-negative number with at most two decimals", () => {
    for (const bad of ["-5", "2,500", "₹2500", "abc", "2500.555", "1e5", Number.NaN, -1, {}]) {
      expect(parseRate(bad).ok, `${String(bad)} was accepted`).toBe(false);
    }
  });

  // The same cases as src/lib/money/__tests__/rate-positive.test.ts.
  it("refuses a zero rate, typed or sent as a number: blank is how 'no rate' is said", () => {
    for (const zero of ["0", "0.00", "000", 0, 0.001]) {
      const result = parseRate(zero);
      expect(result.ok, `${String(zero)} was accepted`).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/more than zero/);
    }
    expect(parseRate("0.01")).toEqual({ ok: true, value: "0.01" });
  });

  it("holds the 100,000 ceiling", () => {
    expect(parseRate("100000").ok).toBe(true);
    expect(parseRate("100001").ok).toBe(false);
  });
});

describe("parseCurrency", () => {
  it("accepts any ISO code, not only INR and USD", () => {
    for (const code of ["INR", "USD", "AED", "GBP", "JPY"]) expect(parseCurrency(code)).toEqual({ ok: true, value: code });
  });

  it("upper-cases and trims", () => {
    expect(parseCurrency(" aed ")).toEqual({ ok: true, value: "AED" });
  });

  it("refuses what is not a currency code", () => {
    for (const bad of ["", "RUPEES", "US", null, 42]) expect(parseCurrency(bad).ok).toBe(false);
  });
});
