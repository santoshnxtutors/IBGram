import { describe, expect, it } from "vitest";

import { CheckoutError } from "@/lib/student/checkout";
import {
  MAX_CUSTOM_SESSIONS,
  MIN_CUSTOM_SESSIONS,
  PAID_PLANS,
  PLANS,
  discountPercentFor,
  quoteCustom,
  validDaysFor,
  hasUsableRate,
  planById,
  quoteAllPlans,
  quotePlan,
} from "../plans";

/**
 * The price a parent is shown must be the price they are charged, and it must
 * add up.
 *
 * `/payment` used to say "Enter any amount". Every test here exists because
 * replacing that with a derived price introduces a different failure: a
 * number that is *almost* right. Almost-right money is worse than a text box,
 * because a text box does not pretend.
 */

const START = new Date("2026-04-01T00:00:00.000Z");
const TUTOR = { hourlyRate: "2500", currency: "INR" };

describe("whether a tutor can be sold at all", () => {
  it("refuses a tutor with no rate instead of quoting zero", () => {
    /**
     * The quiet disaster this prevents: a page that renders "Free" or "₹0"
     * for a misconfigured tutor. Somebody clicks it, and now there is a paid
     * booking with no money behind it and a tutor expecting to be paid.
     */
    for (const rate of [null, undefined, 0, "0", "", "abc", Number.NaN, -500]) {
      expect(hasUsableRate({ hourlyRate: rate as never, currency: "INR" })).toBe(false);
      expect(() => quotePlan({ hourlyRate: rate as never, currency: "INR" }, PAID_PLANS[0]!, START)).toThrow(
        CheckoutError,
      );
    }
    expect(quoteAllPlans({ hourlyRate: null, currency: "INR" }, START)).toEqual([]);
  });

  it("accepts a real rate, as a number or as the Decimal string a loader gives", () => {
    expect(hasUsableRate({ hourlyRate: 2500, currency: "INR" })).toBe(true);
    expect(hasUsableRate({ hourlyRate: "2500.00", currency: "INR" })).toBe(true);
  });
});

describe("the price", () => {
  it("is the tutor's rate times the sessions, not a number somebody typed", () => {
    const starter = quotePlan(TUTOR, planById("starter")!, START);
    expect(starter.quote.sessions).toBe(4);
    expect(starter.quote.subtotal).toBe("10000.00");
    expect(starter.quote.discount).toBe("0.00");
    expect(starter.quote.total).toBe("10000.00");
  });

  it("hands the gateway an integer in minor units", () => {
    // A float here is a charge that is off by a paisa, which reconciles to a
    // mismatch nobody can explain six weeks later.
    const starter = quotePlan(TUTOR, planById("starter")!, START);
    expect(starter.quote.amountMinor).toBe(1_000_000);
    expect(Number.isInteger(starter.quote.amountMinor)).toBe(true);
  });

  it("discounts the longer plans, and says so on the line", () => {
    const standard = quotePlan(TUTOR, planById("standard")!, START);
    expect(standard.quote.subtotal).toBe("30000.00");
    expect(standard.quote.discount).toBe("1500.00");
    expect(standard.quote.total).toBe("28500.00");
    // The label is what the parent reads, so it names the reason.
    expect(standard.quote.applied[0]?.label).toMatch(/5% off for booking 12 lessons/);
  });

  it("adds up: per-lesson times sessions never exceeds the total", () => {
    /**
     * The assertion that makes the page trustworthy.
     *
     * A per-lesson figure derived by rounding UP multiplies back to more than
     * the total, and a parent who checks the arithmetic finds the platform
     * overstating its own price. Dropping the remainder means the figure can
     * be a paisa light and never a paisa heavy.
     */
    for (const rate of ["2500", "1999", "1333.33", "777.77", "100000"]) {
      for (const quoted of quoteAllPlans({ hourlyRate: rate, currency: "INR" }, START)) {
        const per = Number(quoted.perSession);
        const total = Number(quoted.quote.total);
        expect(per * quoted.plan.sessions).toBeLessThanOrEqual(total + 0.005);
        // And it must not be wildly light either — within one session's worth
        // of rounding, which is at most one minor unit per session.
        expect(per * quoted.plan.sessions).toBeGreaterThan(total - quoted.plan.sessions * 0.01 - 0.005);
      }
    }
  });

  it("derives per-lesson from the DISCOUNTED total, not from the rate", () => {
    // Showing the undiscounted rate beside a discounted total is the oldest
    // misleading price on the internet.
    const intensive = quotePlan(TUTOR, planById("intensive")!, START);
    expect(Number(intensive.perSession)).toBeLessThan(2500);
    expect(intensive.perSession).toBe("2250.00");
  });

  it("never divides through a float", () => {
    // 2999.97 / 3 is 999.9899999999999 in IEEE 754. This is the shape of
    // input that exposes it.
    const quoted = quotePlan({ hourlyRate: "999.99", currency: "INR" }, planById("starter")!, START);
    expect(quoted.quote.total).toBe("3999.96");
    expect(quoted.perSession).toBe("999.99");
  });
});

