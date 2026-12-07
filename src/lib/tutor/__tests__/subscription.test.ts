import { describe, expect, it } from "vitest";

import {
  ALWAYS_FREE,
  BEST_VALUE,
  BILLING_INTERVALS,
  type BillingInterval,
  EARNED_PRO_MIN_CLASSES,
  type Entitlement,
  FREE,
  type Feature,
  PLAN_DEFINITIONS,
  PLANS,
  PRICE,
  PRO,
  type Plan,
  type PlanSource,
  RECOMMENDED,
  type StoredSubscription,
  type SubscriptionStatus,
  earnedPeriodEnd,
  earnsProFor,
  entitlementOf,
  extendByEarnedMonth,
  freeEntitlement,
  hasFeature,
  isBillingInterval,
  isPlan,
  maySeeMarkscheme,
  monthKey,
  paidPeriodEnd,
  paperAllowance,
  perMonth,
  previousMonthKey,
  savingAgainstShortest,
  upgradeLine,
  withinLimit,
} from "../subscription";

/**
 * The entitlement contract — adversarial.
 *
 * This file is the guard on one sentence: *never gate anything that moves
 * money into IBGram*, and never give away content IBGram is billed for. Both
 * halves fail in the same place, so both are tested in the same place.
 *
 * ## Three findings are PINNED here, not endorsed
 *
 * `entitlementOf` does not fail closed on a malformed `currentPeriodEnd`. The
 * brief asked for "every uncertain answer is FREE"; these three inputs answer
 * PRO or throw instead. The contract is not mine to edit, so the behaviour is
 * pinned by tests whose names say what is wrong with it, and the fix is in the
 * report:
 *
 *   F1  `currentPeriodEnd: null` on a pro row  -> Pro FOREVER, unbounded.
 *   F2  `currentPeriodEnd: new Date("nonsense")` (Invalid Date) -> Pro, because
 *       `NaN <= now` is false, so the "has it ended" test silently says no.
 *   F3  `currentPeriodEnd` that is a string, a number or absent -> THROWS,
 *       because the guard is `!== null` rather than `instanceof Date`. A
 *       JSON-serialised row (server -> client, or any cache) is a string.
 *
 *   F4  `earnsProFor` grants a free month when the class count is NaN or
 *       undefined, because `NaN < 8` is false and that comparison is the only
 *       refusal. An aggregate that returned no row produces exactly that.
 *
 *   F5  `expired` is the ONLY status that refuses, so the status column is a
 *       denylist of one. A row with a real gateway status meaning the money
 *       never arrived -- `incomplete`, `unpaid` -- plus an optimistic
 *       `currentPeriodEnd` is a free Pro term. Wants an allowlist.
 *
 * F1-F3 are one line: `!== null` should be "is not a usable future Date". F4
 * is one more: refuse unless the count is a finite number at or above the bar.
 * See the report for both replacements.
 *
 * ## Why the unions are written out as `Record<Union, true>`
 *
 * So that adding a plan, an interval or a FEATURE to the contract fails HERE
 * rather than passing unnoticed. A `readonly Feature[]` literal would have
 * accepted the omission in silence; a `Record` keyed by the union cannot.
 *
 * Note which half of that actually bites in this repo. `tsconfig.admin.json`
 * excludes `**\/__tests__\/**`, and vitest strips types with esbuild without
 * checking them, so the *type* error never surfaces on its own. What catches
 * it is the runtime consequence: `FEATURES` is `Object.keys(EVERY_FEATURE)`,
 * and "Pro includes every single gated feature" compares that list against
 * `PRO.features`. A sixth `Feature` that nobody added here makes those two
 * lists differ and the test fails. Same mechanism for `PLANS` and
 * `BILLING_INTERVALS`, which the contract also exports as runtime arrays.
 *
 * `SubscriptionStatus` and `PlanSource` have no runtime counterpart to compare
 * against, so a new status or source is NOT caught here. See the report.
 */

/* -------------------------------------------------------------------------- */
/* the matrix                                                                 */
/* -------------------------------------------------------------------------- */

const EVERY_PLAN: Record<Plan, true> = { free: true, pro: true };
const EVERY_STATUS: Record<SubscriptionStatus, true> = {
  active: true,
  past_due: true,
  cancelled: true,
  expired: true,
};
const EVERY_SOURCE: Record<PlanSource, true> = { paid: true, earned: true, granted: true };
const EVERY_FEATURE: Record<Feature, true> = {
  "past-papers": true,
  "breakout-rooms": true,
  "ia-ee-document": true,
  "unlimited-templates": true,
  "unlimited-resources": true,
};
const EVERY_INTERVAL: Record<BillingInterval, true> = { half: true, year: true, triennial: true };

const REAL_PLANS = Object.keys(EVERY_PLAN) as Plan[];
const REAL_STATUSES = Object.keys(EVERY_STATUS) as SubscriptionStatus[];
const REAL_SOURCES = Object.keys(EVERY_SOURCE) as PlanSource[];
const FEATURES = Object.keys(EVERY_FEATURE) as Feature[];
const INTERVALS = Object.keys(EVERY_INTERVAL) as BillingInterval[];

/** Near-misses a bad migration, a manual edit or a typo would really produce. */
const JUNK_PLANS = ["", " ", "Pro", "FREE", "pro ", "enterprise", "premium", "trial"];
const JUNK_STATUSES = ["", "Active", "ACTIVE", "paused", "trialing", "incomplete", "unpaid"];
const JUNK_SOURCES = ["", "Paid", "EARNED", "promo", "comp", "gift", "earned "];

