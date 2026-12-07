import {
  add,
  multiply,
  ROUNDING,
  subtract,
  toMoney,
  type Money,
} from "@/lib/money/decimal";
import { remainingSessions } from "@/lib/packages/balance";
import { CURRENCIES, minorUnitFactor } from "@/lib/payment-options";
import { inZone } from "@/lib/sessions/timezone";

/**
 * What a student is about to pay, and what they can get back.
 *
 * Pure, and deliberately so: no `server-only`, no Prisma, no gateway. S5 puts
 * Razorpay checkout *inside* the dashboard, so the figure a student reads in
 * the browser and the figure the server hands the gateway are produced by the
 * same call — not by a server sum and a client re-derivation that drift apart
 * the first time somebody adds a discount to one and not the other.
 *
 * ## Money is never a float here
 *
 * Every amount is a `Prisma.Decimal` from `src/lib/money/decimal`, and the one
 * conversion to a `number` is the integer of minor units the gateway's JSON
 * demands. In IEEE-754 a price of 999.99 held as a float is
 * 999.9899999999999, and `(1.005).toFixed(2)` is "1.00" rather than "1.01" —
 * so a quote built on floats can charge a paisa less than the invoice it
 * printed, and nothing notices until somebody reconciles a settlement file.
 *
 * ## The rounding rule, stated
 *
 * **Half-up, once, to the currency's own scale, at the very end.** Half-up
 * because that is what every Indian invoice, bank statement and tax return
 * does, and a quote that rounds differently from the paperwork describing it
 * needs explaining every quarter; `ROUNDING` is imported rather than restated
 * so the mode has one home. Once, because rounding a subtotal and then
 * rounding the discounted total can differ from rounding the discounted
 * subtotal by a paisa per line. To the currency's scale, not always two
 * places, because there is no half-yen and no tenth of a fils — and a yen
 * total carrying two decimals is a total that cannot be charged.
 *
 * The only thing that makes "round once" literally true is the rate check in
 * `assertRate`: a rate with more decimals than its currency has cannot be
 * stored (`ratePerSession` is `@db.Decimal(12, 2)`) and cannot be charged, so
 * it is refused at the boundary instead of being quietly rounded on the way
 * in. With that refused, `rate x sessions` is exact and the final round is the
 * only one that can move a figure.
 */

/** Everything here refuses rather than coerces. One class, so callers can catch it. */
export class CheckoutError extends Error {}

/**
 * Sanity ceilings, not gateway limits.
 *
 * `MAX_AMOUNT_MAJOR` matches the cap already enforced by the public checkout
 * route (`src/app/api/payment/route.ts`), because a quote the gateway would
 * refuse is worse than a quote refused here: the student has already pressed
 * Pay. `MAX_SESSIONS` exists because a tuition package of two hundred-plus
 * sessions is a typed digit, not a sale, and the way that typo surfaces
 * otherwise is a six-figure order.
 */
export const MAX_AMOUNT_MAJOR = 10_000_000;
export const MAX_SESSIONS = 200;

/* -------------------------------------------------------------------------- */
/* Currency                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * How many decimal places this currency actually has.
 *
 * Derived from `minorUnitFactor` rather than kept as a second table, so adding
 * a currency to `payment-options` is enough and the two can never disagree
 * about whether a currency has decimals.
 */
function currencyScale(currency: string): number {
  return Math.round(Math.log10(minorUnitFactor(currency)));
}

function assertCurrency(currency: unknown): string {
  if (typeof currency !== "string" || !CURRENCIES.includes(currency)) {
    throw new CheckoutError(
      `${String(currency)} is not a currency this checkout can take. Choose one of the supported currencies.`,
    );
  }
  return currency;
}

/** The single rounding. Half-up, to the currency's own scale. */
function roundToCurrency(value: Money, currency: string): Money {
  return value.toDecimalPlaces(currencyScale(currency), ROUNDING);
}

/** The exact figure as a string. Never re-parsed; this is what is displayed and stored. */
function exact(value: Money, currency: string): string {
  return roundToCurrency(value, currency).toFixed(currencyScale(currency));
}

