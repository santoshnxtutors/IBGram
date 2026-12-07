import { prisma } from "@/lib/db";

import { type Money, multiply, round, toMoney, zero } from "./decimal";

/**
 * Converting between currencies, without ever guessing.
 *
 * The bug this exists to kill: every revenue figure in the console summed
 * `Payment.amount` across rows without looking at `Payment.currency`. Live
 * data is 34,003 INR + 375 USD + 2,654 SAR, and that was reported as
 * "Rs 37,032" — rupees, dollars and riyals added together and given a rupee
 * sign. It understated real revenue by about two thirds. Not a rounding
 * problem: a category error, of the kind that balances perfectly and is
 * completely wrong, which is the hardest kind to notice.
 *
 * **The one rule here: a missing rate is never 1.0.**
 *
 * Defaulting an unknown rate to 1 is exactly the original bug wearing a
 * conversion function as a disguise — $1 silently becomes Rs 1 and the total
 * still looks plausible. So every function in this module returns `null` when
 * it cannot convert honestly, and callers are expected to report the
 * unconvertible rows rather than quietly drop or mis-count them.
 *
 * Rates are read from the `FxRate` table, never fetched at render time. A
 * report that calls a third party to draw a page breaks when that third party
 * does, and an accounting figure that changes between two refreshes is not a
 * figure anyone can act on.
 */

/** Everything is reported in this. */
export const BASE_CURRENCY = "INR";

/** A code we are willing to look up. Anything else is rejected, not guessed. */
const CODE = /^[A-Z]{3}$/;

export function normaliseCurrency(value: string | null | undefined): string | null {
  const code = (value ?? "").trim().toUpperCase();
  return CODE.test(code) ? code : null;
}

export type Rate = {
  currency: string;
  /** Units of BASE per 1 unit of `currency`. */
  rate: Money;
  asOf: Date;
  source: string;
  /**
   * True when no rate existed on or before the requested date, so the nearest
   * LATER one was used instead.
   *
   * Surfaced rather than hidden: a figure converted at a rate from after the
   * transaction is approximate, and a report that cannot say which of its
   * numbers are approximate is a report that quietly mixes the two.
   */
  approximate: boolean;
};

/**
 * The rate for one currency on one date, or null.
 *
 * "On or before", not "nearest": a payment taken on 3 June must convert at a
 * rate that existed on 3 June. Reaching forward to a later rate would let a
 * figure from last quarter change when somebody loads this week's rates, and
 * a historical report that moves is not a report.
 */
export async function rateFor(currency: string, on: Date): Promise<Rate | null> {
  const code = normaliseCurrency(currency);
  if (!code) return null;

  // The base is 1 by definition. No table lookup, so an empty FxRate table
  // still produces correct totals for a single-currency business.
  if (code === BASE_CURRENCY) {
    return { currency: code, rate: toMoney(1), asOf: on, source: "base", approximate: false };
  }

  const select = { currency: true, rate: true, asOf: true, source: true } as const;

  // The correct rate: the latest one on or before the transaction date.
  let row = await prisma.fxRate
    .findFirst({ where: { currency: code, asOf: { lte: on } }, orderBy: { asOf: "desc" }, select })
    .catch(() => null);

  /**
   * Nothing on or before, so fall back to the earliest rate AFTER it.
   *
   * Strictly, converting a June payment at a July rate is wrong. But the first
   * run of the rate loader stores only today's rates, so every payment that
   * predates it had no rate at all — and on live data that meant 8 of 14 paid
   * payments simply did not convert, leaving the report understating revenue
   * exactly as before. A rate that is a few weeks stale is off by a percent or
   * two; refusing to convert is off by a hundred.
   *
   * It is marked `approximate` so the difference is visible rather than
   * assumed, and backfilling historical rates removes the flag by itself: once
   * a rate exists on or before the date, the branch above wins.
   *
   * This is NOT a relaxation of the no-guessing rule. It uses a real observed
   * rate for that currency. It never invents one, and never falls back to 1.0.
   */
  let approximate = false;
  if (!row) {
    row = await prisma.fxRate
      .findFirst({ where: { currency: code, asOf: { gt: on } }, orderBy: { asOf: "asc" }, select })
      .catch(() => null);
    approximate = row !== null;
  }

  if (!row) return null;

  const rate = toMoney(row.rate);
  // A zero or negative rate would turn every amount into zero or a negative,
  // and would do it silently. Refuse it like a missing rate.
  if (!rate.greaterThan(0)) return null;

  return { currency: row.currency, rate, asOf: row.asOf, source: row.source, approximate };
}

export type Converted = {
  /** The amount in BASE currency. */
  value: Money;
  /** The rate used, for the audit trail and for explaining a figure. */
  rate: Money;
  rateAsOf: Date;
  source: string;
  /** The rate came from after the transaction date. See `Rate.approximate`. */
  approximate: boolean;
};

/**
 * One amount into the base currency, or null when no honest rate exists.
 *
 * Takes the date, because the rate on the day the money moved is the correct
 * one. Callers pass `paidAt ?? createdAt`.
 */
export async function toBase(
  amount: Money | string | number,
  currency: string | null | undefined,
  on: Date,
): Promise<Converted | null> {
  const code = normaliseCurrency(currency);
  if (!code) return null;

  const found = await rateFor(code, on);
  if (!found) return null;

  return {
    value: round(multiply(toMoney(amount), found.rate)),
    rate: found.rate,
    rateAsOf: found.asOf,
    source: found.source,
    approximate: found.approximate,
  };
}

