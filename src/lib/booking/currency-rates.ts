import "server-only";

import { unstable_cache } from "next/cache";

import { prisma } from "@/lib/db";
import { BASE_CURRENCY, rateFor } from "@/lib/money/fx";

import { convertWithRates, type ConvertedPrice } from "./currency";

/**
 * The database half of currency conversion, and deliberately the thin half.
 *
 * Everything that can be got wrong — the direction of the division, the
 * rounding, the minor units, which of the two dates to show — lives in
 * `currency.ts`, which is pure and tested against known numbers. This file
 * only fetches two rows.
 *
 * Both legs are read for the SAME date, in one call, so a quote cannot be
 * assembled from a November rate on one side and an October rate on the
 * other.
 */
export async function convertPrice(input: {
  /** Exact decimal string, e.g. "7980.00". */
  amount: string;
  from: string;
  to: string;
  on?: Date;
}): Promise<ConvertedPrice | null> {
  const on = input.on ?? new Date();

  try {
    const [fromRate, toRate] = await Promise.all([
      input.from === BASE_CURRENCY ? Promise.resolve(null) : rateFor(input.from, on),
      input.to === BASE_CURRENCY ? Promise.resolve(null) : rateFor(input.to, on),
    ]);

    return convertWithRates({ ...input, fromRate, toRate, on });
  } catch {
    /**
     * A conversion that cannot be made is not an error page.
     *
     * Null means "charge in the tutor's own currency and say why", which is
     * always available and always correct. Throwing here would turn a missing
     * exchange rate into a checkout nobody can complete.
     */
    return null;
  }
}

/**
 * A plan's price re-priced in the currency the buyer pays in, or null when no
 * stored rate covers the pair.
 *
 * The checkout page and `/api/payment` both call this with the same quote and
 * the same day, so the total on the Pay button is the amount the gateway is
 * asked for. The per-lesson figure is converted on its own, from the tutor's,
 * because it is what the package records as charged.
 */
export async function quoteInCurrency(
  quote: { total: string; perSession: string; currency: string },
  to: string,
  on: Date,
): Promise<(ConvertedPrice & { perSession: string }) | null> {
  const [total, perSession] = await Promise.all([
    convertPrice({ amount: quote.total, from: quote.currency, to, on }),
    convertPrice({ amount: quote.perSession, from: quote.currency, to, on }),
  ]);
  return total && perSession ? { ...total, perSession: perSession.amount } : null;
}

/**
 * Every currency we hold a rate for, plus the base.
 *
 * The picker offers exactly these. Offering a currency with no stored rate is
 * a dead end wearing a flag: the buyer selects it, the conversion returns
 * null, and the price silently stays in the tutor's currency — which looks
 * like the control is broken rather than like the rate is missing.
 *
 * Cached for an hour. The rate table is refreshed by a script on a far slower
 * cadence than that, and this runs on every checkout render.
 */
export const ratedCurrencies = unstable_cache(
  async (): Promise<string[]> => {
    try {
      const rows = await prisma.fxRate.findMany({
        distinct: ["currency"],
        select: { currency: true },
        orderBy: { currency: "asc" },
      });
      const codes = new Set(rows.map((row) => row.currency.toUpperCase()));
      codes.add(BASE_CURRENCY);
      return [...codes].sort();
    } catch {
      // No FxRate table on this environment. The base currency alone is
      // always true, and the picker then simply has one option.
      return [BASE_CURRENCY];
    }
  },
  ["booking-rated-currencies"],
  { revalidate: 3600, tags: ["fx:rates"] },
);