/**
 * For the sentence a student reads. The last step before display, after the
 * value is already rounded exactly — which is why `Number` is tolerable here
 * and nowhere else in this file.
 *
 * Not `formatMoney` from `src/lib/money/decimal`: that one is fixed at two
 * decimals, so a three-decimal currency would print 1.235 as "1.24" while the
 * stored amount said 1.235. A reason string that disagrees with the amount it
 * is explaining is the exact failure this module exists to prevent.
 */
function formatAmount(value: Money, currency: string): string {
  const scale = currencyScale(currency);
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    currencyDisplay: "code",
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
  }).format(Number(exact(value, currency)));
}

/**
 * The gateway wants the smallest unit as an integer, so exactly one conversion
 * out of Decimal is unavoidable — and it happens here, at the wire.
 *
 * It is a conversion, not arithmetic: the amount has already been rounded to
 * the currency's scale, so multiplying by the factor yields a whole number,
 * `toFixed(0)` is therefore an exact integer string, and `Number` on an
 * integer string below 2^53 is lossless. The safe-integer check is what stops
 * a malformed amount reaching Razorpay as something it would happily charge.
 *
 * ponytail: this is `toMinorUnits` from `src/app/admin/_lib/payments.ts`
 * restated, because that module opens with `import "server-only"` and this one
 * has to run in the browser. The two should collapse into one export in
 * `src/lib/money/decimal.ts` — which this phase does not own.
 */
function toMinorUnits(amount: Money, currency: string): number {
  const minor = roundToCurrency(amount, currency).times(minorUnitFactor(currency));
  const asInteger = Number(minor.toFixed(0));
  if (!Number.isSafeInteger(asInteger) || asInteger < 0) {
    throw new CheckoutError(
      `${exact(amount, currency)} ${currency} is not an amount that can be sent to the gateway.`,
    );
  }
  return asInteger;
}

/* -------------------------------------------------------------------------- */
/* Quote                                                                      */
/* -------------------------------------------------------------------------- */

export type Discount = {
  kind: "percent" | "flat";
  /** A percentage (0 < v <= 100) or an amount in major units. Decimal-safe as a string. */
  value: Money | number | string;
  /** Shown to the student on the quote line. */
  label: string;
};

export type AppliedDiscount = {
  kind: "percent" | "flat";
  label: string;
  /** What this line took off, exact, at the currency's scale. */
  amount: string;
};

export type PackageQuote = {
  currency: string;
  sessions: number;
  /** Exact, at the currency's scale. Sessions x rate, before any discount. */
  subtotal: string;
  /** Exact. The sum of `applied`. */
  discount: string;
  /** Exact. What the student pays — the same number as `amountMinor`. */
  total: string;
  /**
   * What the gateway is handed: an integer in the currency's smallest unit
   * (paise for INR). An integer, never a float, because this is the number
   * that becomes a charge.
   */
  amountMinor: number;
  applied: AppliedDiscount[];
};

export type PackageQuoteInput = {
  sessions: number;
  /** The `@db.Decimal(12, 2)` column, or the string a loader converted it to. */
  ratePerSession: Money | number | string;
  discounts?: readonly Discount[];
  currency: string;
};

function assertSessions(sessions: unknown): number {
  if (typeof sessions !== "number" || !Number.isFinite(sessions)) {
    throw new CheckoutError(`A session count has to be a finite number, not ${String(sessions)}.`);
  }
  if (!Number.isInteger(sessions)) {
    throw new CheckoutError(`A package is sold in whole sessions, so ${sessions} is not a session count.`);
  }
  // Refused, not clamped to zero: a negative count is a bug in whatever built
  // the form, and a quote of 0.00 would hide it behind a free package.
  if (sessions < 1) {
    throw new CheckoutError(`A package needs at least one session, not ${sessions}.`);
  }
  if (sessions > MAX_SESSIONS) {
    throw new CheckoutError(
      `${sessions} sessions is beyond the ${MAX_SESSIONS}-session limit. Split it into more than one package.`,
    );
  }
  return sessions;
}

/**
 * The rate, or a refusal.
 *
 * `toMoney` is the gate that stops NaN and Infinity — `new Decimal(NaN)` is a
 * perfectly valid object that poisons every sum it touches, and a non-finite
 * rate would otherwise travel all the way to a total of "NaN" on a Pay button.
 */
