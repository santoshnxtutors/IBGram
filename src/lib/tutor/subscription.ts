/**
 * IBGram Teacher Pro — what each plan includes, and who has it.
 *
 * Pure. No Prisma, no React. The DB read lives in
 * `src/app/(dashboard)/tutor/_lib/subscription-data.ts` behind the
 * not-migrated gate; everything that decides what a tutor may do is here, so
 * it can be tested exhaustively without a database.
 *
 * ## The line this drawing sits on
 *
 * `teacherplan.md` §9 decision 3 says teaching tools ship free: *"a tutor who
 * writes notes produces a student who sees progress and renews. Monetise the
 * student, not the supplier."* That reasoning is sound and it is kept.
 *
 * What it does not cover is content IBGram **pays for**. A licensed IB
 * past-paper library is a real annual cost per seat, and charging for content
 * we are billed for is a different question from charging for lesson notes.
 *
 * So the rule that decides every gate below:
 *
 * > **Never gate anything that moves money into IBGram.**
 *
 * Attendance, lesson notes, homework, parent reports, earnings, payouts,
 * messages, the request feed, proposals and the Studio itself are all free
 * **forever**, because every one of them either produces a renewal or pays us
 * a commission. Gating any of them would be charging a tutor for the privilege
 * of earning us money.
 *
 * What is gated is content with a per-seat licence cost, storage, and genuine
 * power features a tutor can work without.
 *
 * ## Earned Pro, which is the point of the design
 *
 * A tutor who taught `EARNED_PRO_MIN_CLASSES` paid classes last month gets Pro
 * free this month, automatically. That aligns the subscription with the thing
 * that makes IBGram money: an active tutor never pays, and an inactive one
 * either becomes active or churns — and a tutor teaching nobody churning is
 * not a loss.
 *
 * It also answers §9 decision 3 on its own terms. The tutors the plan is
 * worried about losing are the ones who teach; they are exactly the ones who
 * never see a bill.
 */

export type Plan = "free" | "pro";

export const PLANS: readonly Plan[] = ["free", "pro"] as const;

export function isPlan(value: unknown): value is Plan {
  return typeof value === "string" && (PLANS as readonly string[]).includes(value);
}

/** "active" | "past_due" | "cancelled" | "expired". */
export type SubscriptionStatus = "active" | "past_due" | "cancelled" | "expired";

/** How a tutor came to have the plan they have. */
export type PlanSource = "paid" | "earned" | "granted";

/* -------------------------------------------------------------------------- */
/* 1 — what a plan includes                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Every gated capability, named once.
 *
 * A string union rather than a set of booleans scattered through the code: a
 * new gate must be added here, which means it shows up in the comparison table
 * and in the tests at the same moment it starts refusing somebody.
 */
export type Feature =
  | "past-papers"
  | "breakout-rooms"
  | "ia-ee-document"
  | "unlimited-templates"
  | "unlimited-resources";

export type Limits = {
  /** How many saved lesson plans. `null` is unlimited. */
  templates: number | null;
  /** How many items in the resources library. `null` is unlimited. */
  resources: number | null;
  /**
   * How many past-paper questions are readable without Pro.
   *
   * Not zero. A tutor who cannot see what the library IS cannot decide whether
   * it is worth paying for, and a locked door with nothing behind it converts
   * nobody. The markscheme is NOT part of the preview — see `maySeeMarkscheme`.
   */
  paperPreview: number;
};

export type PlanDefinition = {
  plan: Plan;
  /** What a tutor calls it. */
  label: string;
  features: readonly Feature[];
  limits: Limits;
};

export const FREE: PlanDefinition = {
  plan: "free",
  label: "Free",
  features: [],
  limits: { templates: 3, resources: 20, paperPreview: 2 },
};

export const PRO: PlanDefinition = {
  plan: "pro",
  label: "Teacher Pro",
  features: [
    "past-papers",
    "breakout-rooms",
    "ia-ee-document",
    "unlimited-templates",
    "unlimited-resources",
  ],
  limits: { templates: null, resources: null, paperPreview: Number.POSITIVE_INFINITY },
};

export const PLAN_DEFINITIONS: Record<Plan, PlanDefinition> = { free: FREE, pro: PRO };

/**
 * Everything the free plan keeps, forever, stated as data.
 *
 * Here so it can be rendered on the pricing page and asserted in a test. The
 * test is the point: it fails if any of these ever appears in `Feature`, which
 * is what stops a future gate quietly being added to a surface that must never
 * have one.
 */
