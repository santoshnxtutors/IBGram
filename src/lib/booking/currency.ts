/**
 * Showing — and charging — a price in the buyer's own currency.
 *
 * ## Why this is needed at all
 *
 * 29 of the published tutors are priced in USD and 80 in INR. The checkout
 * assumed INR, so for more than a quarter of them it was already quoting the
 * wrong symbol against the right number. And a parent in Dubai reading a
 * four-figure rupee total has to go and find a converter before they can
 * decide whether it is expensive — which is a step at which people stop.
 *
 * ## The rule that makes this safe
 *
 * **The converted figure is the CHARGED figure.** Not an indication, not a
 * "approximately". A price shown in one currency and taken in another is the
 * single most common complaint in cross-border checkout, and it is always the
 * same mechanism: a display conversion done at render time, and a charge done
 * at the gateway's own rate some seconds later.
 *
 * So conversion happens once, on the server, from a STORED rate, and the
 * amount that comes out is the amount handed to the gateway. The rate and its
 * date travel with it so the receipt can say what was used.
 *
 * ## Why stored rates, and why the date is shown
 *
 * `FxRate` is refreshed by a script, not fetched per render — `src/lib/money/fx.ts`
 * explains why at length: a page that calls a third party to draw itself is a
 * page that breaks when the third party does, and a price that silently moves
 * between two refreshes is not a price.
 *
 * The cost of that choice is staleness, and the honest response is to disclose
 * it rather than hide it. `asOf` comes back with every conversion and the UI
 * states it.
 *
 * ## What this never does
 *
 * It never invents a rate. If the pair cannot be resolved from stored data,
 * `convertPrice` returns `null` and the caller charges in the tutor's own
 * currency, saying so. A guessed exchange rate is a wrong charge.
 */

import { Prisma } from "@prisma/client";

import { BASE_CURRENCY, normaliseCurrency } from "@/lib/money/fx";
import { ROUNDING, toMoney, type Money } from "@/lib/money/decimal";

/**
 * The currencies offered in the picker.
 *
 * Deliberately a short list rather than all 165 stored rates. A parent does
 * not want to scroll past Afghan afghani to find dirhams, and the long tail
 * is where stale rates do the most damage — these are the ones the business
 * actually sees, so they are the ones whose rates get noticed when wrong.
 */
export const OFFERED_CURRENCIES = [
  { code: "INR", label: "Indian Rupee", symbol: "₹" },
  { code: "USD", label: "US Dollar", symbol: "$" },
  { code: "AED", label: "UAE Dirham", symbol: "AED" },
  { code: "SAR", label: "Saudi Riyal", symbol: "SAR" },
  { code: "GBP", label: "British Pound", symbol: "£" },
  { code: "EUR", label: "Euro", symbol: "€" },
  { code: "SGD", label: "Singapore Dollar", symbol: "S$" },
  { code: "AUD", label: "Australian Dollar", symbol: "A$" },
  { code: "CAD", label: "Canadian Dollar", symbol: "C$" },
  { code: "QAR", label: "Qatari Riyal", symbol: "QAR" },
  { code: "HKD", label: "Hong Kong Dollar", symbol: "HK$" },
  { code: "MYR", label: "Malaysian Ringgit", symbol: "RM" },
] as const;

export type OfferedCurrency = (typeof OFFERED_CURRENCIES)[number]["code"];

export function isOfferedCurrency(value: string | null | undefined): value is OfferedCurrency {
  const code = normaliseCurrency(value);
  return code !== null && OFFERED_CURRENCIES.some((entry) => entry.code === code);
}

export type ConvertedPrice = {
  /** What the buyer is charged, exact, at the currency's scale. */
  amount: string;
  currency: string;
  /** Integer minor units — what the gateway receives. */
  amountMinor: number;
  /** Units of `from` per 1 unit of `to`, for the receipt line. */
  rateText: string;
  /** The date the rate is from. Shown, never hidden. */
  asOf: Date;
  /** True when the rate used is newer than the date asked for. */
  approximate: boolean;
};

/**
 * Currencies whose smallest unit is the unit itself.
 *
 * Multiplying a yen amount by 100 produces a charge a hundred times too
 * large, and it is the classic cross-border bug precisely because it never
 * shows up in testing against INR or USD.
 */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "XAF", "XOF", "XPF"]);

export function minorUnitsFor(currency: string): number {
  return ZERO_DECIMAL.has((normaliseCurrency(currency) ?? "").toUpperCase()) ? 0 : 2;
}

