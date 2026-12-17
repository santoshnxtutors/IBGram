import "server-only";

import { unstable_cache } from "next/cache";

import { OFFERED_CURRENCIES } from "@/lib/booking/currency";
import { ratedCurrencies } from "@/lib/booking/currency-rates";
import { rateFor } from "@/lib/money/fx";
import { CURRENCIES, minorUnitFactor } from "@/lib/payment-options";

import { niceRound, priceLabel, type PriceView } from "./money";

/**
 * The server half of pricing. Every figure a buyer is shown, and every
 * figure handed to Razorpay, is made here from the product row and the stored
 * daily rate — never from anything the browser sent.
 *
 * The dollar price is the one price set. USD pays it as is; every other
 * currency, rupees included, pays it converted at the day's stored rate,
 * rounded up by `niceRound`. Both legs of a conversion come from the same day.
 * `priceInr` on the row is no longer read.
 */

type Priced = { priceUsd: number };

/** Units of each currency per 1 USD, for one day. A currency with no stored rate is absent. */
async function perUsd(codes: string[], on: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const usd = await rateFor("USD", on);
  if (!usd) return out;
  const rows = await Promise.all(codes.map(async (code) => [code, await rateFor(code, on)] as const));
  for (const [code, rate] of rows) {
    if (!rate) continue;
    const value = Number(usd.rate) / Number(rate.rate);
    if (Number.isFinite(value) && value > 0) out.set(code, value);
  }
  return out;
}

function view(amount: number, currency: string, converted: boolean, rateText: string | null): PriceView {
  return {
    currency,
    amount,
    minor: Math.round(amount * minorUnitFactor(currency)),
    label: priceLabel(amount, currency),
    converted,
    rateText,
  };
}

function priced(product: Priced, code: string, rates: Map<string, number>): PriceView | null {
  if (code === "USD") return view(product.priceUsd, "USD", false, null);
  const rate = rates.get(code);
  if (!rate) return null;
  const amount = niceRound(product.priceUsd * rate);
  if (amount <= 0) return null;
  const text = rate >= 1 ? `1 USD = ${rate.toFixed(4)} ${code}` : `1 ${code} = ${(1 / rate).toFixed(4)} USD`;
  return view(amount, code, true, text);
}

export async function priceFor(product: Priced, currency: string, on = new Date()): Promise<PriceView | null> {
  const code = currency.toUpperCase();
  const rates = code === "USD" ? new Map<string, number>() : await perUsd([code], on);
  return priced(product, code, rates);
}

/**
 * Currencies a buyer may pay in: a stored rate exists for it AND Razorpay
 * takes it. Offering one without a rate is a dead end wearing a flag.
 */
export const payableCurrencies = unstable_cache(
  async (): Promise<string[]> => {
    const rated = new Set(await ratedCurrencies());
    rated.add("USD");
    rated.add("INR");
    return CURRENCIES.filter((code) => rated.has(code));
  },
  ["resources-payable-currencies"],
  { revalidate: 3600, tags: ["fx:rates"] },
);

/** The short list, priced up front for many products with one set of rate reads. */
export async function offeredPricesFor<T extends Priced & { slug: string }>(
  products: T[],
): Promise<Record<string, Record<string, PriceView>>> {
  const payable = new Set(await payableCurrencies().catch(() => ["INR", "USD"]));
  const codes = OFFERED_CURRENCIES.map((c) => c.code as string).filter((code) => payable.has(code));
  const rates = await perUsd(
    codes.filter((code) => code !== "USD"),
    new Date(),
  ).catch(() => new Map<string, number>());
  return Object.fromEntries(
    products.map((product) => [
      product.slug,
      Object.fromEntries(
        codes
          .map((code) => priced(product, code, rates))
          .filter((row): row is PriceView => row !== null)
          .map((row) => [row.currency, row]),
      ),
    ]),
  );
}

export type CurrencyOption = { value: string; label: string; pinned?: boolean };

/** For the picker: the offered few pinned first, then every other payable code. */
export async function currencyOptions(): Promise<CurrencyOption[]> {
  const payable = await payableCurrencies().catch(() => ["INR", "USD"]);
  const names = new Intl.DisplayNames(["en"], { type: "currency" });
  const offered = new Set<string>(OFFERED_CURRENCIES.map((c) => c.code));
  const name = (code: string) => {
    try {
      return names.of(code) ?? code;
    } catch {
      return code;
    }
  };
  // USD first: it is the set price and the default.
  const pinned = [...OFFERED_CURRENCIES].sort((a, b) => Number(b.code === "USD") - Number(a.code === "USD"));
  return [
    ...pinned.filter((c) => payable.includes(c.code)).map((c) => ({
      value: c.code,
      label: `${c.code} · ${c.label}`,
      pinned: true,
    })),
    ...payable.filter((code) => !offered.has(code)).map((code) => ({ value: code, label: `${code} · ${name(code)}` })),
  ];
}
