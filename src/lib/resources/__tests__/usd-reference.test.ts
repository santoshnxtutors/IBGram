import { describe, expect, it, vi } from "vitest";

/**
 * The dollar price beside a local one (owner, 25 Dec 2026): "₹11,000 ·
 * US$119", "International price US$119 · same price worldwide". The dollars
 * shown are the ones the server prices from: the launch price while it runs
 * (the full price struck through beside it), what is left after credits on an
 * upgrade. Never worked back from the converted figure.
 */

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/booking/currency-rates", () => ({ ratedCurrencies: async () => ["INR", "AED"] }));
// 1 USD = 92.5 INR: units per dollar, the way the fx table stores them against USD.
vi.mock("@/lib/money/fx", () => ({
  rateFor: async (code: string) => ({ USD: { rate: "1" }, INR: { rate: String(1 / 92.5) }, AED: { rate: String(1 / 3.6725) } })[code] ?? null,
}));

const { usdLabel, usdReference } = await import("../money");
const { priceFor, todaysPriceFor } = await import("../pricing");

const NOW = new Date("2026-12-25T06:00:00Z");
const launched = { priceUsd: 139, details: { launch: { priceUsd: 119, until: "2027-01-31", label: "Launch price until 31 Jan 2027" } } };

describe("usdLabel", () => {
  it.each([
    [119, "US$119"],
    [119.5, "US$119.50"],
    [35.99, "US$35.99"],
    [1299, "US$1,299"],
    [12.345, "US$12.35"],
  ])("usdLabel(%s) = %s", (amount, label) => {
    expect(usdLabel(amount)).toBe(label);
  });
});

describe("usdReference", () => {
  const inr = { currency: "INR", amount: 11000, minor: 1100000, label: "₹11,000", converted: true, rateText: "1 USD = 92.5000 INR" };

  it("is nothing when the price is in dollars or carries no dollar figure", () => {
    expect(usdReference({ ...inr, currency: "USD", amount: 119, label: "$119", usd: 119 })).toBeNull();
    expect(usdReference(inr)).toBeNull();
    expect(usdReference(null)).toBeNull();
    expect(usdReference({ ...inr, usd: 0 })).toBeNull();
  });

  it("gives the dollars the local price was made from", () => {
    expect(usdReference({ ...inr, usd: 119 })).toEqual({ label: "US$119", was: null });
  });

  it("strikes the full dollar price only while the local one is struck too", () => {
    expect(usdReference({ ...inr, usd: 119, was: { amount: 13000, label: "₹13,000", usd: 139 } })).toEqual({ label: "US$119", was: "US$139" });
    expect(usdReference({ ...inr, usd: 119, was: { amount: 13000, label: "₹13,000" } })).toEqual({ label: "US$119", was: null });
  });
});

describe("the dollars carried by server prices", () => {
  it("a launch price carries the launch dollars, its struck price the full dollars", async () => {
    const view = await todaysPriceFor(launched, "INR", { now: NOW });
    expect(view).toMatchObject({ currency: "INR", amount: 12000, usd: 119, was: { amount: 13000, usd: 139 } });
    expect(usdReference(view)).toEqual({ label: "US$119", was: "US$139" });
  });

  it("after the launch ends, the full price and nothing struck", async () => {
    const view = await todaysPriceFor(launched, "INR", { now: new Date("2027-02-02T00:00:00Z") });
    expect(view).toMatchObject({ amount: 13000, usd: 139 });
    expect(view?.was).toBeUndefined();
    expect(usdReference(view)).toEqual({ label: "US$139", was: null });
  });

  it("an upgrade shows the dollar difference, not the converted figure worked back", async () => {
    // HL $179 less an SL credit of $139: $40 to pay. AED 146.90 rounds up to AED 150; worked back that would be US$40.84.
    const view = await priceFor({ priceUsd: 40 }, "AED", NOW);
    expect(view).toMatchObject({ currency: "AED", amount: 150, usd: 40 });
    expect(usdReference(view)).toEqual({ label: "US$40", was: null });
  });

  it("in dollars the figure is the dollar price itself and nothing extra is shown", async () => {
    const view = await todaysPriceFor(launched, "USD", { now: NOW });
    expect(view).toMatchObject({ currency: "USD", amount: 119, label: "$119", usd: 119 });
    expect(usdReference(view)).toBeNull();
  });
});
