/**
 * What "Can't make it" costs — quoted and charged by the same call.
 *
 * studentplan.md §S2 names one spec for this file: *"the fee shown equals the
 * fee charged, inside and outside the window"*. The bug it exists to prevent
 * is specific and has a shape: the dialog says **no charge**, the student taps
 * confirm, the server recomputes with its own clock and its own copy of the
 * policy, and ₹500 appears on the next invoice. Nobody wrote that bug on
 * purpose; it falls out of having two places that can work out a fee.
 *
 * So there is one place, and it emits both halves at once:
 *
 *   - `feeMinor` — the integer that reaches the ledger.
 *   - `reason` — the sentence the dialog shows, **built from `feeMinor`** in
 *     this same function.
 *
 * You cannot obtain the sentence without the number or the number without the
 * sentence. `src/lib/student/__tests__/cancellation.test.ts` asserts the
 * amount named in `reason` against `feeMinor` across the whole input matrix,
 * which is what turns that structural property into a guarantee.
 *
 * ## Why minor units and not `Money`
 *
 * [src/lib/money/decimal.ts](../money/decimal.ts) is the right type for the
 * ledger, and it imports `@prisma/client` — which this module cannot, because
 * the confirm dialog is a client component. An **integer count of paise** is
 * the other exact representation of money: no IEEE-754 anywhere, nothing to
 * drift, and `0.1 + 0.2` is simply not an operation that occurs. The
 * conversion from Prisma's `Decimal` happens once, at the loader boundary,
 * through `minorFromAmount` — which parses the decimal STRING digit by digit
 * and never goes near `parseFloat`.
 */

/** The smallest unit of the currency: paise for INR, fils for AED. */
const MINOR_PER_MAJOR = 100;

export type StudentCancellationPolicy = {
  /**
   * Cancel at least this many hours ahead and nothing is charged.
   *
   * A rolling window rather than a clock-time deadline, because "by 6pm the
   * day before" quietly gives twelve hours' notice to a morning class and
   * thirty to an evening one.
   */
  freeHours: number;
  /** Percentage of the class's value charged inside the window, 0-100. */
  lateFeePercent: number;
  /**
   * What this class is worth, in minor units. An integer.
   *
   * Carried on the policy rather than passed separately so a caller cannot
   * quote against one value and charge against another — the same failure as
   * the one this module exists to stop, one level up.
   */
  sessionValueMinor: number;
  /** ISO 4217. Used for the label only; no conversion happens here. */
  currency: string;
  /**
   * Does a late cancellation also consume the session from the package?
   *
   * Separate from the fee because they are two different penalties, and
   * applying both when the business meant one is the kind of thing a parent
   * writes a review about.
   */
  consumesSession: boolean;
};

/** Which side of the notice period the request landed on. */
export type CancellationWindow = "free" | "late" | "started";

/** Cancelling drops the class; rescheduling moves it. The fee rule differs. */
export type CancellationAction = "cancel" | "reschedule";

export type CancellationOutcome = {
  /** The charge, in minor units. Integer, and `0` when waived. */
  feeMinor: number;
  /** True when nothing is charged. Always `feeMinor === 0`. */
  waived: boolean;
  /**
   * The sentence shown in the confirm dialog.
   *
   * It always names the amount in `feeMinor`, so the two cannot drift.
   */
  reason: string;
  /**
   * `reason` without the amount: what is stored on the session. Staff without
   * money access read that note, and the amount (half the class value at a 50%
   * fee) is in `cancellationFee` already.
   */
  note: string;
  window: CancellationWindow;
  /** `₹0.00`, `AED 125.00` — formatted from `feeMinor`, in this same call. */
  feeLabel: string;
  /** Whether the session comes off the package. */
  consumesSession: boolean;
  /** Hours of notice given. Negative once the class has started. */
  hoursBefore: number;
  action: CancellationAction;
  currency: string;
};

export class CancellationPolicyError extends Error {}

/**
 * Is this policy usable?
 *
 * Validated rather than trusted, because it comes from an admin settings
 * form. A `lateFeePercent` of 250 would charge a family two and a half times
 * what the class cost, and the first person to find out would be the family.
 */
export function policyProblem(policy: StudentCancellationPolicy): string | null {
  if (!Number.isFinite(policy.freeHours) || policy.freeHours < 0 || policy.freeHours > 720) {
    return "The notice period is a number of hours between 0 and 720 (30 days).";
  }
  if (
    !Number.isFinite(policy.lateFeePercent) ||
    policy.lateFeePercent < 0 ||
    policy.lateFeePercent > 100
  ) {
    return "The late cancellation fee is a percentage between 0 and 100.";
  }
  if (!Number.isSafeInteger(policy.sessionValueMinor) || policy.sessionValueMinor < 0) {
    return "The session value is a whole number of minor units and cannot be negative.";
  }
  return null;
}

/**
 * A decimal amount string to an exact integer of minor units.
 *
 * The one conversion from Prisma's `Decimal.toString()`, done on the digits.
 * `parseFloat("1500.07")` is a float the instant it exists and there is no
 * recovering the lost precision afterwards, so it never happens: the string is
 * split on the point and the two halves are combined with integer arithmetic.
 *
 * Throws rather than guessing. A value this cannot read — an exponent, a
 * currency symbol, an empty string from a failed fetch — must not become a
 * plausible-looking number, because the number it becomes is what gets
 * charged. An error surfaces as "we could not price this cancellation",
 * which is recoverable; a wrong fee is not.
 */