/**
 * One stored rate, as the pure converter needs it.
 *
 * Declared structurally so this module does not have to import `fx.ts`, which
 * reaches the database — that import is what made the whole file
 * `server-only` and therefore untestable without a live connection. The rates
 * are now passed IN, which means the arithmetic can be checked against known
 * numbers and the database read stays in one thin place.
 */
export type RateInput = {
  /** Units of BASE per 1 unit of this currency. */
  rate: Money;
  asOf: Date;
  approximate?: boolean;
};

/**
 * Convert an exact amount from one currency to another, via the base.
 *
 * `rate` is units of BASE per 1 unit of X, so:
 *
 *   amount(from) -> base :  amount x rate(from)
 *   base -> amount(to)   :  base  / rate(to)
 *
 * Both legs must come from the SAME date, which the caller guarantees by
 * asking for both at once — a quote built from a November rate on one side
 * and an October rate on the other is not a quote anybody can defend.
 *
 * Pass `null` for a leg that IS the base currency. Returns null when a
 * non-base leg has no rate: the caller then charges in the original currency
 * and says so, because every fallback here is a number somebody is charged.
 */
export function convertWithRates(input: {
  /** Exact decimal string, e.g. "7980.00". */
  amount: string;
  from: string;
  to: string;
  fromRate: RateInput | null;
  toRate: RateInput | null;
  on?: Date;
}): ConvertedPrice | null {
  const from = normaliseCurrency(input.from);
  const to = normaliseCurrency(input.to);
  if (!from || !to) return null;

  const on = input.on ?? new Date();
  let value: Money;
  try {
    value = toMoney(input.amount);
  } catch {
    return null;
  }

  // Same currency: no conversion, and no pretence of one.
  if (from === to) {
    return {
      amount: value.toFixed(minorUnitsFor(to)),
      currency: to,
      amountMinor: toMinor(value, to),
      rateText: "",
      asOf: on,
      approximate: false,
    };
  }

  const fromRate = from === BASE_CURRENCY ? null : input.fromRate;
  const toRate = to === BASE_CURRENCY ? null : input.toRate;

  if (from !== BASE_CURRENCY && !fromRate) return null;
  if (to !== BASE_CURRENCY && !toRate) return null;

  // Decimal throughout. An exchange rate multiplied into every amount is the
  // last place a binary rounding error belongs.
  const inBase = fromRate ? value.mul(fromRate.rate) : value;
  const converted = toRate ? inBase.div(toRate.rate) : inBase;

  const scale = minorUnitsFor(to);
  const rounded = converted.toDecimalPlaces(scale, ROUNDING);

  /**
   * The rate line, in the direction a person checks against their bank:
   * "1 USD = 88.5 INR", not the internal base-per-unit figure.
   */
  const perUnit =
    toRate && fromRate
      ? toRate.rate.div(fromRate.rate)
      : toRate
        ? toRate.rate
        : fromRate
          ? new Prisma.Decimal(1).div(fromRate.rate)
          : new Prisma.Decimal(1);

  const dates = [fromRate?.asOf, toRate?.asOf].filter(Boolean) as Date[];

  // Whichever way round reads as a number above one: "1 USD = 93.8527 INR",
  // never "1 INR = 0.0107 USD", which nobody can check against their bank.
  const [unit, per, other] = perUnit.gte(1) ? [to, perUnit, from] : [from, new Prisma.Decimal(1).div(perUnit), to];

  return {
    amount: rounded.toFixed(scale),
    currency: to,
    amountMinor: toMinor(rounded, to),
    rateText: `1 ${unit} = ${per.toDecimalPlaces(4, ROUNDING).toFixed(4)} ${other}`,
    // The OLDER of the two: a quote is only as fresh as its stalest leg.
    asOf: dates.length ? new Date(Math.min(...dates.map((date) => date.getTime()))) : on,
    approximate: Boolean(fromRate?.approximate || toRate?.approximate),
  };
}

/** Exact decimal to integer minor units. Never `Number()` on the way. */
function toMinor(value: Money, currency: string): number {
  const scale = minorUnitsFor(currency);
  return Number(value.toDecimalPlaces(scale, ROUNDING).mul(10 ** scale).toFixed(0));
}

/** "₹7,980.00", "$95.50". Formatting only — never used to compute. */
export function formatPrice(amount: string, currency: string): string {
  const code = normaliseCurrency(currency) ?? currency;
  const scale = minorUnitsFor(code);
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return `${code} ${amount}`;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: code,
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    }).format(numeric);
  } catch {
    // Intl throws RangeError on anything that is not a 3-letter ISO code, and
    // one bad currency must not take the checkout down.
    return `${code} ${amount}`;
  }
}