function assertRate(rate: unknown, currency: string): Money {
  let value: Money;
  try {
    value = toMoney(rate);
  } catch {
    throw new CheckoutError(`${String(rate)} is not a rate per session.`);
  }
  // Zero is refused rather than treated as free: every free package seen so
  // far has been an unset field, and quoting 0.00 for one teaches a student
  // the lessons cost nothing.
  if (value.isZero() || value.isNegative()) {
    throw new CheckoutError(`A rate per session has to be more than zero, not ${value.toString()}.`);
  }
  const scale = currencyScale(currency);
  if (value.decimalPlaces() > scale) {
    throw new CheckoutError(
      scale === 0
        ? `${currency} has no subunit, so ${value.toString()} is not a rate that can be charged.`
        : `${currency} is charged to ${scale} decimal places, so ${value.toString()} is not a rate that can be charged.`,
    );
  }
  return value;
}

/**
 * What one discount line takes off.
 *
 * Every line is taken off the SUBTOTAL, never off the running total, so the
 * order the discounts arrive in cannot change the price: two 10% offers come
 * to 20%, not 19%. Compounding would make the same two codes quote two
 * different totals depending on which the form listed first.
 *
 * Nothing is rounded here. The lines are summed at full Decimal precision and
 * the total is rounded once, at the end.
 */
function discountAmount(discount: Discount, subtotal: Money, currency: string): Money {
  let value: Money;
  try {
    value = toMoney(discount.value);
  } catch {
    throw new CheckoutError(`"${discount.label}" is not a discount: ${String(discount.value)}.`);
  }
  if (value.isNegative()) {
    throw new CheckoutError(`"${discount.label}" is a negative discount, which would be a surcharge.`);
  }

  if (discount.kind === "percent") {
    if (value.greaterThan(100)) {
      throw new CheckoutError(`"${discount.label}" is ${value.toString()}%, which is more than the whole price.`);
    }
    // times() first, then shift the exponent: dividing by a power of ten is
    // exact in Decimal, so this is the full-precision share, unrounded.
    return subtotal.times(value).dividedBy(100);
  }

  if (discount.kind === "flat") {
    if (value.decimalPlaces() > currencyScale(currency)) {
      throw new CheckoutError(
        `"${discount.label}" is ${value.toString()} ${currency}, which is finer than ${currency} can be charged.`,
      );
    }
    return value;
  }

  throw new CheckoutError(`"${discount.label}" has an unknown discount kind: ${String(discount.kind)}.`);
}

/**
 * Sessions x rate, in Decimal and unrounded.
 *
 * Not `packageValue` from `src/lib/packages/balance`, which is otherwise
 * exactly this: its `round()` is fixed at two decimal places, which is both a
 * second rounding and plain wrong for a three-decimal currency — it turned a
 * 10.001 KWD rate into 10.00 before the discount was even applied.
 *
 * `multiply` and not `rate * sessions`, because the float product is exact
 * *usually*, and "usually" is the problem: at 1,250.10 for three sessions
 * IEEE-754 gives 3750.2999999999997.
 */
function sessionsValue(rate: Money, sessions: number): Money {
  return multiply(rate, sessions);
}

