/**
 * What a tutor actually sells, and for how long.
 *
 * ## The problem this replaces
 *
 * `/payment` said **"Enter any amount"**. A free-text box, on an education
 * site, next to a tutor's name. That is not a checkout — it is a donation
 * form, and it fails in three directions at once: a parent has no idea what
 * to type, the tutor has no idea what they were paid for, and nothing
 * downstream can say how many lessons were bought. `TuitionPackage` has
 * `sessionsTotal` and `ratePerSession`, and neither could be filled in from a
 * number somebody invented.
 *
 * So the price is derived, never typed: **this tutor's rate x this many
 * sessions**, valid for a stated number of days.
 *
 * ## Why plans rather than a session spinner
 *
 * A spinner makes the parent do arithmetic and makes every purchase a
 * different shape. Four named plans make the choice a comparison — which is
 * what a parent is actually doing — and they give the discount somewhere
 * honest to live: a longer commitment is cheaper per lesson, and the saving
 * is shown as a line on the quote rather than baked into a number.
 *
 * ## Validity is part of the price
 *
 * Every plan carries `validDays`, which becomes `TuitionPackage.expiresAt`.
 * Without it "12 sessions" has no meaning — a family that takes one lesson a
 * month for a year is a different product from one taking two a week, and the
 * tutor has to hold the slot either way. Stating it up front is also the only
 * honest way to expire a package later: an expiry a parent was never shown is
 * an expiry they will dispute, and they will be right.
 *
 * Pure, and tested. The money arithmetic itself is `packageQuote()` in
 * `src/lib/student/checkout.ts` — this module decides WHAT to quote, never
 * how to add up.
 */

import {
  CheckoutError,
  packageQuote,
  type Discount,
  type PackageQuote,
} from "@/lib/student/checkout";

export type PlanId = "demo" | "single" | "starter" | "standard" | "intensive";

export type Plan = {
  id: PlanId;
  name: string;
  /** One line a parent reads before the price. Never marketing. */
  summary: string;
  sessions: number;
  /** How long the sessions stay usable. Becomes `TuitionPackage.expiresAt`. */
  validDays: number;
  /** 0 for none. Applied as a percentage so it scales with the tutor's rate. */
  discountPercent: number;
  /** A free trial is not a purchase and must not reach a payment gateway. */
  free: boolean;
};

/**
 * The catalogue.
 *
 * Deliberately four and deliberately fixed. A per-tutor catalogue would mean
 * every tutor's page is a different shape, nothing is comparable, and the
 * discount ladder becomes a negotiation. The tutor sets their RATE; the
 * platform sets the shapes.
 *
 * The discount ladder is shallow on purpose — 5% and 10%. A 30% "intensive"
 * discount reads as a markup on the smaller plans, and it is: the per-lesson
 * price a parent should anchor on is the one they pay for four.
 */
export const PLANS: readonly Plan[] = [
  {
    id: "demo",
    name: "Free demo",
    summary: "One lesson, no card, no commitment. Meet the tutor first.",
    sessions: 1,
    // Short on purpose: a demo that can be taken in three months is not a
    // demo, it is an unclaimed obligation sitting on a tutor's calendar.
    validDays: 14,
    discountPercent: 0,
    free: true,
  },
  {
    // "Per class" on the profile. Same 45 days as `validDaysFor(1)`, so a
    // single class bought here and one typed into the custom field match.
    id: "single",
    name: "1 lesson",
    summary: "Pay for one class at a time.",
    sessions: 1,
    validDays: 45,
    discountPercent: 0,
    free: false,
  },
  {
    id: "starter",
    name: "4 lessons",
    summary: "A month of weekly lessons. The usual way to begin.",
    sessions: 4,
    validDays: 45,
    discountPercent: 0,
    free: false,
  },
  {
    id: "standard",
    name: "12 lessons",
    summary: "A term of weekly lessons, or six weeks at twice a week.",
    sessions: 12,
    validDays: 120,
    discountPercent: 5,
    free: false,
  },
  {
    id: "intensive",
    name: "24 lessons",
    summary: "A full exam run — mocks through to the paper.",
    sessions: 24,
    validDays: 240,
    discountPercent: 10,
    free: false,
  },
] as const;

export function planById(id: string): Plan | null {
  return PLANS.find((plan) => plan.id === id) ?? null;
}

/** The paid plans. The demo is sold by nobody and must not appear in checkout. */
export const PAID_PLANS: readonly Plan[] = PLANS.filter((plan) => !plan.free);

export type TutorRate = {
  /** The `@db.Decimal(12,2)` column, or the string a loader converted it to. */
  hourlyRate: number | string | null | undefined;
  currency: string;
};

/**
 * Can this tutor be booked at all?
 *
 * A tutor with no rate cannot be sold, and the honest response is to say so
 * rather than to quote zero or to fall back to a platform average. A parent
 * who pays an averaged price for a tutor who charges more is a refund, and a
 * tutor who is sold below their rate is a tutor who leaves.
 */
export function hasUsableRate(tutor: TutorRate): boolean {
  const raw = tutor.hourlyRate;
  if (raw == null) return false;
  const value = typeof raw === "string" ? Number(raw) : raw;
  return Number.isFinite(value) && value > 0;
}

export type PlanQuote = {
  plan: Plan;
  quote: PackageQuote;
  /** Exact, at the currency's scale. What one lesson works out at. */
  perSession: string;
  /** The expiry this plan would produce, from a given start. */
  expiresAt: Date;
};

const DAY_MS = 24 * 60 * 60_000;

/**
 * Quote one plan for one tutor.
 *
 * Throws `CheckoutError` for a tutor who cannot be sold, rather than
 * returning a zero quote — a page that renders "Free" for a misconfigured
 * tutor is worse than one that renders nothing, because somebody will click
 * it.
 */