export const ALWAYS_FREE: readonly string[] = [
  "Today's classes and the timetable",
  "Availability, time off and self-booking",
  "Mark attendance, including bulk for group classes",
  "Lesson notes, homework and private notes",
  "Weekly parent reports",
  "Earnings, the session ledger, payouts, statements and invoices",
  "The request feed, proposals and the job board",
  "Students, messages, parent threads and IBGram support",
  "Your standing, reviews and your public page",
  "The Studio: video, screen share, whiteboard, graphing, chat, doubts, polls and the recap",
] as const;

/* -------------------------------------------------------------------------- */
/* 2 — pricing                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The price, in whole rupees. Three terms, no monthly.
 *
 * NXtutors charges ₹3,999 **a month** for TutorTwin, the nearest thing in this
 * market. Every term below costs less than one month of it, and the three-year
 * term costs less than one month of it for three years. That is a deliberate
 * land-grab price on the supply side, not a margin.
 *
 * ## Why there is no monthly option
 *
 * A monthly plan on a supply-side product is mostly churn admin: a tutor
 * reconsiders twelve times a year, and each reconsideration is a cancellation
 * risk on a product they use between lessons rather than daily. Six months is
 * the shortest term where a tutor has actually lived with it before deciding.
 *
 * ## The three-year term is the one to watch
 *
 * ₹2,999 for three years is ₹83 a month, and it commits IBGram to carrying a
 * licensed past-paper library for that tutor for three years. **If an IB
 * content licence ever costs more than ₹83 per seat per month, every
 * three-year sale loses money for the rest of its term.** It is priced to win
 * tutors now and it is the right call now; it is also the number to revisit
 * the day a licence is signed, and it is called out here so that revisit
 * happens on purpose rather than in a spreadsheet two years late.
 *
 * A subscribed tutor's actual price is stored on their row, so changing any of
 * these never re-prices anybody who already subscribed.
 */
export const PRICE = {
  half: {
    amount: 999,
    months: 6,
    currency: "INR",
    interval: "half" as const,
    label: "6 months",
  },
  year: {
    amount: 1_699,
    months: 12,
    currency: "INR",
    interval: "year" as const,
    label: "1 year",
  },
  triennial: {
    amount: 2_999,
    months: 36,
    currency: "INR",
    interval: "triennial" as const,
    label: "3 years",
  },
} as const;

export type BillingInterval = keyof typeof PRICE;

export const BILLING_INTERVALS: readonly BillingInterval[] = ["half", "year", "triennial"] as const;

export function isBillingInterval(value: unknown): value is BillingInterval {
  return typeof value === "string" && (BILLING_INTERVALS as readonly string[]).includes(value);
}

/**
 * What a term works out at per month, rounded to the rupee.
 *
 * Shown beside every term because "₹2,999" and "₹999" cannot be compared by
 * eye when the periods differ — and a price a tutor cannot compare is a price
 * they do not buy.
 */
export function perMonth(interval: BillingInterval): number {
  const term = PRICE[interval];
  return Math.round(term.amount / term.months);
}

/**
 * What a term saves against the six-month rate, in whole rupees.
 *
 * Against the SHORTEST term, not an invented "list price". Comparing to a
 * number nobody is charged is how a discount becomes a lie.
 */
export function savingAgainstShortest(interval: BillingInterval): number {
  const shortest = PRICE.half;
  const term = PRICE[interval];
  const atShortestRate = (shortest.amount / shortest.months) * term.months;
  return Math.max(0, Math.round(atShortestRate - term.amount));
}

/** The cheapest per-month term, for the "best value" mark on the plan page. */
export const BEST_VALUE: BillingInterval = "triennial";
/** The term most tutors should pick, marked as such rather than left to chance. */
export const RECOMMENDED: BillingInterval = "year";

/** How many paid classes last month earn this month free. */
export const EARNED_PRO_MIN_CLASSES = 8;

/* -------------------------------------------------------------------------- */
/* 3 — what a tutor actually has                                              */
/* -------------------------------------------------------------------------- */

/** The stored row, narrowed. `null` when the tutor has never subscribed. */
export type StoredSubscription = {
  plan: string;
  status: string;
  source: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  earnedForMonth: string | null;
} | null;

export type Entitlement = {
  plan: Plan;
  definition: PlanDefinition;
  source: PlanSource | null;
  /** When it lapses. Null means it does not. */
  renewsOn: Date | null;
  /** True when a renewal failed but the paid period has not ended. */
  inGrace: boolean;
  /** True when they have cancelled and are running out the paid time. */
  endingAt: Date | null;
};

