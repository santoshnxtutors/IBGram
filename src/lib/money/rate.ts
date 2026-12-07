/**
 * A tutor's hourly rate and its currency, as they cross a form or an API.
 *
 * ## Why this exists
 *
 * The rate is `Tutor.hourlyRate`, a `Decimal(12,2)`, and it is what every
 * checkout price is multiplied from. Three paths wrote it three ways:
 *
 *   - the tutor's profile form sent `Number(rate)` — a float, for money;
 *   - the admin rate panel sent the string "2500", which the admin API
 *     validated with `z.number()` and REJECTED, so no rate could be saved there;
 *   - the backend read it back with `Number(tutor.hourlyRate)`.
 *
 * And the currency was pinned to `["INR", "USD"]` on the way in and coerced to
 * INR on the way out unless it was exactly "USD" — so a tutor priced in AED by
 * an operator saw INR in their own profile, and saving it overwrote AED with
 * INR. That is a silent change to what a family is charged.
 *
 * So both travel as TEXT, validated here: the rate as the exact decimal string
 * the database stores, the currency as an ISO 4217 code. `Number()` appears
 * below only to compare against the ceiling, never to produce the value.
 *
 * The backend applies the same rule in
 * `backend/src/modules/tutor-profile/tutor-profile.service.ts`; the two sides
 * cannot share a module today (the shared package is backend-only), so each has
 * a test pinning the same cases.
 */

/** The highest hourly rate accepted, in the tutor's own currency. */
export const RATE_MAX = 100_000;

/** Up to six whole digits and at most two decimals — `Decimal(12,2)`'s honest range for a rate. */
const RATE_PATTERN = /^\d{1,6}(\.\d{1,2})?$/;

const RATE_SHAPE = "Enter the rate as a number, with at most two decimals — for example 2500 or 2500.50.";

export type RateResult = { ok: true; value: string | null } | { ok: false; error: string };

/**
 * Parse a rate from whatever a form or an older client sent.
 *
 * `null`, `undefined` and an empty string mean "no rate", which is a real
 * answer: a tutor with no rate cannot be sold, and the checkout says so.
 *
 * A NUMBER is still accepted, because older clients and the admin's create
 * form send one — but it is converted with `toFixed(2)` into the string it
 * should have been, so nothing past this point ever holds a float.
 */
export function parseRate(input: unknown): RateResult {
  if (input === null || input === undefined) return { ok: true, value: null };

  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return { ok: false, error: RATE_SHAPE };
    text = input.toFixed(2);
  } else if (typeof input === "string") {
    text = input.trim();
  } else {
    return { ok: false, error: RATE_SHAPE };
  }

  if (text === "") return { ok: true, value: null };
  if (!RATE_PATTERN.test(text)) return { ok: false, error: RATE_SHAPE };
  // Zero fits the pattern, but a tutor at 0 cannot be booked (hasUsableRate)
  // and is in no "No rate" queue, which counts null.
  if (Number(text) <= 0) {
    return { ok: false, error: "A rate has to be more than zero. Leave it blank if this tutor has no rate yet." };
  }
  // A comparison, not a value: six digits and two decimals compare exactly.
  if (Number(text) > RATE_MAX) {
    return { ok: false, error: `That is above the ${RATE_MAX.toLocaleString("en-IN")} ceiling for an hourly rate.` };
  }
  return { ok: true, value: text };
}

export type CurrencyResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * Any three-letter ISO 4217 code, upper-cased.
 *
 * Not a fixed list. The pickers offer every currency with a stored exchange
 * rate (165 of them), and the checkout already refuses to CONVERT a currency it
 * has no rate for — it charges in the tutor's own currency and says so. So the
 * one thing worth refusing here is something that is not a currency code at
 * all.
 */
export function parseCurrency(input: unknown): CurrencyResult {
  const text = typeof input === "string" ? input.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(text) ? { ok: true, value: text } : { ok: false, error: "Choose a currency." };
}