export function quotePlan(tutor: TutorRate, plan: Plan, startsAt: Date): PlanQuote {
  if (!hasUsableRate(tutor)) {
    throw new CheckoutError(
      `This tutor has no hourly rate set, so there is nothing to charge. ` +
        `Set one in the admin before offering them for booking.`,
    );
  }
  if (!(startsAt instanceof Date) || !Number.isFinite(startsAt.getTime())) {
    throw new CheckoutError("A package needs a real start date to expire from.");
  }

  const discounts: Discount[] =
    plan.discountPercent > 0
      ? [
          {
            kind: "percent",
            value: plan.discountPercent,
            // The label is shown on the quote line, so it says what it is for.
            label: `${plan.discountPercent}% off for booking ${plan.sessions} lessons`,
          },
        ]
      : [];

  const quote = packageQuote({
    sessions: plan.sessions,
    ratePerSession: tutor.hourlyRate as string | number,
    currency: tutor.currency,
    discounts,
  });

  /**
   * Per-lesson is derived from the TOTAL, not from the rate.
   *
   * Showing the undiscounted rate as "per lesson" beside a discounted total
   * is the oldest misleading price on the internet. This is what a lesson
   * actually costs on this plan.
   */
  const perSession = divideExact(quote.total, plan.sessions);

  return {
    plan,
    quote,
    perSession,
    expiresAt: new Date(startsAt.getTime() + plan.validDays * DAY_MS),
  };
}

/** Every paid plan for a tutor, cheapest first. */
export function quoteAllPlans(tutor: TutorRate, startsAt: Date): PlanQuote[] {
  if (!hasUsableRate(tutor)) return [];
  return PAID_PLANS.map((plan) => quotePlan(tutor, plan, startsAt));
}

/**
 * Divide a fixed-scale decimal string by a whole number, exactly.
 *
 * Not `Number(total) / n`. These are rupee figures a parent reconciles
 * against a bank statement, and the float path turns 2999.97 / 3 into
 * 999.9899999999999. Done in integer minor units and formatted back.
 *
 * The remainder is dropped rather than rounded up, so the per-lesson figure
 * can never multiply back to MORE than the total — a price that does not add
 * up is the one thing a parent will notice and never forget.
 */
function divideExact(total: string, parts: number): string {
  const [whole = "0", fraction = ""] = total.split(".");
  const scale = fraction.length;
  const minor = BigInt(whole + fraction.padEnd(scale, "0")) / BigInt(parts);

  if (scale === 0) return minor.toString();

  const text = minor.toString().padStart(scale + 1, "0");
  return `${text.slice(0, -scale)}.${text.slice(-scale)}`;
}

/* -------------------------------------------------------------------------- */
/* A number of lessons the catalogue does not have                            */
/* -------------------------------------------------------------------------- */

/** The widest a custom block may be. Beyond this, split it. */
export const MIN_CUSTOM_SESSIONS = 1;
export const MAX_CUSTOM_SESSIONS = 60;

/**
 * The discount a given number of lessons earns.
 *
 * Derived from the catalogue rather than invented beside it, which is the
 * whole point: somebody who picks 12 lessons from the custom field and
 * somebody who presses the "12 lessons" card must be charged the same. Two
 * ladders would mean the cheaper one is a bug report, and it would be a fair
 * one.
 *
 * Tiered on the thresholds the named plans already set — 12 and 24 — so the
 * catalogue remains the single source of the pricing policy.
 */
export function discountPercentFor(sessions: number): number {
  const tiers = [...PAID_PLANS]
    .sort((a, b) => b.sessions - a.sessions)
    .map((plan) => ({ at: plan.sessions, percent: plan.discountPercent }));

  for (const tier of tiers) {
    if (sessions >= tier.at) return tier.percent;
  }
  return 0;
}

/**
 * How long a custom block stays usable.
 *
 * Scaled from the catalogue's own ratio — roughly ten days per lesson, which
 * is what 4/45, 12/120 and 24/240 all come to — and floored at the smallest
 * plan's window so a one-lesson purchase is not given four days to be used.
 *
 * Stated to the buyer before they pay, exactly like a named plan. An expiry
 * nobody was shown is an expiry they will dispute.
 */
export function validDaysFor(sessions: number): number {
  const floorDays = PAID_PLANS[0]?.validDays ?? 45;
  return Math.max(floorDays, Math.round(sessions * 10));
}

/**
 * Quote any number of lessons, with the catalogue's own pricing policy.
 *
 * Refuses rather than clamps. A session count outside the bounds is a bug in
 * whatever built the form or somebody editing a URL, and silently charging
 * for 60 lessons when 600 was asked for is worse than refusing: the person
 * believes they bought what they typed.
 */
export function quoteCustom(tutor: TutorRate, sessions: number, startsAt: Date): PlanQuote {
  if (!Number.isInteger(sessions)) {
    throw new CheckoutError(`Lessons are sold whole, so ${sessions} is not a number of lessons.`);
  }
  if (sessions < MIN_CUSTOM_SESSIONS || sessions > MAX_CUSTOM_SESSIONS) {
    throw new CheckoutError(
      `Choose between ${MIN_CUSTOM_SESSIONS} and ${MAX_CUSTOM_SESSIONS} lessons. For more than ${MAX_CUSTOM_SESSIONS}, book a second block.`,
    );
  }

  const percent = discountPercentFor(sessions);
  const plan: Plan = {
    id: "starter",
    name: sessions === 1 ? "1 lesson" : `${sessions} lessons`,
    summary: "The number of lessons you chose.",
    sessions,
    validDays: validDaysFor(sessions),
    discountPercent: percent,
    free: false,
  };

  return quotePlan(tutor, plan, startsAt);
}