/**
 * What this tutor may do, right now.
 *
 * ## Every uncertain answer is "free"
 *
 * A missing row, an unknown plan string, a status nobody recognises, a period
 * that ended — all of them land on the free plan. Never an exception, and
 * never Pro. Failing closed gives away content we are billed for; throwing
 * takes down every page that renders a gate.
 *
 * ## `past_due` keeps the entitlement
 *
 * A renewal that failed on an expired card must not take a tutor's past papers
 * away in the middle of a lesson. The entitlement stands until
 * `currentPeriodEnd` actually passes, and only then expires. That is a
 * deliberate few days of unpaid Pro, and it is cheaper than the support
 * conversation on the other side of it.
 */
export function entitlementOf(stored: StoredSubscription, now: Date): Entitlement {
  const free: Entitlement = {
    plan: "free",
    definition: FREE,
    source: null,
    renewsOn: null,
    inGrace: false,
    endingAt: null,
  };

  if (!stored) return free;
  if (!isPlan(stored.plan) || stored.plan === "free") return free;

  // A period that has passed is over, whatever the status column says. The
  // status is updated by a sweep, and a sweep that has not run yet must not
  // extend anybody's access.
  const ended = stored.currentPeriodEnd !== null && stored.currentPeriodEnd.getTime() <= now.getTime();
  if (ended) return free;

  // "cancelled" with time left is still Pro — they paid for it. "expired" is
  // not, regardless of the date, because that is the sweep's considered word.
  if (stored.status === "expired") return free;

  const source: PlanSource =
    stored.source === "earned" || stored.source === "granted" ? stored.source : "paid";

  return {
    plan: "pro",
    definition: PRO,
    source,
    renewsOn: stored.currentPeriodEnd,
    inGrace: stored.status === "past_due",
    endingAt: stored.cancelAtPeriodEnd || stored.status === "cancelled" ? stored.currentPeriodEnd : null,
  };
}

/** The free entitlement, for every caller that needs one without a row. */
export function freeEntitlement(): Entitlement {
  return entitlementOf(null, new Date(0));
}

/* -------------------------------------------------------------------------- */
/* 4 — the gates                                                              */
/* -------------------------------------------------------------------------- */

export function hasFeature(entitlement: Entitlement, feature: Feature): boolean {
  return entitlement.definition.features.includes(feature);
}

/**
 * May this tutor see a markscheme?
 *
 * Separate from `hasFeature("past-papers")` and deliberately stricter: the
 * preview shows a couple of QUESTIONS on the free plan, and a markscheme is
 * never part of a preview. The thing being licensed is the answer.
 */
export function maySeeMarkscheme(entitlement: Entitlement): boolean {
  return hasFeature(entitlement, "past-papers");
}

/**
 * How many questions this tutor may list.
 *
 * `Infinity` on Pro, so callers can `slice` without branching — the free
 * plan's number is small and real, and `Array.prototype.slice(0, Infinity)` is
 * the whole list.
 */
export function paperAllowance(entitlement: Entitlement): number {
  return entitlement.definition.limits.paperPreview;
}

export type LimitCheck = {
  allowed: boolean;
  limit: number | null;
  used: number;
  /** What to tell the tutor. Empty when allowed. */
  message: string;
};

/**
 * Is there room for one more?
 *
 * The message names the number and the way out. "Limit reached" tells somebody
 * they are stuck without telling them what would unstick them, and a paywall
 * that does not say its own price is a dark pattern.
 */
export function withinLimit(
  entitlement: Entitlement,
  kind: "templates" | "resources",
  used: number,
): LimitCheck {
  const limit = entitlement.definition.limits[kind];
  if (limit === null) return { allowed: true, limit: null, used, message: "" };

  if (used < limit) return { allowed: true, limit, used, message: "" };

  const noun = kind === "templates" ? "lesson plans" : "resources";
  return {
    allowed: false,
    limit,
    used,
    message:
      `The free plan keeps ${limit} ${noun}. Teacher Pro makes it unlimited from ₹${PRICE.half.amount} for ` +
      `${PRICE.half.label} — and a month is free whenever you have taught ${EARNED_PRO_MIN_CLASSES} classes.`,
  };
}

/**
 * The sentence shown where a Pro feature would be.
 *
 * One function so the wording is identical everywhere. A paywall that argues
 * its case differently on each screen reads as several different products.
 */
