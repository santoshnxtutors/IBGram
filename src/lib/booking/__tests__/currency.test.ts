import { describe, expect, it } from "vitest";

import { toMoney } from "@/lib/money/decimal";

import { convertWithRates } from "../currency";

describe("convertWithRates", () => {
  // The live case: Anchal's 12 lessons at USD 180, paid in rupees.
  const usd = { rate: toMoney("93.85265134"), asOf: new Date("2026-12-10T00:00:00.000Z") };

  it("converts a USD price into rupees and states the rate the way a bank does, either way round", () => {
    expect(convertWithRates({ amount: "180.00", from: "USD", to: "INR", fromRate: usd, toRate: null })).toMatchObject({
      amount: "16893.48",
      currency: "INR",
      amountMinor: 1689348,
      rateText: "1 USD = 93.8527 INR",
    });
    expect(convertWithRates({ amount: "16893.48", from: "INR", to: "USD", fromRate: null, toRate: usd })).toMatchObject({
      amount: "180.00",
      rateText: "1 USD = 93.8527 INR",
    });
  });
});