export function minorFromAmount(amount: string): number {
  const match = /^\s*(-?)(\d+)(?:\.(\d+))?\s*$/.exec(amount);
  if (!match) {
    throw new CancellationPolicyError(`Not a plain decimal amount: ${JSON.stringify(amount)}`);
  }

  const [, sign, whole, fraction = ""] = match;

  // Padded to exactly two digits, then any further digits are rounded in,
  // half away from zero — the same ROUND_HALF_UP the ledger uses, so a value
  // that passes through both lands on the same paisa.
  const padded = fraction.padEnd(3, "0");
  const minor = Number(whole) * MINOR_PER_MAJOR + Number(padded.slice(0, 2));
  const carry = Number(padded[2]) >= 5 ? 1 : 0;
  const total = minor + carry;

  if (!Number.isSafeInteger(total)) {
    throw new CancellationPolicyError(`Amount is too large to hold exactly: ${amount}`);
  }
  return sign === "-" ? -total : total;
}

/**
 * Minor units to something a person reads.
 *
 * `Intl.NumberFormat` cannot take an integer of paise, so the value is split
 * into major and minor parts with integer division and joined as a string.
 * This is the last step before display and the only place a money value stops
 * being exact arithmetic — after `feeMinor` has already been decided.
 */
export function formatMinor(minor: number, currency: string): string {
  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const major = Math.floor(absolute / MINOR_PER_MAJOR);
  const rest = absolute % MINOR_PER_MAJOR;

  const symbol = currency === "INR" ? "₹" : `${currency} `;
  const grouped = major.toLocaleString("en-IN");

  return `${negative ? "-" : ""}${symbol}${grouped}.${String(rest).padStart(2, "0")}`;
}

/** `percent` of `minor`, as an integer. Half-up at the half-paisa. */
function percentOfMinor(minor: number, percent: number): number {
  // Both operands are integers, so the product is exact; the division by 100
  // is the only float step and its error is ~1e-11 relative, which cannot
  // reach the 0.5 needed to move the rounding.
  return Math.round((minor * percent) / 100);
}

/**
 * Price one cancellation or reschedule.
 *
 * `now` is a parameter, not `Date.now()`. The dialog opening at 14:59:59 and
 * the button being pressed at 15:00:01 must not produce two different fees
 * because a clock ticked across the window edge in between — so the caller
 * captures one instant, shows the quote, and sends that same instant back with
 * the confirmation.
 */
export function cancellationOutcome(input: {
  /** When the class starts. A UTC instant; the window is a duration, so no
   * zone is involved and none is assumed. */
  startsAt: Date | number;
  now: Date | number;
  policy: StudentCancellationPolicy;
  /** Defaults to `cancel`, the destructive one. */
  action?: CancellationAction;
}): CancellationOutcome {
  const problem = policyProblem(input.policy);
  if (problem) {
    // Refusing beats charging. A misconfigured policy that silently falls back
    // to a default is how a family gets billed under terms nobody agreed.
    throw new CancellationPolicyError(problem);
  }

  const { policy } = input;
  const action: CancellationAction = input.action ?? "cancel";
  const startsAt = input.startsAt instanceof Date ? input.startsAt.getTime() : input.startsAt;
  const now = input.now instanceof Date ? input.now.getTime() : input.now;

  if (!Number.isFinite(startsAt) || !Number.isFinite(now)) {
    throw new CancellationPolicyError("The class time or the current time is not a valid instant.");
  }

  const hoursBefore = (startsAt - now) / 3_600_000;
  const noun = action === "reschedule" ? "Moving this class" : "Cancelling this class";

  /**
   * `>=`, not `>`.
   *
   * Exactly at the edge is free. A student who cancels at precisely 24 hours
   * is inside the notice period they were promised, and a boundary that
   * charges them reads as a trick — which is the one thing a fee rule cannot
   * afford to look like.
   */
  if (hoursBefore >= policy.freeHours) {
    const feeMinor = 0;
    const why =
      `${noun} now is free: you are giving ${Math.floor(hoursBefore)} hours' notice, ` +
      `and anything over ${policy.freeHours} hours costs nothing.`;
    return {
      feeMinor,
      waived: true,
      window: "free",
      feeLabel: formatMinor(feeMinor, policy.currency),
      consumesSession: false,
      hoursBefore,
      action,
      currency: policy.currency,
      reason: `${why} You will be charged ${formatMinor(feeMinor, policy.currency)} and the session stays on your package.`,
      note: `${why} Nothing is charged and the session stays on your package.`,
    };
  }

  const feeMinor = percentOfMinor(policy.sessionValueMinor, policy.lateFeePercent);
  const started = hoursBefore < 0;
  const label = formatMinor(feeMinor, policy.currency);
  const charge = started
    ? `This class has already started, so ${noun.toLowerCase()} is charged at ` +
      `${policy.lateFeePercent}% of its value`
    : `${noun} now is inside the ${policy.freeHours}-hour notice period — ` +
      `you are giving ${Math.max(0, Math.floor(hoursBefore))} hours. ` +
      `You will be charged ${policy.lateFeePercent}% of the class value`;

  return {
    feeMinor,
    waived: feeMinor === 0,
    window: started ? "started" : "late",
    feeLabel: label,
    // A zero fee never takes the session as well: if the business has set the
    // late fee to 0 it has decided late cancellations are free, and quietly
    // consuming the session instead would be the same charge by another name.
    consumesSession: feeMinor === 0 ? false : policy.consumesSession,
    hoursBefore,
    action,
    currency: policy.currency,
    reason: `${charge}: ${label}.`,
    note: `${charge}.`,
  };
}