/** What a package costs, down to the integer of paise the gateway is handed. */
export function packageQuote(input: PackageQuoteInput): PackageQuote {
  const currency = assertCurrency(input.currency);
  const sessions = assertSessions(input.sessions);
  const rate = assertRate(input.ratePerSession, currency);

  const subtotal = sessionsValue(rate, sessions);

  const discounts = input.discounts ?? [];
  const amounts = discounts.map((discount) => discountAmount(discount, subtotal, currency));
  const discount = add(...amounts);

  // Refused, not clamped. A discount set worth more than the package is a data
  // error, and clamping it to the subtotal would quote a free package and hide
  // the broken offer that caused it. Exactly 100% is allowed — a full
  // scholarship is real — and surfaces as `amountMinor: 0`, which
  // `razorpayOrderInput` then refuses to send, because there is nothing to pay.
  if (discount.greaterThan(subtotal)) {
    throw new CheckoutError(
      `The discounts come to ${formatAmount(discount, currency)} on a package of ${formatAmount(subtotal, currency)}.`,
    );
  }

  const total = subtract(subtotal, discount);

  if (roundToCurrency(total, currency).greaterThan(MAX_AMOUNT_MAJOR)) {
    throw new CheckoutError(
      `${formatAmount(total, currency)} is above the ${MAX_AMOUNT_MAJOR} per-order limit. Take it in more than one payment.`,
    );
  }

  return {
    currency,
    sessions,
    subtotal: exact(subtotal, currency),
    discount: exact(discount, currency),
    total: exact(total, currency),
    amountMinor: toMinorUnits(total, currency),
    applied: discounts.map((item, index) => ({
      kind: item.kind,
      label: item.label,
      amount: exact(amounts[index], currency),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Refunds                                                                    */
/* -------------------------------------------------------------------------- */

export type RefundablePackage = {
  sessionsTotal: number;
  sessionsUsed: number;
  ratePerSession: Money | number | string;
  currency: string;
  /** active | exhausted | expired | cancelled | transferred */
  status: string;
  /** When the package was bought. The refund window counts from this day. */
  startsAt: Date;
};

export type RefundPolicy = {
  /** Calendar days from purchase in which a refund may be asked for. `null` = no deadline. */
  windowDays: number | null;
  /** Kept as an administration charge, 0-100. */
  retainedPercent: number;
  /** Unused sessions that are still not refundable — the committed minimum. */
  nonRefundableSessions: number;
  /**
   * The zone the deadline is judged in. Defaults to the viewer's own, never to
   * a hardcoded IST: students in Dubai and Riyadh are a live segment, and a
   * deadline judged in the wrong zone closes a day early for half of them.
   */
  timeZone?: string;
};

export type RefundEligibility = {
  eligible: boolean;
  /** Sessions bought and not taught. */
  unusedSessions: number;
  /** Of those, the ones the policy will actually pay back. */
  refundableSessions: number;
  currency: string;
  /** Exact, at the currency's scale. "0.00" when nothing is refundable. */
  amount: string;
  /** The same figure as an integer of minor units, ready for a gateway refund. */
  amountMinor: number;
  /**
   * The sentence the student reads BEFORE submitting, and the reason stored on
   * the `Refund` row. One string from the same call that produced `amount`, so
   * the quoted refund and the computed refund cannot be two different numbers.
   */
  reason: string;
  /** The last civil date a request is accepted, in the judged zone. `null` = no deadline. */
  deadline: string | null;
};

/** Package states that are closed to a refund request, and the sentence for each. */
const CLOSED_STATUS: Record<string, string> = {
  cancelled: "This package has already been cancelled, so a refund request belongs with the cancellation that closed it.",
  transferred: "The sessions on this package moved to a replacement package, so any refund is raised against that one.",
  expired: "This package has expired. Message IBGram — an expired package is reviewed by hand rather than refunded automatically.",
};

function asDate(now: number | Date): Date {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new CheckoutError(`${String(now)} is not a point in time.`);
  return date;
}

/**
 * Whole days between two civil dates.
 *
 * Civil dates, not instants, and that is the point. Counting a refund window
 * as `days * 86_400_000` milliseconds is off by an hour across every DST
 * transition, which flips a boundary case: a package bought the day before
 * the clocks change reads as 6.96 days old on day seven and the window closes
 * a day early. A `YYYY-MM-DD` difference has no offset to get wrong — midnight
 * UTC on a date-only value is exact in both directions.
 */
function civilDaysBetween(from: string, to: string): number {
  const parse = (value: string): number => {
    const [year, month, day] = value.split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

function addCivilDays(from: string, days: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

/**
 * How much of a package is refundable, and why.
 *
 * **The unused-session rule.** Only sessions bought and not taught are
 * refundable. A delivered session has been paid out to a tutor and cannot be
 * un-taught, so the refundable base is `sessionsTotal - sessionsUsed` —
 * clamped at zero through `remainingSessions`, because a correction can leave
 * `sessionsUsed` above `sessionsTotal` and a negative base would quote a
 * student money the business does not owe.
 *
 * Deliberately does NOT read `expiresAt`. An unswept package whose expiry has
 * passed is still `active`, and whether its unused sessions are refundable is
 * a policy question nobody has answered; guessing it here would put a number
 * in front of a parent that no one has agreed to pay. The swept `expired`
 * status is handled above, by routing it to a human.
 */
export function refundEligibility(input: {
  package: RefundablePackage;
  now: number | Date;
  policy: RefundPolicy;
}): RefundEligibility {
  const { package: pkg, policy } = input;
  const currency = assertCurrency(pkg.currency);
  const rate = assertRate(pkg.ratePerSession, currency);
  const now = asDate(input.now);

  if (!Number.isInteger(policy.nonRefundableSessions) || policy.nonRefundableSessions < 0) {
    throw new CheckoutError(
      `A refund policy holds a whole, non-negative number of sessions back, not ${policy.nonRefundableSessions}.`,
    );
  }
  const retained = toMoney(policy.retainedPercent);
  if (retained.isNegative() || retained.greaterThan(100)) {
    throw new CheckoutError(`A retained percentage is between 0 and 100, not ${policy.retainedPercent}.`);
  }
  if (policy.windowDays !== null && (!Number.isInteger(policy.windowDays) || policy.windowDays < 0)) {
    throw new CheckoutError(`A refund window is a whole number of days or null, not ${policy.windowDays}.`);
  }

  const zone = policy.timeZone;
  const boughtOn = inZone(pkg.startsAt, zone).date;
  const deadline = policy.windowDays === null ? null : addCivilDays(boughtOn, policy.windowDays);

  const unusedSessions = remainingSessions(pkg);
  const refundableSessions = Math.max(0, unusedSessions - policy.nonRefundableSessions);

  const no = (reason: string): RefundEligibility => ({
    eligible: false,
    unusedSessions,
    refundableSessions: 0,
    currency,
    amount: exact(toMoney(0), currency),
    amountMinor: 0,
    reason,
    deadline,
  });

  const closed = CLOSED_STATUS[pkg.status];
  if (closed) return no(closed);

  // The window is checked before the sessions: when it has closed, that is the
  // operative reason, and telling a student how much they would have got back
  // is worse than telling them it is too late.
  if (deadline !== null) {
    const elapsed = civilDaysBetween(boughtOn, inZone(now, zone).date);
    // `>` not `>=`: a window of 7 days includes day 7 in full. Closing it at
    // `elapsed >= 7` would give six days to a student told they had seven.
    if (elapsed > policy.windowDays!) {
      return no(
        `The ${policy.windowDays}-day refund window on this package closed on ${deadline}. Message IBGram if you think there are grounds to look at it again.`,
      );
    }
  }

  if (unusedSessions === 0) {
    return no("Every session on this package has been taught, so there is nothing left to refund.");
  }

  const plural = (count: number): string => (count === 1 ? "" : "s");

  if (refundableSessions === 0) {
    return no(
      `${unusedSessions} session${plural(unusedSessions)} are unused, but the package terms hold the first ${policy.nonRefundableSessions} back as non-refundable, so there is nothing to refund.`,
    );
  }

  const gross = sessionsValue(rate, refundableSessions);
  // Unrounded: the charge is taken off at full precision and the result is
  // rounded once, below.
  const charge = gross.times(retained).dividedBy(100);
  const refund = subtract(gross, charge);
  const amountMinor = toMinorUnits(refund, currency);

  const sentences = [`${unusedSessions} of your ${pkg.sessionsTotal} sessions ${unusedSessions === 1 ? "is" : "are"} unused.`];
  if (policy.nonRefundableSessions > 0) {
    sentences.push(
      `The package terms hold ${policy.nonRefundableSessions} unused session${plural(policy.nonRefundableSessions)} back as non-refundable, leaving ${refundableSessions}.`,
    );
  }
  sentences.push(
    `At ${formatAmount(rate, currency)} a session that is ${formatAmount(gross, currency)}.`,
  );
  if (!retained.isZero()) {
    sentences.push(
      `Less a ${retained.toString()}% administration charge of ${formatAmount(charge, currency)}.`,
    );
  }
  sentences.push(`${formatAmount(refund, currency)} is refundable.`);

  return {
    // A refund of nothing is not a refund: a 100% administration charge, or a
    // rounding that lands on zero, must not open a request for 0.00 that an
    // operator then has to decline.
    eligible: amountMinor > 0,
    unusedSessions,
    refundableSessions,
    currency,
    amount: exact(refund, currency),
    amountMinor,
    reason: sentences.join(" "),
    deadline,
  };
}

/* -------------------------------------------------------------------------- */
/* Razorpay                                                                   */
/* -------------------------------------------------------------------------- */

/** The beneficiary: whose lessons these are, whoever pays for them. */
export type CheckoutStudent = {
  id: string;
  name: string;
  email: string;
  /** E.164, as `+919876543210`. Optional — Razorpay prefills it when present. */
  phone?: string | null;
  /**
   * The receipt reference, supplied by the caller.
   *
   * Not generated here: a receipt built from `Date.now()` and a random suffix
   * would be a different string on every render, which makes the function
   * untestable and makes a retry look like a second order. The caller owns the
   * reference because the caller owns the idempotency.
   */
  receipt: string;
  /** Goes on the order's notes, so the Razorpay dashboard says what was bought. */
  subject?: string | null;
};

/**
 * The object handed to Razorpay's `POST /v1/orders`.
 *
 * Shaped only. Nothing here calls the gateway or imports its SDK, which is
 * what keeps the quote testable and keeps this module safe to import into a
 * client component.
 */
export type RazorpayOrderInput = {
  /** Minor units, integer. Razorpay rejects anything else. */
  amount: number;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
};

/**
 * Who is at the card, when that is not the student — a parent paying for a
 * child (§S5: "parent's card, student's package, one receipt").
 *
 * The order's customer fields are the payer's, because the payer is who the
 * bank statement and the receipt belong to. `student_id` stays the student's,
 * because that is whose lessons fulfilment writes. One object doing both jobs
 * is how a parent's payment used to land the package on the parent.
 */
export type CheckoutPayer = {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
};

/** Razorpay's documented ceiling on `receipt`. Longer and the order is rejected. */
const RECEIPT_MAX = 40;

export function razorpayOrderInput(
  quote: PackageQuote,
  student: CheckoutStudent,
  payer?: CheckoutPayer | null,
): RazorpayOrderInput {
  // Refused, never truncated. Two long references cut to 40 characters can
  // become the same string, and then two separate purchases share one receipt
  // in the dashboard — the reference exists precisely to tell them apart.
  const receipt = student.receipt?.trim();
  if (!receipt) throw new CheckoutError("An order needs a receipt reference.");
  if (receipt.length > RECEIPT_MAX) {
    throw new CheckoutError(
      `The receipt reference "${receipt}" is ${receipt.length} characters; Razorpay takes ${RECEIPT_MAX}.`,
    );
  }

  if (!Number.isSafeInteger(quote.amountMinor)) {
    throw new CheckoutError(`${String(quote.amountMinor)} is not an amount in minor units.`);
  }
  // Zero reaches here from a fully discounted quote, which is a valid quote and
  // not a valid order: Razorpay refuses an amount of 0, so there is nothing to
  // check out and the caller should mark the package paid instead.
  if (quote.amountMinor <= 0) {
    throw new CheckoutError("There is nothing to pay on this quote, so there is no order to create.");
  }
  assertCurrency(quote.currency);

  // A payer who IS the student is the student paying, and is written as no
  // payer at all: `payerUserId` null is the schema's "the student paid", and a
  // row naming somebody as their own payer is a second way to say it that
  // every reader would have to know about.
  const other = payer && payer.id !== student.id ? payer : null;
  const customer = other ?? student;

  const notes: Record<string, string> = {
    student_id: student.id,
    customer_name: customer.name,
    customer_email: customer.email,
    sessions: String(quote.sessions),
  };
  if (customer.phone) notes.customer_phone = customer.phone;
  if (other) {
    notes.payer_id = other.id;
    notes.paid_for = student.name;
  }
  if (student.subject) notes.subject = student.subject;
  // Only when it bit: a "0.00" discount note on every order is noise an
  // operator learns to skip past, and then misses the one that matters.
  if (quote.applied.length > 0) {
    notes.discount = `${quote.discount} (${quote.applied.map((item) => item.label).join(", ")})`;
  }

  return {
    amount: quote.amountMinor,
    currency: quote.currency,
    receipt,
    notes,
  };
}