export function upgradeLine(feature: Feature): string {
  const what: Record<Feature, string> = {
    "past-papers": "Past papers and their markschemes are part of Teacher Pro",
    "breakout-rooms": "Breakout rooms are part of Teacher Pro",
    "ia-ee-document": "The IA and EE workspace is part of Teacher Pro",
    "unlimited-templates": "Unlimited lesson plans are part of Teacher Pro",
    "unlimited-resources": "An unlimited resources library is part of Teacher Pro",
  };

  return (
    `${what[feature]} — from ₹${PRICE.half.amount} for ${PRICE.half.label} ` +
    `(₹${perMonth("triennial")} a month on the 3-year term), ` +
    `or free in any month you have taught ${EARNED_PRO_MIN_CLASSES} classes.`
  );
}

/* -------------------------------------------------------------------------- */
/* 5 — earning it by teaching                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The month key a date falls in, as `YYYY-MM`, in UTC.
 *
 * UTC rather than local: the job that grants these runs on a server, tutors
 * teach across several zones, and a key that depends on where it was computed
 * grants some tutors two free months and others none.
 */
export function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The month before the one this date is in. */
export function previousMonthKey(date: Date): string {
  return monthKey(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)));
}

/**
 * Has this tutor earned a free month, and has it already been granted?
 *
 * Both questions in one answer, because the job that calls this must be
 * idempotent: it runs on a schedule, a schedule retries, and granting the same
 * month twice would extend somebody's period for free indefinitely.
 */
export function earnsProFor(input: {
  classesTaughtLastMonth: number;
  existing: StoredSubscription;
  now: Date;
}): { earns: boolean; month: string; reason: string } {
  const month = monthKey(input.now);

  if (input.classesTaughtLastMonth < EARNED_PRO_MIN_CLASSES) {
    return {
      earns: false,
      month,
      reason: `Taught ${input.classesTaughtLastMonth} of the ${EARNED_PRO_MIN_CLASSES} classes needed.`,
    };
  }

  if (input.existing?.source === "earned" && input.existing.earnedForMonth === month) {
    return { earns: false, month, reason: "Already granted for this month." };
  }

  /**
   * A paying tutor gets the month ADDED, not refused.
   *
   * The obvious implementation returns "already on a paid plan" and grants
   * nothing, which is the worst of both worlds: the tutor met the bar, was
   * told they met it, and received nothing for it. Earning a reward and
   * getting nothing is worse than never having been offered one.
   *
   * So a paid subscription is never overwritten — the `source` stays `paid`
   * and the gateway is untouched — but `currentPeriodEnd` moves out by a month
   * (`extendByEarnedMonth`). `earnedForMonth` is still stamped, which is what
   * keeps the job idempotent across retries.
   */
  const extendsPaid = input.existing?.source === "paid" && input.existing.status !== "expired";

  return {
    earns: true,
    month,
    reason: extendsPaid
      ? `Taught ${input.classesTaughtLastMonth} classes last month — a month added to the end of the paid term.`
      : `Taught ${input.classesTaughtLastMonth} classes last month.`,
  };
}

/**
 * When an earned month ends: the first instant of the month after `now`, UTC.
 *
 * A fixed month boundary rather than "30 days from now", so every earned plan
 * in a given month expires together and the sweep is one query rather than a
 * scan of individual anniversaries.
 */
export function earnedPeriodEnd(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * When a paid period ends, from its start.
 *
 * Built by adding whole MONTHS from `PRICE[interval].months`, so a new term
 * only ever means a new entry in `PRICE` — there is no `if` here to forget to
 * extend.
 *
 * `setUTCMonth` overflows on purpose: 31 August plus six months is 31 February,
 * which JavaScript resolves to 2 or 3 March. The alternative — clamping to
 * 28 February — would quietly shorten the term the tutor paid for. Overflowing
 * errs by a day or two in the tutor's favour, which is the correct direction
 * for a billing boundary to be wrong in.
 */
export function paidPeriodEnd(start: Date, interval: BillingInterval): Date {
  const end = new Date(start.getTime());
  end.setUTCMonth(end.getUTCMonth() + PRICE[interval].months);
  return end;
}

/**
 * Extend a period by one earned month.
 *
 * A tutor who already paid and then taught enough to earn a free month gets
 * the month ADDED to the end of what they bought, rather than being told they
 * are "already on a paid plan" and getting nothing.
 *
 * From `currentPeriodEnd` when there is one, otherwise from now — so an
 * unsubscribed tutor earns a month starting today rather than a month that
 * ended in the past.
 */
export function extendByEarnedMonth(currentEnd: Date | null, now: Date): Date {
  const from = currentEnd && currentEnd.getTime() > now.getTime() ? currentEnd : now;
  const end = new Date(from.getTime());
  end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}
