import { type Money, multiply, round, toMoney, zero } from "@/lib/money/decimal";

/**
 * What cancelling a class costs.
 *
 * Pure, and `Decimal` throughout. Two separate reasons, both load-bearing:
 *
 * 1. **It is money.** In IEEE-754, `0.1 + 0.2` is `0.30000000000000004`. A fee
 *    computed in floating point drifts from the fee charged, and the first
 *    person to notice is a parent reading a statement.
 * 2. **The quoted figure and the charged figure must be the same number.** The
 *    plan's own test says so: "the figure shown matches the figure charged".
 *    That can only be guaranteed if one function produces both — so the
 *    dialog, the confirmation email and the ledger entry all call this, and
 *    nothing recomputes a fee of its own.
 */

export type CancellationPolicy = {
  /**
   * Cancel at least this many hours before the class and nothing is charged.
   *
   * A window, not a fixed deadline: "24 hours before" is fair whatever time
   * the class is at, and a clock-time cutoff would punish an evening class.
   */
  freeHours: number;
  /** Percentage of the session's value charged inside the window, 0-100. */
  lateFeePercent: number;
  /** Percentage charged when nobody turns up and nobody cancelled. */
  noShowFeePercent: number;
  /**
   * Does a late cancellation consume the session from the package?
   *
   * Separate from the fee, because they are different punishments and a
   * business may want one without the other. Charging a fee AND taking the
   * session is double, and doing it by accident is the kind of thing that
   * reaches a review site.
   */
  consumesSession: boolean;
};

/**
 * The default policy.
 *
 * Stated here, once. Scattering "24" and "50" through the dialog, the email
 * and the ledger is how the three drift into quoting different numbers for
 * the same cancellation.
 */
export const DEFAULT_POLICY: CancellationPolicy = {
  freeHours: 24,
  lateFeePercent: 50,
  noShowFeePercent: 100,
  consumesSession: true,
};

export type CancellationReason = "student" | "tutor" | "operations" | "no-show";

export type CancellationQuote = {
  /** The fee, in the session's own currency. Always a Decimal. */
  fee: Money;
  /** Whether the session is deducted from the package. */
  consumesSession: boolean;
  /** Hours between now and the class. Negative once it has started. */
  hoursBefore: number;
  /** True when the cancellation is inside the free window. */
  waived: boolean;
  /** A sentence an operator or a parent can read. */
  explanation: string;
};

/**
 * Quote a cancellation.
 *
 * `now` is a parameter rather than `new Date()` so the quote is reproducible:
 * the figure shown at 14:59 and the figure charged at 15:01 must not differ
 * because a clock ticked between the dialog opening and the button being
 * pressed. The caller passes one instant and uses it for both.
 */
export function quoteCancellation(input: {
  scheduledAt: Date;
  sessionValue: Money | string | number;
  now: Date;
  reason: CancellationReason;
  policy?: CancellationPolicy;
}): CancellationQuote {
  const policy = input.policy ?? DEFAULT_POLICY;
  const value = toMoney(input.sessionValue);

  const hoursBefore = (input.scheduledAt.getTime() - input.now.getTime()) / 3_600_000;

  /**
   * A tutor cancelling never costs the family anything.
   *
   * Checked before the window, because the window is about how much notice the
   * FAMILY gave. Charging a parent because the tutor pulled out two hours
   * before would be indefensible, and a policy table that could express it is
   * a policy table somebody will eventually misconfigure.
   */
  if (input.reason === "tutor" || input.reason === "operations") {
    return {
      fee: zero(),
      consumesSession: false,
      hoursBefore,
      waived: true,
      explanation:
        input.reason === "tutor"
          ? "Cancelled by the tutor, so there is no charge and the session is not used."
          : "Cancelled by IB Gram, so there is no charge and the session is not used.",
    };
  }

  if (input.reason === "no-show") {
    const fee = round(multiply(value, toMoney(policy.noShowFeePercent).dividedBy(100)));
    // A class worth nothing (a free demo) says so, rather than quoting a
    // percentage of nothing at a family who is being charged 0.00.
    if (fee.isZero()) {
      return {
        fee,
        consumesSession: true,
        hoursBefore,
        waived: true,
        explanation: "Nobody joined. This class carries no charge, so nothing is charged.",
      };
    }
    return {
      fee,
      consumesSession: true,
      hoursBefore,
      waived: false,
      explanation: `Nobody joined and the class was not cancelled, so ${policy.noShowFeePercent}% is charged and the session is used.`,
    };
  }

  // `>=` so cancelling at exactly the window is free. A boundary that charges
  // somebody who cancelled precisely 24 hours ahead reads as a trick.
  if (hoursBefore >= policy.freeHours) {
    return {
      fee: zero(),
      consumesSession: false,
      hoursBefore,
      waived: true,
      explanation: `Cancelled ${Math.floor(hoursBefore)} hours ahead, which is within the ${policy.freeHours}-hour notice period, so there is no charge.`,
    };
  }

  const fee = round(multiply(value, toMoney(policy.lateFeePercent).dividedBy(100)));

  if (fee.isZero()) {
    return {
      fee,
      consumesSession: policy.consumesSession,
      hoursBefore,
      waived: true,
      explanation: "This class carries no charge, so cancelling it costs nothing.",
    };
  }

  return {
    fee,
    consumesSession: policy.consumesSession,
    hoursBefore,
    waived: false,
    explanation:
      hoursBefore < 0
        ? `The class has already started, so ${policy.lateFeePercent}% is charged.`
        : `Cancelled ${Math.max(0, Math.floor(hoursBefore))} hours ahead, inside the ${policy.freeHours}-hour notice period, so ${policy.lateFeePercent}% is charged.`,
  };
}

/**
 * Is a policy usable?
 *
 * Validated rather than trusted because it will eventually be editable in the
 * settings surface, and a percentage above 100 would charge a family more than
 * the class cost.
 */
export function policyProblem(policy: CancellationPolicy): string | null {
  if (!Number.isFinite(policy.freeHours) || policy.freeHours < 0 || policy.freeHours > 720) {
    return "The notice period is a number of hours between 0 and 720 (30 days).";
  }
  for (const [label, value] of [
    ["late cancellation fee", policy.lateFeePercent],
    ["no-show fee", policy.noShowFeePercent],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      return `The ${label} is a percentage between 0 and 100.`;
    }
  }
  return null;
}
