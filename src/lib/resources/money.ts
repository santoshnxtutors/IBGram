/**
 * Prices in the buyer's own currency: the pure half, safe in the browser.
 *
 * Buyers pay the dollar price, or the dollar price converted at the stored
 * daily rate and rounded UP to a figure a person would write on a price tag. The rounded figure is
 * the charge, never an estimate (`src/lib/booking/currency.ts` explains why).
 */

export type PriceView = {
  currency: string;
  amount: number;
  /** What Razorpay is asked for: paise, cents, fils. */
  minor: number;
  label: string;
  /** True when the figure came from a conversion of the dollar price. */
  converted: boolean;
  /** "1 USD = 3.6725 AED", for the line under a converted price. */
  rateText: string | null;
  /** While a launch price runs: the set price, struck through beside it, in the same currency; `usd` is its dollar price. */
  was?: { amount: number; label: string; usd?: number };
  /** "New Year discount until 5 Jan 2027". */
  note?: string;
  /**
   * The dollar price this figure was made from, as the server set it: today's
   * price (a launch price while it runs), or what is left after credits. Shown
   * beside a local price; never used to compute one.
   */
  usd?: number;
};

/**
 * Up to two significant figures, never down, whole units from 10 upward:
 * 33.05 -> 34, 7.12 -> 7.2, 745 -> 750, 1412 -> 1500.
 */
export function niceRound(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const step = value >= 10 ? Math.max(1, 10 ** (Math.floor(Math.log10(value)) - 1)) : 0.1;
  const up = Math.ceil(value / step - 1e-9) * step;
  return Number(up.toFixed(step < 1 ? 1 : 0));
}

/** "₹499", "$9", "AED 34", "£7.20". Never used to compute. */
export function priceLabel(amount: number, currency: string): string {
  const whole = Number.isInteger(amount);
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", {
      style: "currency",
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 3,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

/** v2: saved picks from when rupees were the default are dropped once. */
export const CURRENCY_STORAGE_KEY = "ibg_cur2";

/** "US$119", "US$119.50": the dollar price, named as such beside a local one. */
export function usdLabel(amount: number): string {
  return `US${priceLabel(Math.round(amount * 100) / 100, "USD")}`;
}

/**
 * The dollar price behind a local one, for the small "US$119" beside it:
 * `label` is the dollars this price was made from, `was` the full dollar price
 * while the local price shows one struck through. Null when the price is
 * already in dollars, or carries no dollar figure.
 */
export function usdReference(price: PriceView | null | undefined): { label: string; was: string | null } | null {
  if (!price || price.currency === "USD" || typeof price.usd !== "number" || !(price.usd > 0)) return null;
  const wasUsd = price.was?.usd;
  return { label: usdLabel(price.usd), was: typeof wasUsd === "number" && wasUsd > price.usd ? usdLabel(wasUsd) : null };
}