describe("validity", () => {
  it("gives every plan an expiry a parent is shown up front", () => {
    /**
     * An expiry nobody was shown is an expiry they will dispute, and they
     * will be right. `validDays` is on the plan, visible on the card, and it
     * is what becomes `TuitionPackage.expiresAt`.
     */
    for (const plan of PLANS) {
      expect(plan.validDays).toBeGreaterThan(0);
    }

    const standard = quotePlan(TUTOR, planById("standard")!, START);
    expect(standard.expiresAt.toISOString().slice(0, 10)).toBe("2026-07-30");
  });

  it("keeps the demo short, so it cannot sit on a calendar for a term", () => {
    const demo = planById("demo")!;
    expect(demo.free).toBe(true);
    expect(demo.validDays).toBeLessThanOrEqual(30);
  });

  it("refuses an unreal start date rather than expiring in 1970", () => {
    expect(() => quotePlan(TUTOR, PAID_PLANS[0]!, new Date("nonsense"))).toThrow(CheckoutError);
  });

  it("gives a longer plan a longer life", () => {
    // 24 lessons valid for the same 45 days as 4 is a package nobody can use.
    const days = PAID_PLANS.map((plan) => plan.validDays);
    expect([...days].sort((a, b) => a - b)).toEqual(days);
  });
});

describe("the catalogue", () => {
  it("keeps the free demo out of checkout", () => {
    // A free trial must never reach a payment gateway.
    expect(PAID_PLANS.some((plan) => plan.free)).toBe(false);
    expect(PAID_PLANS.map((plan) => plan.id)).not.toContain("demo");
    expect(quoteAllPlans(TUTOR, START)).toHaveLength(PAID_PLANS.length);
  });

  it("gets cheaper per lesson as the commitment grows", () => {
    // If it does not, the discount ladder is decoration and the longer plans
    // are just a bigger bill.
    const per = quoteAllPlans(TUTOR, START).map((quoted) => Number(quoted.perSession));
    for (let at = 1; at < per.length; at += 1) {
      expect(per[at]!).toBeLessThanOrEqual(per[at - 1]!);
    }
  });

  it("keeps the discount ladder shallow enough to be honest", () => {
    // A 30% "intensive" discount reads as a markup on the smaller plans —
    // and it is one.
    for (const plan of PLANS) {
      expect(plan.discountPercent).toBeLessThanOrEqual(15);
      expect(plan.discountPercent).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns null for an unknown plan rather than a default", () => {
    // A bad `?plan=` in a URL must not silently sell the cheapest one.
    expect(planById("")).toBeNull();
    expect(planById("enterprise")).toBeNull();
    expect(planById("DEMO")).toBeNull();
  });

  it("has no duplicate ids", () => {
    expect(new Set(PLANS.map((plan) => plan.id)).size).toBe(PLANS.length);
  });
});

describe("a custom number of lessons", () => {
  it("charges the SAME as the named plan for the same count", () => {
    /**
     * The assertion that stops two pricing ladders existing.
     *
     * Somebody who types 12 into the custom field and somebody who presses
     * the "12 lessons" card must pay the same. If they do not, the cheaper
     * route is a bug report — and a fair one.
     */
    for (const plan of PAID_PLANS) {
      const named = quotePlan(TUTOR, plan, START);
      const custom = quoteCustom(TUTOR, plan.sessions, START);
      expect(custom.quote.total, `${plan.sessions} lessons priced differently`).toBe(named.quote.total);
      expect(custom.quote.amountMinor).toBe(named.quote.amountMinor);
      expect(custom.perSession).toBe(named.perSession);
    }
  });

  it("earns the discount tier its size qualifies for", () => {
    // 15 lessons is past the 12 threshold, so it gets the 12-lesson rate —
    // not nothing for failing to be exactly 12.
    expect(discountPercentFor(1)).toBe(0);
    expect(discountPercentFor(11)).toBe(0);
    expect(discountPercentFor(12)).toBe(5);
    expect(discountPercentFor(15)).toBe(5);
    expect(discountPercentFor(24)).toBe(10);
    expect(discountPercentFor(40)).toBe(10);
  });

  it("derives the ladder from the catalogue, so one policy exists", () => {
    // If a plan's discount changes, the custom tier must move with it.
    for (const plan of PAID_PLANS) {
      expect(discountPercentFor(plan.sessions)).toBe(plan.discountPercent);
    }
  });

  it("refuses a count outside the bounds rather than clamping it", () => {
    /**
     * Clamping is the dangerous choice. Somebody who types 600 and is
     * charged for 60 believes they bought 600 — and the first they hear
     * otherwise is when the lessons run out.
     */
    for (const bad of [0, -3, MAX_CUSTOM_SESSIONS + 1, 600, 2.5]) {
      expect(() => quoteCustom(TUTOR, bad, START)).toThrow(CheckoutError);
    }
    expect(() => quoteCustom(TUTOR, MIN_CUSTOM_SESSIONS, START)).not.toThrow();
    expect(() => quoteCustom(TUTOR, MAX_CUSTOM_SESSIONS, START)).not.toThrow();
  });

  it("still refuses a tutor with no rate", () => {
    expect(() => quoteCustom({ hourlyRate: null, currency: "INR" }, 10, START)).toThrow(CheckoutError);
  });

  it("gives a custom block a stated, sensible expiry", () => {
    // Never shorter than the smallest plan's window — a single lesson with
    // four days to use it is a package designed to expire.
    const shortest = Math.min(...PAID_PLANS.map((plan) => plan.validDays));
    for (const sessions of [1, 3, 12, 30, 60]) {
      expect(validDaysFor(sessions)).toBeGreaterThanOrEqual(shortest);
    }
    // And it grows with the block.
    expect(validDaysFor(30)).toBeGreaterThan(validDaysFor(6));
  });

  it("names itself in words a buyer recognises", () => {
    expect(quoteCustom(TUTOR, 1, START).plan.name).toBe("1 lesson");
    expect(quoteCustom(TUTOR, 7, START).plan.name).toBe("7 lessons");
  });
});