const NOW = new Date("2026-11-14T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const DAY = 86_400_000;

/** Every period shape that matters, named by what it means. */
const PERIODS: readonly { label: string; value: Date | null; over: boolean }[] = [
  { label: "null (no end stored)", value: null, over: false },
  { label: "a decade ago", value: at(-3650 * DAY), over: true },
  { label: "a day ago", value: at(-DAY), over: true },
  { label: "one millisecond ago", value: at(-1), over: true },
  { label: "exactly now", value: at(0), over: true },
  { label: "one millisecond left", value: at(1), over: false },
  { label: "a day left", value: at(DAY), over: false },
  { label: "a decade left", value: at(3650 * DAY), over: false },
];

type Row = NonNullable<StoredSubscription>;

const row = (over: Partial<Row> = {}): Row => ({
  plan: "pro",
  status: "active",
  source: "paid",
  currentPeriodEnd: at(30 * DAY),
  cancelAtPeriodEnd: false,
  earnedForMonth: null,
  ...over,
});

type Case = { row: Row; period: (typeof PERIODS)[number] };

/** 8 statuses x 10 sources x 8 periods x 2 cancel flags, for 11 plan strings. */
const MATRIX: Case[] = [];
for (const plan of [...REAL_PLANS, ...JUNK_PLANS]) {
  for (const status of [...REAL_STATUSES, ...JUNK_STATUSES]) {
    for (const source of [...REAL_SOURCES, ...JUNK_SOURCES]) {
      for (const period of PERIODS) {
        for (const cancelAtPeriodEnd of [false, true]) {
          MATRIX.push({
            row: row({ plan, status, source, currentPeriodEnd: period.value, cancelAtPeriodEnd }),
            period,
          });
        }
      }
    }
  }
}

/** The decision, restated independently of the implementation. */
const shouldBePro = (c: Case): boolean =>
  c.row.plan === "pro" && c.row.status !== "expired" && !c.period.over;

const pro = (over: Partial<Row> = {}): Entitlement => entitlementOf(row(over), NOW);
const free = (): Entitlement => freeEntitlement();

const describeCase = (c: Case) =>
  `plan=${JSON.stringify(c.row.plan)} status=${JSON.stringify(c.row.status)} ` +
  `source=${JSON.stringify(c.row.source)} period=${c.period.label} cancel=${c.row.cancelAtPeriodEnd}`;

/** First five offenders only: a regression would otherwise print 17,600 lines. */
const offenders = (cases: Case[]) => cases.slice(0, 5).map(describeCase);

it("the matrix is actually large enough to be called one", () => {
  expect(MATRIX.length).toBe(
    (REAL_PLANS.length + JUNK_PLANS.length) *
      (REAL_STATUSES.length + JUNK_STATUSES.length) *
      (REAL_SOURCES.length + JUNK_SOURCES.length) *
      PERIODS.length *
      2,
  );
  expect(MATRIX.length).toBeGreaterThan(17_000);
});

/* -------------------------------------------------------------------------- */
/* 1 — the plan definitions                                                   */
/* -------------------------------------------------------------------------- */

describe("the plan definitions", () => {
  it("free gates nothing, because a gate on free is just a gate", () => {
    expect(FREE.features).toEqual([]);
  });

  it("Pro includes every single gated feature", () => {
    // A Feature that is in no plan is a door with no key: it refuses everybody
    // forever and no amount of paying opens it.
    expect([...PRO.features].sort()).toEqual([...FEATURES].sort());
  });

  it.each(FEATURES)("%s is gateable only because Pro can pass it", (feature) => {
    expect(PRO.features).toContain(feature);
    expect(FREE.features).not.toContain(feature);
  });

  it("PLAN_DEFINITIONS has an entry for every plan", () => {
    expect(Object.keys(PLAN_DEFINITIONS).sort()).toEqual([...REAL_PLANS].sort());
  });

  it.each(REAL_PLANS)("PLAN_DEFINITIONS.%s is not wired to the other plan", (plan) => {
    expect(PLAN_DEFINITIONS[plan].plan).toBe(plan);
  });

  it("the two representations of 'unlimited' agree on Pro", () => {
    // `features` says unlimited and `limits` says unlimited. If they ever
    // disagree, one screen charges and another does not.
    expect(PRO.features).toContain("unlimited-templates");
    expect(PRO.limits.templates).toBeNull();
    expect(PRO.features).toContain("unlimited-resources");
    expect(PRO.limits.resources).toBeNull();
  });

  it("the two representations of 'unlimited' agree on free too", () => {
    expect(FREE.features).not.toContain("unlimited-templates");
    expect(FREE.limits.templates).not.toBeNull();
    expect(FREE.features).not.toContain("unlimited-resources");
    expect(FREE.limits.resources).not.toBeNull();
  });

  it("the free allowances are the three and the twenty the product promises", () => {
    expect(FREE.limits.templates).toBe(3);
    expect(FREE.limits.resources).toBe(20);
  });

  it("the free paper preview is deliberately NOT zero", () => {
    // A locked door with nothing behind it converts nobody.
    expect(FREE.limits.paperPreview).toBeGreaterThan(0);
  });

  it("Pro's paper preview is the whole library", () => {
    expect(PRO.limits.paperPreview).toBe(Number.POSITIVE_INFINITY);
  });

  it("both plans have a label a tutor could read aloud", () => {
    for (const plan of REAL_PLANS) expect(PLAN_DEFINITIONS[plan].label.trim().length).toBeGreaterThan(0);
  });

  it.each([...JUNK_PLANS, "0", "null", "undefined"])("isPlan rejects %j", (value) => {
    expect(isPlan(value)).toBe(false);
  });

  it.each([null, undefined, 0, 1, true, false, {}, new Date()])(
    "isPlan rejects the non-string %j",
    (value) => {
      expect(isPlan(value)).toBe(false);
    },
  );

  it("isPlan rejects a plan wrapped in an array or an object", () => {
    expect(isPlan(["pro"])).toBe(false);
    expect(isPlan([])).toBe(false);
    expect(isPlan({ plan: "pro" })).toBe(false);
  });

  it.each(REAL_PLANS)("isPlan accepts %s", (plan) => {
    expect(isPlan(plan)).toBe(true);
  });

  it("PLANS and the type union are the same two plans", () => {
    expect([...PLANS].sort()).toEqual([...REAL_PLANS].sort());
  });
});

/* -------------------------------------------------------------------------- */
/* 2 — pricing: three prepaid terms, no monthly                               */
/* -------------------------------------------------------------------------- */

describe("pricing — three prepaid terms, never monthly", () => {
  it("there are exactly three terms", () => {
    expect([...BILLING_INTERVALS].sort()).toEqual([...INTERVALS].sort());
    expect(BILLING_INTERVALS).toHaveLength(3);
  });

  it("no term is shorter than six months, which is what 'no monthly plan' means", () => {
    for (const interval of INTERVALS) expect(PRICE[interval].months).toBeGreaterThanOrEqual(6);
  });

  it.each(["month", "monthly", "quarter", "week", "lifetime"])(
    "isBillingInterval rejects %j — there is no such term",
    (value) => {
      expect(isBillingInterval(value)).toBe(false);
    },
  );

  it.each([null, undefined, 0, 6, true, {}, "Year", "YEAR", "year "])(
    "isBillingInterval rejects %j",
    (value) => {
      expect(isBillingInterval(value)).toBe(false);
    },
  );

  it("isBillingInterval rejects a term wrapped in an array or an object", () => {
    expect(isBillingInterval(["year"])).toBe(false);
    expect(isBillingInterval([])).toBe(false);
    expect(isBillingInterval({ interval: "year" })).toBe(false);
  });

  it.each(INTERVALS)("isBillingInterval accepts %s", (interval) => {
    expect(isBillingInterval(interval)).toBe(true);
  });

  it("the three terms are 6 months, 1 year and 3 years", () => {
    expect(PRICE.half.months).toBe(6);
    expect(PRICE.year.months).toBe(12);
    expect(PRICE.triennial.months).toBe(36);
  });

  it("the three prices are Rs 999, Rs 1,699 and Rs 2,999", () => {
    expect(PRICE.half.amount).toBe(999);
    expect(PRICE.year.amount).toBe(1_699);
    expect(PRICE.triennial.amount).toBe(2_999);
  });

  it.each(INTERVALS)("%s is priced in whole rupees, in INR", (interval) => {
    expect(PRICE[interval].amount).toBeGreaterThan(0);
    expect(Number.isInteger(PRICE[interval].amount)).toBe(true);
    expect(PRICE[interval].currency).toBe("INR");
  });

  it.each(INTERVALS)("%s's interval key matches the key it is stored under", (interval) => {
    expect(PRICE[interval].interval).toBe(interval);
  });

  it("perMonth is the per-month equivalent, rounded to the rupee", () => {
    expect(perMonth("half")).toBe(167);
    expect(perMonth("year")).toBe(142);
    expect(perMonth("triennial")).toBe(83);
  });

  it.each(INTERVALS)("perMonth(%s) is never cheaper than the honest arithmetic", (interval) => {
    const exact = PRICE[interval].amount / PRICE[interval].months;
    expect(Math.abs(perMonth(interval) - exact)).toBeLessThanOrEqual(0.5);
  });

  it("a longer term is always cheaper per month", () => {
    // Otherwise the longer term is a worse deal that the page calls a better
    // one, and committing for three years costs a tutor money.
    const byLength = [...INTERVALS].sort((a, b) => PRICE[a].months - PRICE[b].months);
    for (let i = 1; i < byLength.length; i += 1) {
      expect(perMonth(byLength[i])).toBeLessThan(perMonth(byLength[i - 1]));
    }
  });

  it("the saving is measured against the shortest term, so it is not a fiction", () => {
    expect(savingAgainstShortest("half")).toBe(0);
    expect(savingAgainstShortest("year")).toBe(299);
    expect(savingAgainstShortest("triennial")).toBe(2_995);
  });

  it.each(INTERVALS)("savingAgainstShortest(%s) is never negative", (interval) => {
    expect(savingAgainstShortest(interval)).toBeGreaterThanOrEqual(0);
  });

  it("the shortest term saves nothing, and does not pretend to", () => {
    const shortest = [...INTERVALS].sort((a, b) => PRICE[a].months - PRICE[b].months)[0];
    expect(savingAgainstShortest(shortest)).toBe(0);
  });

  it("BEST_VALUE really is the cheapest per month", () => {
    const cheapest = Math.min(...INTERVALS.map(perMonth));
    expect(perMonth(BEST_VALUE)).toBe(cheapest);
  });

  it("BEST_VALUE and RECOMMENDED are terms that exist", () => {
    expect(isBillingInterval(BEST_VALUE)).toBe(true);
    expect(isBillingInterval(RECOMMENDED)).toBe(true);
  });

  it("every term carries a label a tutor can compare by eye", () => {
    for (const interval of INTERVALS) expect(PRICE[interval].label.trim().length).toBeGreaterThan(0);
  });

  it("eight classes is the bar for a free month", () => {
    expect(EARNED_PRO_MIN_CLASSES).toBe(8);
    expect(Number.isInteger(EARNED_PRO_MIN_CLASSES)).toBe(true);
    expect(EARNED_PRO_MIN_CLASSES).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 3 — entitlementOf over the whole matrix                                    */
/* -------------------------------------------------------------------------- */

describe("entitlementOf — invariants over all 17,600 combinations", () => {
  it("never throws, for any combination of plan, status, source and period", () => {
    const threw: string[] = [];
    for (const c of MATRIX) {
      try {
        entitlementOf(c.row, NOW);
      } catch {
        threw.push(describeCase(c));
      }
    }
    expect(threw).toEqual([]);
  });

  it("always answers with a plan that exists", () => {
    const bad = MATRIX.filter((c) => !isPlan(entitlementOf(c.row, NOW).plan));
    expect(offenders(bad)).toEqual([]);
  });

  it("answers Pro exactly when the row says pro, is not expired, and has time left", () => {
    const wrong = MATRIX.filter(
      (c) => (entitlementOf(c.row, NOW).plan === "pro") !== shouldBePro(c),
    );
    expect(wrong.map(describeCase)).toEqual([]);
  });

  it("never leaks a gated feature to a free answer", () => {
    // The one that costs money. Everything else in this file is bookkeeping.
    const leaks: string[] = [];
    for (const c of MATRIX) {
      const entitlement = entitlementOf(c.row, NOW);
      if (entitlement.plan !== "free") continue;
      for (const feature of FEATURES) {
        if (hasFeature(entitlement, feature)) leaks.push(`${feature} via ${describeCase(c)}`);
      }
    }
    expect(leaks.slice(0, 5)).toEqual([]);
  });

  it("never shows a markscheme on a free answer", () => {
    const leaks = MATRIX.filter((c) => {
      const entitlement = entitlementOf(c.row, NOW);
      return entitlement.plan === "free" && maySeeMarkscheme(entitlement);
    });
    expect(offenders(leaks)).toEqual([]);
  });

  it("never allows a template past the free limit on a free answer", () => {
    const leaks = MATRIX.filter((c) => {
      const entitlement = entitlementOf(c.row, NOW);
      if (entitlement.plan !== "free") return false;
      return withinLimit(entitlement, "templates", FREE.limits.templates as number).allowed;
    });
    expect(offenders(leaks)).toEqual([]);
  });

  it("a free answer is always the same free answer — no half-free rows", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      if (e.plan !== "free") return false;
      return (
        e.definition !== FREE ||
        e.source !== null ||
        e.renewsOn !== null ||
        e.inGrace !== false ||
        e.endingAt !== null
      );
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("a Pro answer always carries the Pro definition and a real source", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      if (e.plan !== "pro") return false;
      return e.definition !== PRO || e.source === null || !REAL_SOURCES.includes(e.source);
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("'expired' is free no matter what the date says", () => {
    const bad = MATRIX.filter(
      (c) => c.row.status === "expired" && entitlementOf(c.row, NOW).plan !== "free",
    );
    expect(offenders(bad)).toEqual([]);
  });

  it("a plan string that is not 'pro' is free, however plausible it looks", () => {
    const bad = MATRIX.filter(
      (c) => c.row.plan !== "pro" && entitlementOf(c.row, NOW).plan !== "free",
    );
    expect(offenders(bad)).toEqual([]);
  });

  it("a period that has passed is free, whatever the status column claims", () => {
    const bad = MATRIX.filter((c) => c.period.over && entitlementOf(c.row, NOW).plan !== "free");
    expect(offenders(bad)).toEqual([]);
  });

  it("inGrace is set only on a Pro answer whose row is past_due", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      return e.inGrace && !(e.plan === "pro" && c.row.status === "past_due");
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("every past_due Pro answer is marked inGrace — silence here is a surprise bill", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      return e.plan === "pro" && c.row.status === "past_due" && !e.inGrace;
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("endingAt is set only when the row is cancelled or set to cancel", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      return (
        e.endingAt !== null &&
        !(e.plan === "pro" && (c.row.cancelAtPeriodEnd || c.row.status === "cancelled"))
      );
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("a Pro answer's renewsOn is the stored period, never invented", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      if (e.plan !== "pro") return false;
      const stored = c.row.currentPeriodEnd;
      return stored === null ? e.renewsOn !== null : e.renewsOn?.getTime() !== stored.getTime();
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("an unrecognised source is normalised to 'paid', never dropped", () => {
    const bad = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      if (e.plan !== "pro") return false;
      const expected =
        c.row.source === "earned" || c.row.source === "granted" ? c.row.source : "paid";
      return e.source !== expected;
    });
    expect(offenders(bad)).toEqual([]);
  });

  it("entitlementOf does not mutate the row it was handed", () => {
    const original = row({ status: "cancelled", cancelAtPeriodEnd: true });
    const snapshot = JSON.stringify(original);
    entitlementOf(original, NOW);
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it("earnedForMonth has no bearing on what a tutor may do", () => {
    const a = entitlementOf(row({ source: "earned", earnedForMonth: null }), NOW);
    const b = entitlementOf(row({ source: "earned", earnedForMonth: "2026-11" }), NOW);
    const c = entitlementOf(row({ source: "earned", earnedForMonth: "not-a-month" }), NOW);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });
});

/* -------------------------------------------------------------------------- */
/* 4 — fail closed                                                            */
/* -------------------------------------------------------------------------- */

describe("entitlementOf — every uncertain answer is free", () => {
  it("no row at all is free", () => {
    expect(entitlementOf(null, NOW)).toEqual({
      plan: "free",
      definition: FREE,
      source: null,
      renewsOn: null,
      inGrace: false,
      endingAt: null,
    });
  });

  it("an explicitly free row is free", () => {
    expect(entitlementOf(row({ plan: "free" }), NOW).plan).toBe("free");
  });

  it("a free row with a Pro-shaped period is still free", () => {
    // The plan column is the plan. A stale period must not promote anybody.
    const e = entitlementOf(
      row({ plan: "free", status: "active", source: "paid", currentPeriodEnd: at(3650 * DAY) }),
      NOW,
    );
    expect(e.plan).toBe("free");
    expect(e.renewsOn).toBeNull();
  });

  it.each(JUNK_PLANS)("the unknown plan %j is free", (plan) => {
    expect(entitlementOf(row({ plan }), NOW).plan).toBe("free");
  });

  it("a plan that differs only in case is free — no fuzzy matching on an entitlement", () => {
    expect(entitlementOf(row({ plan: "Pro" }), NOW).plan).toBe("free");
    expect(entitlementOf(row({ plan: "PRO" }), NOW).plan).toBe("free");
  });

  it("a plan with trailing whitespace is free — no trimming either", () => {
    expect(entitlementOf(row({ plan: "pro " }), NOW).plan).toBe("free");
    expect(entitlementOf(row({ plan: " pro" }), NOW).plan).toBe("free");
  });

  it("a period that ended one millisecond ago is free", () => {
    expect(entitlementOf(row({ currentPeriodEnd: at(-1) }), NOW).plan).toBe("free");
  });

  it("a period ending exactly now is free — the boundary is inclusive", () => {
    expect(entitlementOf(row({ currentPeriodEnd: at(0) }), NOW).plan).toBe("free");
  });

  it("a period with one millisecond left is still Pro", () => {
    expect(entitlementOf(row({ currentPeriodEnd: at(1) }), NOW).plan).toBe("pro");
  });

  it("a row claiming pro with status 'expired' is free even with a decade left", () => {
    const e = entitlementOf(
      row({ status: "expired", currentPeriodEnd: at(3650 * DAY) }),
      NOW,
    );
    expect(e.plan).toBe("free");
    expect(e.source).toBeNull();
  });

  it.each(JUNK_SOURCES)("the garbage source %j does not grant anything extra", (source) => {
    const e = entitlementOf(row({ source }), NOW);
    expect(e.plan).toBe("pro");
    expect(e.source).toBe("paid");
  });

  it.each([null, undefined, 0, "", false, NaN])(
    "the falsey non-row %j is free",
    (stored) => {
      expect(entitlementOf(stored as never, NOW).plan).toBe("free");
    },
  );

  it.each([{}, "pro", 1, true, new Date(), () => undefined])(
    "the malformed row %j is free and does not throw",
    (stored) => {
      expect(() => entitlementOf(stored as never, NOW)).not.toThrow();
      expect(entitlementOf(stored as never, NOW).plan).toBe("free");
    },
  );

  it("a row with a pro plan and nothing else recognisable does not grant Pro quietly", () => {
    // `{ plan: "pro" }` with no status, source or period: see F3 below. The
    // point asserted here is only that it does not silently answer Pro.
    let answer: Entitlement | "threw";
    try {
      answer = entitlementOf({ plan: "pro" } as never, NOW);
    } catch {
      answer = "threw";
    }
    expect(answer === "threw" || answer.plan === "free").toBe(true);
  });

  it("freeEntitlement matches a null row exactly", () => {
    expect(freeEntitlement()).toEqual(entitlementOf(null, NOW));
  });

  it("freeEntitlement hands out a fresh object, not a shared one to poison", () => {
    const first = freeEntitlement();
    (first as { plan: Plan }).plan = "pro";
    expect(freeEntitlement().plan).toBe("free");
  });

  it("freeEntitlement grants no feature", () => {
    for (const feature of FEATURES) expect(hasFeature(freeEntitlement(), feature)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 5 — past_due: a deliberate few days of unpaid Pro                          */
/* -------------------------------------------------------------------------- */

describe("past_due keeps the entitlement until the period actually ends", () => {
  const ends = new Date("2026-12-01T00:00:00.000Z");
  const pastDue = row({ status: "past_due", currentPeriodEnd: ends });

  it("a day before the end: still Pro, and marked inGrace", () => {
    const e = entitlementOf(pastDue, new Date(ends.getTime() - DAY));
    expect(e.plan).toBe("pro");
    expect(e.inGrace).toBe(true);
  });

  it("one millisecond before the end: still Pro — nobody loses papers mid-lesson", () => {
    const e = entitlementOf(pastDue, new Date(ends.getTime() - 1));
    expect(e.plan).toBe("pro");
    expect(e.inGrace).toBe(true);
    expect(maySeeMarkscheme(e)).toBe(true);
  });

  it("exactly at the end: free", () => {
    expect(entitlementOf(pastDue, ends).plan).toBe("free");
  });

  it("one millisecond after the end: free, and no longer in grace", () => {
    const e = entitlementOf(pastDue, new Date(ends.getTime() + 1));
    expect(e.plan).toBe("free");
    expect(e.inGrace).toBe(false);
  });

  it("a day after the end: free, and the markscheme is gone", () => {
    const e = entitlementOf(pastDue, new Date(ends.getTime() + DAY));
    expect(e.plan).toBe("free");
    expect(maySeeMarkscheme(e)).toBe(false);
  });

  it("a grace period still renders a renewal date, so the tutor can see the deadline", () => {
    const e = entitlementOf(pastDue, new Date(ends.getTime() - DAY));
    expect(e.renewsOn?.toISOString()).toBe(ends.toISOString());
  });

  it("an active row is never marked inGrace", () => {
    expect(pro({ status: "active" }).inGrace).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 6 — cancelled with time left is still Pro: they paid for it                */
/* -------------------------------------------------------------------------- */

describe("cancelled with time left is still Pro", () => {
  const ends = new Date("2027-05-01T00:00:00.000Z");

  it("status 'cancelled' with months left is Pro, with endingAt set", () => {
    const e = entitlementOf(row({ status: "cancelled", currentPeriodEnd: ends }), NOW);
    expect(e.plan).toBe("pro");
    expect(e.endingAt?.toISOString()).toBe(ends.toISOString());
  });

  it("cancelAtPeriodEnd on an active row is Pro, with endingAt set", () => {
    const e = entitlementOf(row({ status: "active", cancelAtPeriodEnd: true, currentPeriodEnd: ends }), NOW);
    expect(e.plan).toBe("pro");
    expect(e.endingAt?.toISOString()).toBe(ends.toISOString());
    expect(e.inGrace).toBe(false);
  });

  it("a cancelled tutor keeps every feature until the day arrives", () => {
    const e = entitlementOf(row({ status: "cancelled", currentPeriodEnd: ends }), NOW);
    for (const feature of FEATURES) expect(hasFeature(e, feature)).toBe(true);
  });

  it("cancelled past the end is free", () => {
    expect(entitlementOf(row({ status: "cancelled", currentPeriodEnd: at(-1) }), NOW).plan).toBe("free");
  });

  it("a cancelled row is not treated as a failed payment", () => {
    expect(entitlementOf(row({ status: "cancelled", currentPeriodEnd: ends }), NOW).inGrace).toBe(false);
  });

  it("an ordinary active row has no endingAt", () => {
    expect(pro({ status: "active", cancelAtPeriodEnd: false }).endingAt).toBeNull();
  });

  it("past_due AND cancelAtPeriodEnd shows both: in grace and ending", () => {
    const e = entitlementOf(
      row({ status: "past_due", cancelAtPeriodEnd: true, currentPeriodEnd: ends }),
      NOW,
    );
    expect(e.inGrace).toBe(true);
    expect(e.endingAt?.toISOString()).toBe(ends.toISOString());
  });
});

/* -------------------------------------------------------------------------- */
/* 7 — source                                                                 */
/* -------------------------------------------------------------------------- */

describe("entitlementOf — where the plan came from", () => {
  it.each(REAL_SOURCES)("a %s source is reported as itself", (source) => {
    expect(pro({ source }).source).toBe(source);
  });

  it("an earned month and a paid term grant exactly the same features", () => {
    // A tutor who earned Pro by teaching is not a second-class subscriber.
    const earned = pro({ source: "earned" });
    const paid = pro({ source: "paid" });
    expect(earned.definition).toBe(paid.definition);
    for (const feature of FEATURES) expect(hasFeature(earned, feature)).toBe(hasFeature(paid, feature));
  });

  it("a granted (comped) plan grants the same features too", () => {
    const granted = pro({ source: "granted" });
    for (const feature of FEATURES) expect(hasFeature(granted, feature)).toBe(true);
  });

  it("a free answer never claims a source", () => {
    expect(entitlementOf(row({ plan: "free", source: "paid" }), NOW).source).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 8 — FINDINGS: the three inputs that do not fail closed                     */
/* -------------------------------------------------------------------------- */

describe("FINDINGS — pinned, not endorsed (see the file header)", () => {
  it("F1: a pro row with currentPeriodEnd null is Pro FOREVER, with no end date", () => {
    // The brief asked for free here. The guard is `!== null`, so a null period
    // is read as "never ends" rather than "unknown". Defensible for a
    // deliberate lifetime grant, dangerous for a half-written paid row.
    const e = entitlementOf(row({ currentPeriodEnd: null }), NOW);
    expect(e.plan).toBe("pro");
    expect(e.renewsOn).toBeNull();
  });

  it("F1: and it stays Pro a century later, because nothing can expire it", () => {
    const e = entitlementOf(row({ currentPeriodEnd: null }), new Date("2126-01-01T00:00:00.000Z"));
    expect(e.plan).toBe("pro");
  });

  it("F1: a cancelled row with a null period has no endingAt to show the tutor", () => {
    const e = entitlementOf(row({ status: "cancelled", currentPeriodEnd: null }), NOW);
    expect(e.plan).toBe("pro");
    expect(e.endingAt).toBeNull();
  });

  it("F1: only 'expired' can ever end a null-period row", () => {
    expect(entitlementOf(row({ status: "expired", currentPeriodEnd: null }), NOW).plan).toBe("free");
  });

  it("F2: an Invalid Date period grants Pro, because NaN <= now is false", () => {
    const e = entitlementOf(row({ currentPeriodEnd: new Date("nonsense") }), NOW);
    expect(e.plan).toBe("pro");
    expect(Number.isNaN(e.renewsOn?.getTime())).toBe(true);
  });

  it("F2: an invalid clock also grants Pro on a long-dead period", () => {
    const e = entitlementOf(row({ currentPeriodEnd: at(-3650 * DAY) }), new Date("nonsense"));
    expect(e.plan).toBe("pro");
  });

  it.each([
    ["a string, as any JSON round-trip produces", "2027-01-01T00:00:00.000Z"],
    ["a number of milliseconds", 1_800_000_000_000],
    ["absent entirely", undefined],
  ])("F3: a currentPeriodEnd that is %s THROWS instead of failing closed", (_label, value) => {
    expect(() => entitlementOf(row({ currentPeriodEnd: value as never }), NOW)).toThrow(TypeError);
  });

  it.each(["incomplete", "unpaid", "trialing", "paused", "created", ""])(
    "F5: the unrecognised gateway status %j grants Pro when a period is stored",
    (status) => {
      // `expired` is the ONLY status that refuses. Everything else is granted,
      // so the status column is a denylist of one rather than an allowlist.
      // "incomplete" and "unpaid" are real gateway states meaning the money
      // never arrived -- and whichever lane writes checkout decides whether a
      // row exists in that state with an optimistic `currentPeriodEnd`. If it
      // does, this is a free Pro term. The allowlist is in the report.
      const e = entitlementOf(row({ status, currentPeriodEnd: at(180 * DAY) }), NOW);
      expect(e.plan).toBe("pro");
      expect(maySeeMarkscheme(e)).toBe(true);
    },
  );

  it("F5: only three statuses SHOULD grant, and the contract grants more than three", () => {
    const granting = [...REAL_STATUSES, ...JUNK_STATUSES].filter(
      (status) =>
        entitlementOf(row({ status, currentPeriodEnd: at(180 * DAY) }), NOW).plan === "pro",
    );
    const shouldGrant: string[] = ["active", "past_due", "cancelled"];
    expect(granting).toEqual(expect.arrayContaining(shouldGrant));
    // The assertion that documents the gap: it grants strictly more.
    expect(granting.length).toBeGreaterThan(shouldGrant.length);
    expect(granting).not.toContain("expired");
  });

  it.each([Number.NaN, undefined])(
    "F4: a class count of %j EARNS a free month, because every NaN comparison is false",
    (classesTaughtLastMonth) => {
      // `if (classes < MIN)` is the only refusal, and every comparison with
      // NaN is false, so an unknown count falls through to the grant. An
      // aggregate that returned no row gives `undefined` here, which is the
      // realistic way this fires.
      const result = earnsProFor({
        classesTaughtLastMonth: classesTaughtLastMonth as never,
        existing: null,
        now: NOW,
      });
      expect(result.earns).toBe(true);
    },
  );

  it("F4: and the reason it gives reads as nonsense, which is the tell", () => {
    const result = earnsProFor({
      classesTaughtLastMonth: Number.NaN,
      existing: null,
      now: NOW,
    });
    expect(result.reason).toContain("NaN");
  });

  it("NOTE: renewsOn is the same Date object as the row's, so a caller can mutate the row", () => {
    const stored = row();
    expect(entitlementOf(stored, NOW).renewsOn).toBe(stored.currentPeriodEnd);
  });
});

/* -------------------------------------------------------------------------- */
/* 9 — the gates                                                              */
/* -------------------------------------------------------------------------- */

describe("hasFeature", () => {
  it.each(FEATURES)("free cannot %s", (feature) => {
    expect(hasFeature(free(), feature)).toBe(false);
  });

  it.each(FEATURES)("Pro can %s", (feature) => {
    expect(hasFeature(pro(), feature)).toBe(true);
  });

  it.each(["past-paper", "pastPapers", "", "breakout", "ia-ee", "PAST-PAPERS"])(
    "the unknown feature %j is refused rather than thrown on",
    (feature) => {
      expect(() => hasFeature(pro(), feature as never)).not.toThrow();
      expect(hasFeature(pro(), feature as never)).toBe(false);
    },
  );

  it("an expired Pro row grants nothing", () => {
    const e = entitlementOf(row({ currentPeriodEnd: at(-1) }), NOW);
    for (const feature of FEATURES) expect(hasFeature(e, feature)).toBe(false);
  });
});

describe("maySeeMarkscheme — the preview shows questions, never answers", () => {
  it("is FALSE on free even though free has a paper preview", () => {
    // The whole licence is in the markscheme. This is the assertion that stops
    // somebody "simplifying" the gate down to paperAllowance > 0.
    expect(paperAllowance(free())).toBeGreaterThan(0);
    expect(maySeeMarkscheme(free())).toBe(false);
  });

  it("is TRUE on Pro", () => {
    expect(maySeeMarkscheme(pro())).toBe(true);
  });

  it("tracks the past-papers gate exactly, on both plans", () => {
    expect(maySeeMarkscheme(free())).toBe(hasFeature(free(), "past-papers"));
    expect(maySeeMarkscheme(pro())).toBe(hasFeature(pro(), "past-papers"));
  });

  it("is FALSE the millisecond a Pro period lapses", () => {
    expect(maySeeMarkscheme(entitlementOf(row({ currentPeriodEnd: at(-1) }), NOW))).toBe(false);
  });

  it("is TRUE for an earned month, not just a paid one", () => {
    expect(maySeeMarkscheme(pro({ source: "earned" }))).toBe(true);
  });
});

describe("paperAllowance", () => {
  it("free may list a small, real number of questions", () => {
    expect(paperAllowance(free())).toBe(FREE.limits.paperPreview);
    expect(paperAllowance(free())).toBeGreaterThan(0);
    expect(Number.isFinite(paperAllowance(free()))).toBe(true);
  });

  it("Pro is Infinity, so a caller can slice without branching", () => {
    const whole = Array.from({ length: 500 }, (_, i) => i);
    expect(whole.slice(0, paperAllowance(pro()))).toHaveLength(500);
  });

  it("the free slice really is the preview length", () => {
    const whole = Array.from({ length: 500 }, (_, i) => i);
    expect(whole.slice(0, paperAllowance(free()))).toHaveLength(FREE.limits.paperPreview);
  });
});

/* -------------------------------------------------------------------------- */
/* 10 — withinLimit                                                           */
/* -------------------------------------------------------------------------- */

describe("withinLimit — the boundary, and the price in the refusal", () => {
  const KINDS = ["templates", "resources"] as const;

  it.each(KINDS)("%s: used = limit - 1 is allowed", (kind) => {
    const limit = FREE.limits[kind] as number;
    const check = withinLimit(free(), kind, limit - 1);
    expect(check.allowed).toBe(true);
    expect(check.message).toBe("");
    expect(check.limit).toBe(limit);
    expect(check.used).toBe(limit - 1);
  });

  it.each(KINDS)("%s: used = limit is refused — the limit is the count, not the index", (kind) => {
    const limit = FREE.limits[kind] as number;
    expect(withinLimit(free(), kind, limit).allowed).toBe(false);
  });

  it.each(KINDS)("%s: used > limit is refused", (kind) => {
    const limit = FREE.limits[kind] as number;
    expect(withinLimit(free(), kind, limit + 1).allowed).toBe(false);
    expect(withinLimit(free(), kind, limit + 1_000).allowed).toBe(false);
  });

  it.each(KINDS)("%s: used = 0 is allowed", (kind) => {
    expect(withinLimit(free(), kind, 0).allowed).toBe(true);
  });

  it.each(KINDS)("%s: Pro is unlimited, and says so with a null limit", (kind) => {
    const check = withinLimit(pro(), kind, 10_000_000);
    expect(check.allowed).toBe(true);
    expect(check.limit).toBeNull();
    expect(check.message).toBe("");
  });

  it.each(KINDS)("%s: Pro is allowed at every count from 0 to well past the free limit", (kind) => {
    for (let used = 0; used <= 100; used += 1) {
      expect(withinLimit(pro(), kind, used).allowed).toBe(true);
    }
  });

  it.each(KINDS)("%s: the refusal names the number the tutor has hit", (kind) => {
    const limit = FREE.limits[kind] as number;
    expect(withinLimit(free(), kind, limit).message).toContain(String(limit));
  });

  it.each(KINDS)("%s: the refusal states its own price — a paywall that does not is a dark pattern", (kind) => {
    const message = withinLimit(free(), kind, FREE.limits[kind] as number).message;
    expect(message).toContain(String(PRICE.half.amount));
    expect(message).toContain(PRICE.half.label);
  });

  it.each(KINDS)("%s: the refusal offers the free way out as well as the paid one", (kind) => {
    const message = withinLimit(free(), kind, FREE.limits[kind] as number).message;
    expect(message).toContain(String(EARNED_PRO_MIN_CLASSES));
  });

  it.each(KINDS)("%s: the refusal is a sentence, not 'Limit reached'", (kind) => {
    const message = withinLimit(free(), kind, FREE.limits[kind] as number).message;
    expect(message.length).toBeGreaterThan(40);
    expect(message).toMatch(/\.$/);
  });

  it("the two kinds are refused in their own words", () => {
    const templates = withinLimit(free(), "templates", 3).message;
    const resources = withinLimit(free(), "resources", 20).message;
    expect(templates).toContain("lesson plans");
    expect(resources).toContain("resources");
    expect(templates).not.toBe(resources);
  });

  it.each(KINDS)("%s: the check echoes back the count it was given", (kind) => {
    expect(withinLimit(free(), kind, 7).used).toBe(7);
  });

  it.each(KINDS)("%s: a NaN count is refused, not waved through", (kind) => {
    expect(withinLimit(free(), kind, Number.NaN).allowed).toBe(false);
  });

  it.each(KINDS)("%s: an infinite count is refused", (kind) => {
    expect(withinLimit(free(), kind, Number.POSITIVE_INFINITY).allowed).toBe(false);
  });

  it("NOTE: a negative count is allowed — a count below zero is a caller bug, not a breach", () => {
    expect(withinLimit(free(), "templates", -5).allowed).toBe(true);
  });

  it("an unknown kind is refused rather than thrown on", () => {
    expect(() => withinLimit(free(), "worksheets" as never, 0)).not.toThrow();
    expect(withinLimit(free(), "worksheets" as never, 0).allowed).toBe(false);
  });

  it("the boundary holds across every entitlement the matrix can produce", () => {
    const leaks = MATRIX.filter((c) => {
      const e = entitlementOf(c.row, NOW);
      const limit = e.definition.limits.templates;
      if (limit === null) return false;
      return withinLimit(e, "templates", limit).allowed || !withinLimit(e, "templates", limit - 1).allowed;
    });
    expect(offenders(leaks)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 11 — upgradeLine                                                           */
/* -------------------------------------------------------------------------- */

describe("upgradeLine", () => {
  it.each(FEATURES)("%s: says what is behind the gate", (feature) => {
    expect(upgradeLine(feature).length).toBeGreaterThan(40);
    expect(upgradeLine(feature)).toContain("Teacher Pro");
  });

  it.each(FEATURES)("%s: states the price", (feature) => {
    expect(upgradeLine(feature)).toContain(String(PRICE.half.amount));
    expect(upgradeLine(feature)).toContain(PRICE.half.label);
  });

  it.each(FEATURES)("%s: states the per-month equivalent rather than leaving the sum to the tutor", (feature) => {
    expect(upgradeLine(feature)).toContain(String(perMonth("triennial")));
  });

  it.each(FEATURES)("%s: offers the earned month as well as the paid term", (feature) => {
    expect(upgradeLine(feature)).toContain(String(EARNED_PRO_MIN_CLASSES));
  });

  it("every gate argues its own case — no two lines are identical", () => {
    const lines = FEATURES.map(upgradeLine);
    expect(new Set(lines).size).toBe(FEATURES.length);
  });

  it("the price is never hardcoded away from PRICE", () => {
    // If somebody types a rupee figure into the copy, this catches the day the
    // price changes and the copy does not.
    for (const feature of FEATURES) {
      const rupees = [...upgradeLine(feature).matchAll(/₹(\d[\d,]*)/g)].map((m) =>
        Number(m[1].replace(/,/g, "")),
      );
      expect(rupees.length).toBeGreaterThan(0);
      for (const amount of rupees) {
        expect([PRICE.half.amount, PRICE.year.amount, PRICE.triennial.amount, ...INTERVALS.map(perMonth)]).toContain(amount);
      }
    }
  });

  it("NOTE: an unknown feature renders 'undefined' rather than throwing", () => {
    expect(() => upgradeLine("worksheets" as never)).not.toThrow();
    expect(upgradeLine("worksheets" as never)).toContain("undefined");
  });
});

/* -------------------------------------------------------------------------- */
/* 12 — earning it by teaching                                                */
/* -------------------------------------------------------------------------- */

describe("earnsProFor", () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  const THIS_MONTH = "2026-11";

  it("one class under the bar refuses", () => {
    const result = earnsProFor({ classesTaughtLastMonth: EARNED_PRO_MIN_CLASSES - 1, existing: null, now });
    expect(result.earns).toBe(false);
  });

  it("the refusal says how many were taught and how many were needed", () => {
    const result = earnsProFor({ classesTaughtLastMonth: 5, existing: null, now });
    expect(result.reason).toContain("5");
    expect(result.reason).toContain(String(EARNED_PRO_MIN_CLASSES));
  });

  it("zero classes refuses", () => {
    expect(earnsProFor({ classesTaughtLastMonth: 0, existing: null, now }).earns).toBe(false);
  });

  it("exactly the bar earns — the threshold is inclusive", () => {
    expect(earnsProFor({ classesTaughtLastMonth: EARNED_PRO_MIN_CLASSES, existing: null, now }).earns).toBe(true);
  });

  it("well over the bar earns", () => {
    expect(earnsProFor({ classesTaughtLastMonth: 200, existing: null, now }).earns).toBe(true);
  });

  it("the month returned is this month, even when refusing", () => {
    expect(earnsProFor({ classesTaughtLastMonth: 0, existing: null, now }).month).toBe(THIS_MONTH);
    expect(earnsProFor({ classesTaughtLastMonth: 99, existing: null, now }).month).toBe(THIS_MONTH);
  });

  it("already granted this month refuses — the job retries, and a double grant is free money", () => {
    const existing = row({ source: "earned", earnedForMonth: THIS_MONTH });
    const result = earnsProFor({ classesTaughtLastMonth: 99, existing, now });
    expect(result.earns).toBe(false);
    expect(result.reason).toMatch(/already granted/i);
  });

  it("running it ten times in a row grants once", () => {
    const existing = row({ source: "earned", earnedForMonth: THIS_MONTH });
    for (let i = 0; i < 10; i += 1) {
      expect(earnsProFor({ classesTaughtLastMonth: 99, existing, now }).earns).toBe(false);
    }
  });

  it("granted for LAST month earns again this month", () => {
    const existing = row({ source: "earned", earnedForMonth: previousMonthKey(now) });
    expect(earnsProFor({ classesTaughtLastMonth: 99, existing, now }).earns).toBe(true);
  });

  it("an earned row with no month stamp earns — nothing says it was granted", () => {
    const existing = row({ source: "earned", earnedForMonth: null });
    expect(earnsProFor({ classesTaughtLastMonth: 99, existing, now }).earns).toBe(true);
  });

  it("a month stamp from another source does not block the grant", () => {
    // Only `source === "earned"` means "we gave them this month".
    const existing = row({ source: "granted", earnedForMonth: THIS_MONTH });
    expect(earnsProFor({ classesTaughtLastMonth: 99, existing, now }).earns).toBe(true);
  });

  it("an active PAID subscription is never overwritten — the month is added instead", () => {
    const existing = row({ source: "paid", status: "active" });
    const result = earnsProFor({ classesTaughtLastMonth: 12, existing, now });
    expect(result.earns).toBe(true);
    expect(result.reason).toMatch(/added to the end of the paid term/i);
  });

  it.each(["active", "past_due", "cancelled"] as const)(
    "a paid row with status %s gets the month added, not replaced",
    (status) => {
      const result = earnsProFor({
        classesTaughtLastMonth: 12,
        existing: row({ source: "paid", status }),
        now,
      });
      expect(result.earns).toBe(true);
      expect(result.reason).toMatch(/added to the end of the paid term/i);
    },
  );

  it("a paid row that already expired is a plain grant, not an extension", () => {
    const result = earnsProFor({
      classesTaughtLastMonth: 12,
      existing: row({ source: "paid", status: "expired" }),
      now,
    });
    expect(result.earns).toBe(true);
    expect(result.reason).not.toMatch(/added to the end/i);
  });

  it("a tutor who met the bar is never told 'you are already on a paid plan' and given nothing", () => {
    // Earning a reward and receiving nothing is worse than never being offered
    // one. Across every existing-row shape, meeting the bar earns something
    // unless it was already granted for this very month.
    const shapes: StoredSubscription[] = [
      null,
      row({ source: "paid", status: "active" }),
      row({ source: "paid", status: "past_due" }),
      row({ source: "paid", status: "cancelled" }),
      row({ source: "paid", status: "expired" }),
      row({ source: "granted" }),
      row({ source: "earned", earnedForMonth: "2026-10" }),
      row({ plan: "free", source: "paid" }),
    ];
    for (const existing of shapes) {
      expect(earnsProFor({ classesTaughtLastMonth: 99, existing, now }).earns).toBe(true);
    }
  });

  it.each([{}, { source: null }, { source: 1 }, { earnedForMonth: 7 }])(
    "a malformed existing row %j does not throw",
    (existing) => {
      expect(() =>
        earnsProFor({ classesTaughtLastMonth: 99, existing: existing as never, now }),
      ).not.toThrow();
    },
  );

  it("every reason is a sentence, so it can go straight in an audit log", () => {
    for (const classes of [0, 1, 7, 8, 99]) {
      for (const existing of [null, row({ source: "paid" }), row({ source: "earned", earnedForMonth: "2026-11" })]) {
        const reason = earnsProFor({ classesTaughtLastMonth: classes, existing, now }).reason;
        expect(reason.trim().length).toBeGreaterThan(10);
        expect(reason).toMatch(/\.$/);
      }
    }
  });

  it("a negative class count refuses rather than wrapping round", () => {
    expect(earnsProFor({ classesTaughtLastMonth: -50, existing: null, now }).earns).toBe(false);
  });

  it("a null class count refuses, because null coerces to zero", () => {
    expect(earnsProFor({ classesTaughtLastMonth: null as never, existing: null, now }).earns).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 13 — month keys, in UTC, everywhere                                        */
/* -------------------------------------------------------------------------- */

describe("monthKey and previousMonthKey are UTC, whatever zone the server is in", () => {
  /**
   * `toISOString` is UTC by definition, so this is an oracle that does not
   * depend on the process zone — unlike re-deriving the key with the same
   * `getUTC*` calls the implementation uses.
   */
  const SWEEP = [
    "2026-01-01T00:00:00.000Z",
    "2025-12-31T23:59:59.999Z",
    "2026-02-28T23:59:59.999Z",
    "2026-03-01T00:00:00.000Z",
    "2024-02-29T12:00:00.000Z",
    "2026-03-08T06:59:59.999Z", // one ms before US DST starts
    "2026-03-08T07:00:00.000Z", // US DST starts
    "2026-11-01T05:59:59.999Z", // one ms before US DST ends
    "2026-11-01T06:00:00.000Z", // US DST ends
    "2026-03-29T00:59:59.999Z", // EU DST starts
    "2026-10-25T01:00:00.000Z", // EU DST ends
    "2026-06-30T23:30:00.000Z",
    "2026-07-01T00:30:00.000Z",
    "2026-10-31T23:30:00.000Z", // 1 Nov in IST — the one that bites
    "2026-12-31T18:45:00.000Z", // 1 Jan in IST and in NZ
  ];

  it.each(SWEEP)("monthKey(%s) is the UTC month", (iso) => {
    expect(monthKey(new Date(iso))).toBe(iso.slice(0, 7));
  });

  it("monthKey pads a single-digit month to two", () => {
    expect(monthKey(new Date("2026-03-15T00:00:00.000Z"))).toBe("2026-03");
    expect(monthKey(new Date("2026-09-15T00:00:00.000Z"))).toBe("2026-09");
  });

  it("monthKey is always exactly YYYY-MM", () => {
    for (const iso of SWEEP) expect(monthKey(new Date(iso))).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });

  it("the last millisecond of a UTC month and the first of the next differ", () => {
    expect(monthKey(new Date("2026-10-31T23:59:59.999Z"))).toBe("2026-10");
    expect(monthKey(new Date("2026-11-01T00:00:00.000Z"))).toBe("2026-11");
  });

  it("a UTC instant whose IST date is the next month still keys to the UTC month", () => {
    // 2026-10-31T23:30Z is 2026-11-01 05:00 IST. Local getters would say
    // November and hand that tutor a second free month.
    expect(monthKey(new Date("2026-10-31T23:30:00.000Z"))).toBe("2026-10");
  });

  it("a UTC instant whose US date is the previous month still keys to the UTC month", () => {
    // 2026-11-01T02:00Z is 2026-10-31 22:00 EDT.
    expect(monthKey(new Date("2026-11-01T02:00:00.000Z"))).toBe("2026-11");
  });

  it("January's previous month is December of the PRIOR year", () => {
    expect(previousMonthKey(new Date("2026-01-15T12:00:00.000Z"))).toBe("2025-12");
    expect(previousMonthKey(new Date("2026-01-01T00:00:00.000Z"))).toBe("2025-12");
    expect(previousMonthKey(new Date("2026-01-31T23:59:59.999Z"))).toBe("2025-12");
  });

  it.each([
    ["2026-01-15T12:00:00.000Z", "2025-12"],
    ["2026-02-15T12:00:00.000Z", "2026-01"],
    ["2026-03-15T12:00:00.000Z", "2026-02"],
    ["2026-04-15T12:00:00.000Z", "2026-03"],
    ["2026-05-15T12:00:00.000Z", "2026-04"],
    ["2026-06-15T12:00:00.000Z", "2026-05"],
    ["2026-07-15T12:00:00.000Z", "2026-06"],
    ["2026-08-15T12:00:00.000Z", "2026-07"],
    ["2026-09-15T12:00:00.000Z", "2026-08"],
    ["2026-10-15T12:00:00.000Z", "2026-09"],
    ["2026-11-15T12:00:00.000Z", "2026-10"],
    ["2026-12-15T12:00:00.000Z", "2026-11"],
    ["2027-01-15T12:00:00.000Z", "2026-12"],
  ])("previousMonthKey(%s) is %s", (iso, expected) => {
    expect(previousMonthKey(new Date(iso))).toBe(expected);
  });

  it("previousMonthKey on the 31st does not overflow back into the same month", () => {
    // The classic bug: 31 March minus one month is 31 February, which JS
    // resolves to 3 March. Anchoring on day 1 is what avoids it.
    expect(previousMonthKey(new Date("2026-03-31T12:00:00.000Z"))).toBe("2026-02");
    expect(previousMonthKey(new Date("2026-05-31T12:00:00.000Z"))).toBe("2026-04");
    expect(previousMonthKey(new Date("2026-07-31T12:00:00.000Z"))).toBe("2026-06");
    expect(previousMonthKey(new Date("2026-10-31T12:00:00.000Z"))).toBe("2026-09");
  });

  it("previousMonthKey of 29 Feb in a leap year is January", () => {
    expect(previousMonthKey(new Date("2024-02-29T12:00:00.000Z"))).toBe("2024-01");
  });

  it("previousMonthKey across a DST boundary is still the UTC previous month", () => {
    expect(previousMonthKey(new Date("2026-11-01T05:00:00.000Z"))).toBe("2026-10");
    expect(previousMonthKey(new Date("2026-03-08T07:00:00.000Z"))).toBe("2026-02");
  });

  it("previousMonthKey of an instant that is next month in IST is still this month minus one", () => {
    // 2026-10-31T23:30Z is 1 Nov in IST: local getters would answer 2026-10.
    expect(previousMonthKey(new Date("2026-10-31T23:30:00.000Z"))).toBe("2026-09");
  });

  it("previousMonthKey of an instant that is next year in IST is still December", () => {
    // 2026-12-31T18:45Z is 1 Jan 2027 in IST: local getters would answer 2026-12.
    expect(previousMonthKey(new Date("2026-12-31T18:45:00.000Z"))).toBe("2026-11");
  });

  it("previousMonthKey walks backwards one month at a time, for 36 months", () => {
    let key = monthKey(new Date("2027-01-15T00:00:00.000Z"));
    const seen = new Set<string>([key]);
    let cursor = new Date("2027-01-15T00:00:00.000Z");
    for (let i = 0; i < 36; i += 1) {
      key = previousMonthKey(cursor);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      cursor = new Date(`${key}-15T00:00:00.000Z`);
    }
    expect(seen.size).toBe(37);
  });

  it("monthKey does not mutate the date it was given", () => {
    const date = new Date("2026-11-14T12:00:00.000Z");
    monthKey(date);
    previousMonthKey(date);
    expect(date.toISOString()).toBe("2026-11-14T12:00:00.000Z");
  });

  it("NOTE: an invalid date keys to 'NaN-NaN' rather than throwing", () => {
    expect(monthKey(new Date("nonsense"))).toBe("NaN-NaN");
  });
});

/* -------------------------------------------------------------------------- */
/* 14 — period arithmetic                                                     */
/* -------------------------------------------------------------------------- */

describe("paidPeriodEnd", () => {
  it.each(INTERVALS)("%s adds exactly the months the term is sold as", (interval) => {
    const end = paidPeriodEnd(new Date("2026-01-15T00:00:00.000Z"), interval);
    const expected = new Date(Date.UTC(2026, 0 + PRICE[interval].months, 15));
    expect(end.toISOString()).toBe(expected.toISOString());
  });

  it("a 1-year term from 15 Jan 2026 ends 15 Jan 2027", () => {
    expect(paidPeriodEnd(new Date("2026-01-15T00:00:00.000Z"), "year").toISOString()).toBe(
      "2027-01-15T00:00:00.000Z",
    );
  });

  it("a 6-month term from 15 Jan 2026 ends 15 Jul 2026", () => {
    expect(paidPeriodEnd(new Date("2026-01-15T00:00:00.000Z"), "half").toISOString()).toBe(
      "2026-07-15T00:00:00.000Z",
    );
  });

  it("a 3-year term from 15 Jan 2026 ends 15 Jan 2029", () => {
    expect(paidPeriodEnd(new Date("2026-01-15T00:00:00.000Z"), "triennial").toISOString()).toBe(
      "2029-01-15T00:00:00.000Z",
    );
  });

  it("29 Feb in a leap year + 1 year lands on 1 March, not 28 Feb", () => {
    // JS overflows rather than clamping, which errs a day in the tutor's
    // favour. That is the correct direction for a billing boundary to be
    // wrong in, and it is asserted here so nobody "fixes" it into a clamp.
    expect(paidPeriodEnd(new Date("2024-02-29T00:00:00.000Z"), "year").toISOString()).toBe(
      "2025-03-01T00:00:00.000Z",
    );
  });

  it("29 Feb + 3 years lands on 1 March 2027", () => {
    expect(paidPeriodEnd(new Date("2024-02-29T00:00:00.000Z"), "triennial").toISOString()).toBe(
      "2027-03-01T00:00:00.000Z",
    );
  });

  it("29 Feb + 6 months is an ordinary 29 August", () => {
    expect(paidPeriodEnd(new Date("2024-02-29T00:00:00.000Z"), "half").toISOString()).toBe(
      "2024-08-29T00:00:00.000Z",
    );
  });

  it("31 Aug + 6 months overflows past February into March", () => {
    expect(paidPeriodEnd(new Date("2026-08-31T00:00:00.000Z"), "half").toISOString()).toBe(
      "2027-03-03T00:00:00.000Z",
    );
  });

  it("31 Jan + 6 months is an ordinary 31 July", () => {
    expect(paidPeriodEnd(new Date("2026-01-31T00:00:00.000Z"), "half").toISOString()).toBe(
      "2026-07-31T00:00:00.000Z",
    );
  });

  it("the overflow always errs late, never early — a term is never shortened", () => {
    const starts = [
      "2026-01-28",
      "2026-01-29",
      "2026-01-30",
      "2026-01-31",
      "2024-02-29",
      "2026-03-31",
      "2026-05-31",
      "2026-08-31",
      "2026-10-31",
      "2026-12-31",
    ];
    for (const day of starts) {
      for (const interval of INTERVALS) {
        const start = new Date(`${day}T09:30:00.000Z`);
        const end = paidPeriodEnd(start, interval);
        const monthsApart =
          (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
          (end.getUTCMonth() - start.getUTCMonth());
        // Either the exact month count, or one further on because the day
        // overflowed. Never fewer months than were paid for.
        expect(monthsApart).toBeGreaterThanOrEqual(PRICE[interval].months);
        expect(monthsApart).toBeLessThanOrEqual(PRICE[interval].months + 1);
        expect(end.getTime()).toBeGreaterThan(start.getTime());
      }
    }
  });

  it("the time of day survives, so a term ends at the hour it was bought", () => {
    const end = paidPeriodEnd(new Date("2026-04-10T17:45:13.250Z"), "year");
    expect(end.toISOString()).toBe("2027-04-10T17:45:13.250Z");
  });

  it("does not mutate the start date it was handed", () => {
    const start = new Date("2026-01-15T00:00:00.000Z");
    paidPeriodEnd(start, "triennial");
    expect(start.toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });

  it("the end is always after the start, for every term", () => {
    for (const interval of INTERVALS) {
      const start = new Date("2026-11-14T12:00:00.000Z");
      expect(paidPeriodEnd(start, interval).getTime()).toBeGreaterThan(start.getTime());
    }
  });
});

describe("earnedPeriodEnd", () => {
  it("is the first instant of the following month, in UTC", () => {
    expect(earnedPeriodEnd(new Date("2026-11-14T12:00:00.000Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("rolls into the next year from December", () => {
    expect(earnedPeriodEnd(new Date("2026-12-31T23:59:59.999Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  it("from January lands on 1 February, leap year or not", () => {
    expect(earnedPeriodEnd(new Date("2024-01-10T00:00:00.000Z")).toISOString()).toBe(
      "2024-02-01T00:00:00.000Z",
    );
  });

  it("from 29 February lands on 1 March", () => {
    expect(earnedPeriodEnd(new Date("2024-02-29T23:00:00.000Z")).toISOString()).toBe(
      "2024-03-01T00:00:00.000Z",
    );
  });

  it("is always midnight on the first, so one sweep query expires the whole cohort", () => {
    for (let month = 0; month < 12; month += 1) {
      const end = earnedPeriodEnd(new Date(Date.UTC(2026, month, 17, 13, 24, 55, 123)));
      expect(end.getUTCDate()).toBe(1);
      expect(end.getUTCHours()).toBe(0);
      expect(end.getUTCMinutes()).toBe(0);
      expect(end.getUTCSeconds()).toBe(0);
      expect(end.getUTCMilliseconds()).toBe(0);
    }
  });

  it("every day of a month earns the same end date", () => {
    const ends = new Set<string>();
    for (let day = 1; day <= 30; day += 1) {
      ends.add(earnedPeriodEnd(new Date(Date.UTC(2026, 10, day, 6, 0, 0))).toISOString());
    }
    expect([...ends]).toEqual(["2026-12-01T00:00:00.000Z"]);
  });

  it("is always in the future", () => {
    for (let month = 0; month < 12; month += 1) {
      const now = new Date(Date.UTC(2026, month, 28, 23, 59, 59, 999));
      expect(earnedPeriodEnd(now).getTime()).toBeGreaterThan(now.getTime());
    }
  });

  it("NOTE: a grant late in the month is short — the job must run at the start of one", () => {
    const now = new Date("2026-11-30T23:00:00.000Z");
    const end = earnedPeriodEnd(now);
    expect(end.getTime() - now.getTime()).toBeLessThan(2 * DAY);
  });
});

describe("extendByEarnedMonth — a paid term is extended, never replaced", () => {
  const now = new Date("2026-11-14T12:00:00.000Z");

  it("extends from the end of a paid term that still has time left", () => {
    const end = extendByEarnedMonth(new Date("2027-06-10T00:00:00.000Z"), now);
    expect(end.toISOString()).toBe("2027-07-10T00:00:00.000Z");
  });

  it("extends from now when there is no period stored", () => {
    expect(extendByEarnedMonth(null, now).toISOString()).toBe("2026-12-14T12:00:00.000Z");
  });

  it("extends from now when the stored period already lapsed — never a month in the past", () => {
    expect(extendByEarnedMonth(new Date("2020-01-01T00:00:00.000Z"), now).toISOString()).toBe(
      "2026-12-14T12:00:00.000Z",
    );
  });

  it("a period ending exactly now extends from now", () => {
    expect(extendByEarnedMonth(new Date(now), now).toISOString()).toBe("2026-12-14T12:00:00.000Z");
  });

  it("a period with one millisecond left extends from that millisecond", () => {
    const end = extendByEarnedMonth(new Date(now.getTime() + 1), now);
    expect(end.toISOString()).toBe("2026-12-14T12:00:00.001Z");
  });

  it("31 Jan + one month overflows to 3 March in a non-leap year", () => {
    // 31 February does not exist; JS resolves it forward. Stated as a test so
    // the behaviour is a decision rather than a surprise.
    expect(
      extendByEarnedMonth(new Date("2026-01-31T00:00:00.000Z"), new Date("2026-01-01T00:00:00.000Z"))
        .toISOString(),
    ).toBe("2026-03-03T00:00:00.000Z");
  });

  it("31 Jan + one month overflows to 2 March in a leap year", () => {
    expect(
      extendByEarnedMonth(new Date("2024-01-31T00:00:00.000Z"), new Date("2024-01-01T00:00:00.000Z"))
        .toISOString(),
    ).toBe("2024-03-02T00:00:00.000Z");
  });

  it("29 Feb + one month is an ordinary 29 March", () => {
    expect(
      extendByEarnedMonth(new Date("2024-02-29T00:00:00.000Z"), new Date("2024-02-01T00:00:00.000Z"))
        .toISOString(),
    ).toBe("2024-03-29T00:00:00.000Z");
  });

  it("31 Dec + one month rolls into the next year", () => {
    expect(
      extendByEarnedMonth(new Date("2026-12-31T00:00:00.000Z"), new Date("2026-12-01T00:00:00.000Z"))
        .toISOString(),
    ).toBe("2027-01-31T00:00:00.000Z");
  });

  it("the result is always later than both the old end and now", () => {
    const cases: (Date | null)[] = [
      null,
      new Date("2020-01-01T00:00:00.000Z"),
      new Date(now),
      new Date(now.getTime() + 1),
      new Date("2029-08-31T00:00:00.000Z"),
    ];
    for (const currentEnd of cases) {
      const end = extendByEarnedMonth(currentEnd, now);
      expect(end.getTime()).toBeGreaterThan(now.getTime());
      if (currentEnd) expect(end.getTime()).toBeGreaterThan(currentEnd.getTime());
    }
  });

  it("twelve earned months in a row keep moving the end outwards", () => {
    let end = extendByEarnedMonth(null, now);
    for (let i = 0; i < 12; i += 1) {
      const next = extendByEarnedMonth(end, now);
      expect(next.getTime()).toBeGreaterThan(end.getTime());
      end = next;
    }
    expect(end.getUTCFullYear()).toBe(2027);
  });

  it("does not mutate either date it was handed", () => {
    const currentEnd = new Date("2027-06-10T00:00:00.000Z");
    const clock = new Date(now);
    extendByEarnedMonth(currentEnd, clock);
    expect(currentEnd.toISOString()).toBe("2027-06-10T00:00:00.000Z");
    expect(clock.toISOString()).toBe(now.toISOString());
  });

  it("an extended paid term still reads as Pro from a paid source", () => {
    const existing = row({ source: "paid", status: "active", currentPeriodEnd: new Date("2027-06-10T00:00:00.000Z") });
    const extended = extendByEarnedMonth(existing.currentPeriodEnd, now);
    const e = entitlementOf({ ...existing, currentPeriodEnd: extended }, now);
    expect(e.plan).toBe("pro");
    expect(e.source).toBe("paid");
    expect(e.renewsOn?.toISOString()).toBe("2027-07-10T00:00:00.000Z");
  });
});

/* -------------------------------------------------------------------------- */
/* 15 — the guard on the product rule                                         */
/* -------------------------------------------------------------------------- */

describe("ALWAYS_FREE and Feature must never overlap", () => {
  /**
   * The literal test — no Feature slug appears in the always-free list — is
   * necessary but weak, because one is a slug and the other is prose. The
   * table below is the real guard: each concept that must never be gated, the
   * phrase that proves it is still promised in `ALWAYS_FREE`, and the patterns
   * no gate slug may ever match.
   */
  const PROTECTED: { concept: string; promised: RegExp; neverGated: RegExp }[] = [
    { concept: "the timetable", promised: /timetable/i, neverGated: /timetable|schedule|classes/i },
    { concept: "availability and self-booking", promised: /availability/i, neverGated: /availab|booking|time.?off/i },
    { concept: "attendance", promised: /attendance/i, neverGated: /attendance/i },
    { concept: "lesson notes and homework", promised: /lesson notes/i, neverGated: /lesson-?notes|homework|notes/i },
    { concept: "parent reports", promised: /parent reports/i, neverGated: /parent|report/i },
    { concept: "earnings and payouts", promised: /earnings/i, neverGated: /earning|payout|invoice|statement|ledger/i },
    { concept: "the request feed and proposals", promised: /request feed/i, neverGated: /request|proposal|job.?board/i },
    { concept: "students and messages", promised: /messages/i, neverGated: /student|message|thread|support/i },
    { concept: "reviews and the public page", promised: /reviews/i, neverGated: /review|standing|public.?page/i },
    { concept: "the Studio", promised: /Studio/, neverGated: /studio|video|screen.?share|whiteboard|graphing|chat|doubt|poll|recap|whisper|lobby/i },
  ];

  it("no gated feature slug appears anywhere in the always-free list", () => {
    const prose = ALWAYS_FREE.join(" | ").toLowerCase();
    for (const feature of FEATURES) expect(prose).not.toContain(feature);
  });

  it.each(PROTECTED)("$concept is still promised in ALWAYS_FREE", ({ promised }) => {
    expect(ALWAYS_FREE.some((item) => promised.test(item))).toBe(true);
  });

  it.each(PROTECTED)("$concept is not gateable — no Feature matches it", ({ neverGated }) => {
    const gated = FEATURES.filter((feature) => neverGated.test(feature));
    expect(gated).toEqual([]);
  });

  it.each(PROTECTED)("$concept does not appear in any upgrade line either", ({ neverGated }) => {
    // A gate that is only in the copy is still a gate as far as a tutor is
    // concerned. "Teacher Pro" and "classes" are the two allowed words.
    for (const feature of FEATURES) {
      const line = upgradeLine(feature).replace(/Teacher Pro/g, "").replace(/classes/g, "");
      expect(neverGated.test(line)).toBe(false);
    }
  });

  it("every gate is content IBGram licences, storage, or a power feature — all five accounted for", () => {
    // If a sixth Feature appears, this list and the typecheck above both fail,
    // which is the moment to ask whether it moves money into IBGram.
    expect([...FEATURES].sort()).toEqual(
      [
        "breakout-rooms",
        "ia-ee-document",
        "past-papers",
        "unlimited-resources",
        "unlimited-templates",
      ].sort(),
    );
  });

  it("the always-free list is not empty and is all real sentences", () => {
    expect(ALWAYS_FREE.length).toBeGreaterThanOrEqual(10);
    for (const item of ALWAYS_FREE) expect(item.trim().length).toBeGreaterThan(10);
  });

  it("nothing is listed twice in ALWAYS_FREE", () => {
    expect(new Set(ALWAYS_FREE).size).toBe(ALWAYS_FREE.length);
  });

  it("a free tutor can do every always-free thing — there is no gate to check", () => {
    // Restated as behaviour: the free definition has no features at all, so no
    // caller can accidentally gate one of the ten.
    expect(FREE.features).toHaveLength(0);
    expect(free().plan).toBe("free");
    expect(free().definition.features).toHaveLength(0);
  });
});
