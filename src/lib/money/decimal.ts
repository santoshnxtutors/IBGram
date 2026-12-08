import { Prisma } from "@prisma/client";

/**
 * Money arithmetic. Decimal only.
 *
 * The rule the phase states, and the reason for it: in IEEE-754, `0.1 + 0.2`
 * is `0.30000000000000004`. A ledger built on floats drifts by fractions of a
 * paisa per row, the drift compounds, and the first person to notice is
 * whoever reconciles a payout against a bank statement months later. By then
 * the error is spread across thousands of rows and there is no way to say
 * which ones are wrong.
 *
 * So every amount in `src/lib/money` is a `Prisma.Decimal`, and the only
 * places a `number` is allowed are counts (sessions, rows) and a percentage on
 * its way into a Decimal. `toMoney` is the single door: anything entering the
 * money code goes through it, which is also where a NaN or an Infinity gets
 * stopped rather than silently becoming a row in the ledger.
 */

export type Money = Prisma.Decimal;

/** Two decimal places, matching `@db.Decimal(12, 2)` in the schema. */
export const MONEY_SCALE = 2;

/**
 * Banker's rounding is NOT used.
 *
 * Half-up matches what every invoice, tax authority and bank statement in
 * India does, and a ledger that rounds differently from the paperwork it
 * describes is a ledger that needs explaining every quarter.
 */
export const ROUNDING = Prisma.Decimal.ROUND_HALF_UP;

export class MoneyError extends Error {}

/**
 * Turn anything into a Decimal, or refuse.
 *
 * Refuses rather than coercing: `new Decimal(NaN)` is a valid Decimal object
 * that poisons every sum it touches, and `Number(undefined)` is NaN. A loud
 * failure at the boundary is worth far more than a quiet one in a total.
 */
export function toMoney(value: unknown): Money {
  if (value instanceof Prisma.Decimal) {
    if (!value.isFinite()) throw new MoneyError(`Not a finite amount: ${value.toString()}`);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MoneyError(`Not a finite amount: ${value}`);
    // Via String, not straight from the number: `new Decimal(0.1 + 0.2)`
    // faithfully preserves the float error it was handed.
    return new Prisma.Decimal(String(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) throw new MoneyError("Not an amount: empty string");
    let parsed: Prisma.Decimal;
    try {
      parsed = new Prisma.Decimal(trimmed);
    } catch {
      throw new MoneyError(`Not an amount: ${value}`);
    }
    if (!parsed.isFinite()) throw new MoneyError(`Not a finite amount: ${value}`);
    return parsed;
  }
  if (value === null || value === undefined) throw new MoneyError("Not an amount: missing");
  throw new MoneyError(`Not an amount: ${typeof value}`);
}

/** Zero, as a Decimal. */
export function zero(): Money {
  return new Prisma.Decimal(0);
}

/** Round to the money scale. Every amount that leaves this module is rounded. */
export function round(value: Money): Money {
  return value.toDecimalPlaces(MONEY_SCALE, ROUNDING);
}

export function add(...values: Money[]): Money {
  return values.reduce((total, value) => total.plus(value), zero());
}

export function subtract(from: Money, amount: Money): Money {
  return from.minus(amount);
}

export function multiply(value: Money, factor: Money | number | string): Money {
  return value.times(toMoney(factor));
}

/**
 * A percentage OF an amount, rounded once at the end.
 *
 * Rounding here and not at the call site matters: commission taken as
 * `round(gross) * round(rate)` and commission taken as `round(gross * rate)`
 * differ by up to a paisa per row, and a payout is the sum of hundreds of rows.
 */
export function percentOf(amount: Money, percentage: Money | number | string): Money {
  return round(amount.times(toMoney(percentage)).dividedBy(100));
}

/** True when two amounts are equal to the money scale. */
export function equals(a: Money, b: Money): boolean {
  return round(a).equals(round(b));
}

export function isNegative(value: Money): boolean {
  return value.isNegative() && !value.isZero();
}

/**
 * An amount in the gateway's minor units (paise, fils, yen): the integer
 * Razorpay's JSON takes. `factor` is `minorUnitFactor(currency)`.
 *
 * Rounded to the currency's own scale first, so the product is whole,
 * `toFixed(0)` is an exact integer string and `Number` on it is lossless below
 * 2^53. Refuses anything that is not a positive safe integer, so a malformed
 * figure never reaches the gateway as something it would happily charge.
 */
export function toMinorUnits(amount: Money, factor: number): number {
  const scale = Math.round(Math.log10(factor));
  const minor = Number(amount.toDecimalPlaces(scale, ROUNDING).times(factor).toFixed(0));
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new MoneyError(`Not an amount the gateway can take: ${amount.toString()}`);
  }
  return minor;
}

/** The string a Decimal column wants, never a float. */
export function toStored(value: Money): string {
  return round(value).toFixed(MONEY_SCALE);
}

/**
 * For display. The currency decides the locale, not the viewer's browser:
 * a figure that renders differently for two operators looking at the same
 * screen is a support ticket.
 */
export function formatMoney(value: Money | number | string, currency = "INR"): string {
  const amount = round(toMoney(value));
  const locale = currency === "INR" ? "en-IN" : "en-US";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: MONEY_SCALE,
    maximumFractionDigits: MONEY_SCALE,
  }).format(Number(amount.toFixed(MONEY_SCALE)));
}