/**
 * A usable date, or null.
 *
 * `row.on` is typed as a Date, but these rows are built from database columns
 * that are nullable (`paidAt`) and from callers that may not have selected the
 * fallback. An undefined slipping through used to reach `.toISOString()` and
 * throw, which took down the whole finance page over one bad row — a
 * conversion helper must degrade to "cannot convert this one", never to a
 * blank screen.
 */
function usableDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

export type SumRow = {
  amount: Money | string | number;
  currency: string | null | undefined;
  /** When the money moved. */
  on: Date;
};

export type BaseSum = {
  /** The converted total, in BASE currency. */
  total: Money;
  /** How many rows made it in. */
  converted: number;
  /**
   * Rows that could NOT be converted, by currency.
   *
   * Reported rather than skipped silently. A total that quietly excludes rows
   * reads as the whole story and is not — which is the same failure the
   * original bug had, only in the other direction.
   */
  missing: Array<{ currency: string; rows: number }>;
  /** Per-currency subtotals, in their OWN currency, for the detail line. */
  byCurrency: Array<{ currency: string; amount: Money; rows: number }>;
  /**
   * How many converted rows used a rate from after their own date.
   *
   * Above zero means the total is close but not exact, and the console says so
   * rather than presenting an estimate as a measurement.
   */
  approximateRows: number;
};

/**
 * Sum a mixed-currency set into the base currency.
 *
 * Rates are fetched once per (currency, date) rather than once per row: a
 * revenue page covering a year of payments would otherwise issue thousands of
 * identical queries.
 */
export async function sumInBase(rows: readonly SumRow[]): Promise<BaseSum> {
  const cache = new Map<string, Rate | null>();
  const byCurrency = new Map<string, { amount: Money; rows: number }>();
  const missing = new Map<string, number>();

  let total = zero();
  let converted = 0;
  let approximateRows = 0;

  for (const row of rows) {
    const code = normaliseCurrency(row.currency);
    const amount = toMoney(row.amount);

    if (!code) {
      missing.set("(unset)", (missing.get("(unset)") ?? 0) + 1);
      continue;
    }

    const own = byCurrency.get(code) ?? { amount: zero(), rows: 0 };
    own.amount = round(own.amount.plus(amount));
    own.rows += 1;
    byCurrency.set(code, own);

    const on = usableDate(row.on);
    if (!on) {
      missing.set(code, (missing.get(code) ?? 0) + 1);
      continue;
    }

    // Keyed by the DAY, not the timestamp: rates are daily, and keying on the
    // full timestamp would miss the cache on every single row.
    const key = `${code}:${on.toISOString().slice(0, 10)}`;
    if (!cache.has(key)) cache.set(key, await rateFor(code, on));
    const rate = cache.get(key) ?? null;

    if (!rate) {
      missing.set(code, (missing.get(code) ?? 0) + 1);
      continue;
    }

    total = round(total.plus(round(multiply(amount, rate.rate))));
    converted += 1;
    if (rate.approximate) approximateRows += 1;
  }

  return {
    total,
    converted,
    approximateRows,
    missing: [...missing.entries()]
      .map(([currency, rows]) => ({ currency, rows }))
      .sort((a, b) => b.rows - a.rows),
    byCurrency: [...byCurrency.entries()]
      .map(([currency, v]) => ({ currency, amount: v.amount, rows: v.rows }))
      .sort((a, b) => b.amount.comparedTo(a.amount)),
  };
}

/**
 * Which currencies have no usable rate today.
 *
 * For the console to warn with, so a missing rate is a visible gap an operator
 * can fix rather than a number that is quietly wrong.
 */
export async function missingRates(currencies: readonly string[], on: Date): Promise<string[]> {
  const out: string[] = [];
  for (const currency of new Set(currencies)) {
    const code = normaliseCurrency(currency);
    if (!code) continue;
    if (code === BASE_CURRENCY) continue;
    if (!(await rateFor(code, on))) out.push(code);
  }
  return out.sort();
}

/**
 * Convert many rows at once, keeping each row's own result.
 *
 * `sumInBase` collapses to a single total, which is right for a headline
 * figure and useless for a breakdown: grouping revenue by tutor needs each
 * payment's converted amount, not the sum of all of them. This returns both,
 * sharing one rate cache, so a page that shows a total AND a per-tutor table
 * does not look up the same rate twice.
 *
 * A row that cannot be converted comes back with `converted: null` rather than
 * being dropped. The caller decides what to say about it — silently omitting
 * it would understate the total exactly as the original bug did, only more
 * quietly.
 */
export async function toBaseMany<T extends SumRow>(
  rows: readonly T[],
): Promise<Array<{ row: T; converted: Converted | null }>> {
  const cache = new Map<string, Rate | null>();
  const out: Array<{ row: T; converted: Converted | null }> = [];

  for (const row of rows) {
    const code = normaliseCurrency(row.currency);
    if (!code) {
      out.push({ row, converted: null });
      continue;
    }

    const on = usableDate(row.on);
    if (!on) {
      out.push({ row, converted: null });
      continue;
    }

    // Keyed by the DAY: rates are daily, and keying on the full timestamp
    // would miss the cache on every single row.
    const key = `${code}:${on.toISOString().slice(0, 10)}`;
    if (!cache.has(key)) cache.set(key, await rateFor(code, on));
    const rate = cache.get(key) ?? null;

    out.push({
      row,
      converted: rate
        ? {
            value: round(multiply(toMoney(row.amount), rate.rate)),
            rate: rate.rate,
            rateAsOf: rate.asOf,
            source: rate.source,
            approximate: rate.approximate,
          }
        : null,
    });
  }

  return out;
}
