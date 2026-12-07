import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The commission sentence under the rate box on the request feed.
 *
 * A tutor types a gross figure and IB Gram takes a cut of it. The sentence
 * exists so they learn that in the box rather than on their first statement,
 * which means the only thing that matters about it is that it names the cut the
 * STATEMENT will take. `resolveCommission` picks a rule off the context, so
 * every case below is a field of that context coming apart from the one
 * `admin/_lib/payout-actions.ts` passes for a tuition payment:
 *
 *   1. **The class date, not today.** A rate change that starts later must not
 *      be quoted at a class before it, and today's rate must not be quoted at
 *      a class after it. This is the whole reason `commissionDisplayFor` takes
 *      `context.on`.
 *   2. **The city rung, resolved in the payout run's order.** Two locations at
 *      the same priority and no tie-break is a rate that depends on which row
 *      Postgres returned first — and then the quote and the statement are both
 *      "correct" and different.
 *   3. **No subject.** A payment carries no subject, so a subject-scoped rule
 *      never prices tuition. A cheaper subject rule is in the list below for
 *      that reason: if the request's subject ever leaked into the context, the
 *      figure would change instead of the leak going unnoticed.
 *   4. **A missing table quotes the house default** — the same answer the
 *      payout run gets from the same empty list.
 *   5. **A real read failure quotes nothing.** An invented rate on a money
 *      field is worse than no sentence.
 *   6. **Nothing throws** on a half-typed rate, because this runs mid-keystroke
 *      and a thrown server action reaches the browser as an opaque digest.
 *
 * The rupee strings are written out, not recomputed: a derived expectation
 * agrees with the bug as happily as with the fix.
 */

const db = {
  commissionRule: { findMany: vi.fn() },
  tutorLocation: { findFirst: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
};

const h = { tutorContext: vi.fn() };

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));
vi.mock("../../_lib/t2-data", () => ({ tutorContext: h.tutorContext }));

const { quoteRateAction } = await import("../rate-quote");

function rule(over: { id: string } & Partial<Record<string, unknown>>) {
  return {
    scope: "global",
    refId: null,
    percentage: "20",
    flatFee: null,
    appliesTo: "tuition",
    priority: 10,
    effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    ...over,
  };
}

/**
 * `effectiveFrom` is 2099 rather than a near date on purpose: a test whose
 * "before the change" case expires in a year is a test that starts lying in a
 * year, and the thing being pinned has nothing to do with when it runs.
 */
const RULES = [
  rule({ id: "global-20", percentage: "20" }),
  rule({ id: "global-25", percentage: "25", priority: 5, effectiveFrom: new Date("2099-01-01T00:00:00.000Z") }),
  rule({ id: "gurgaon-15", percentage: "15", scope: "city", refId: "gurgaon" }),
  // Cheaper AND narrower than the global rule, so a leak into `subject` shows
  // up as a different figure rather than as nothing at all.
  rule({ id: "physics-5", percentage: "5", scope: "subject", refId: "physics" }),
];

const BEFORE_THE_CHANGE = "2027-02-20T10:00";
const AFTER_THE_CHANGE = "2099-03-10T10:00";

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorContext.mockResolvedValue({ tutorId: "tutor-1", userId: "user-1", verified: true });
  db.commissionRule.findMany.mockResolvedValue(RULES);
  // No location rows: the city rung is opted into by the one test about it.
  db.tutorLocation.findFirst.mockResolvedValue(null);
});

describe("the rate is priced on the class date", () => {
  it("quotes the rule in force at the class, not the one in force today", async () => {
    const before = await quoteRateAction("2000", BEFORE_THE_CHANGE);
    const after = await quoteRateAction("2000", AFTER_THE_CHANGE);

    expect(before).toEqual({
      ok: true,
      message: "IB Gram keeps 20% of ₹2,000.00 — ₹400.00. You keep ₹1,600.00. Rate from the global rule.",
    });
    expect(after).toEqual({
      ok: true,
      message: "IB Gram keeps 25% of ₹2,000.00 — ₹500.00. You keep ₹1,500.00. Rate from the global rule.",
    });
  });

  it("falls back to today when no slot has been picked yet", async () => {
    // The composer sends "" until the tutor fills a time. Today sits between
    // the two global rules, so the answer proves a date was used at all —
    // refusing here would hide the cut for as long as the slots are empty,
    // which is exactly while the tutor is deciding what to charge.
    expect(await quoteRateAction("2000", "")).toEqual({
      ok: true,
      message: "IB Gram keeps 20% of ₹2,000.00 — ₹400.00. You keep ₹1,600.00. Rate from the global rule.",
    });
  });

  it("refuses a class time that is not a date instead of pricing it on today", async () => {
    const quoted = await quoteRateAction("2000", "next tuesday");

    expect(quoted.ok).toBe(false);
    // No figure in the refusal: a sentence naming a cut that was worked out on
    // the wrong day is worse than one naming none.
    expect(quoted.ok === false && quoted.error).not.toMatch(/₹|%/);
  });
});

describe("the city rung", () => {
  beforeEach(() => {
    db.tutorLocation.findFirst.mockResolvedValue({ citySlug: "gurgaon" });
  });

  it("prices the quote on the tutor's city rule", async () => {
    expect(await quoteRateAction("2000", BEFORE_THE_CHANGE)).toEqual({
      ok: true,
      message: "IB Gram keeps 15% of ₹2,000.00 — ₹300.00. You keep ₹1,700.00. Rate from the city rule.",
    });
  });

  it("resolves the city the way the payout run resolves it", async () => {
    await quoteRateAction("2000", BEFORE_THE_CHANGE);

    // Priority descending THEN slug ascending. The second key is the one worth
    // pinning: without it, a tutor with two locations at one priority gets
    // whichever row came back first, and the statement can pick the other.
    expect(db.tutorLocation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tutorId: "tutor-1", isActive: true },
        orderBy: [{ priority: "desc" }, { citySlug: "asc" }],
      }),
    );
  });
});

describe("a subject-scoped rule", () => {
  it("never prices a tuition quote, however cheap it is", async () => {
    // `physics-5` is in RULES and would win on specificity if the request's
    // subject reached the context. A payment has no subject, so it must not.
    expect(await quoteRateAction("2000", BEFORE_THE_CHANGE)).toEqual({
      ok: true,
      message: "IB Gram keeps 20% of ₹2,000.00 — ₹400.00. You keep ₹1,600.00. Rate from the global rule.",
    });
  });
});

describe("when the rules cannot be read", () => {
  it("quotes the house default when the table is not there yet", async () => {
    db.commissionRule.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));

    // The documented fallback, and the same one the payout run reaches with
    // the same empty list — so the sentence is still true on a box where the
    // commission migration has not run.
    expect(await quoteRateAction("2000", BEFORE_THE_CHANGE)).toEqual({
      ok: true,
      message:
        "IB Gram keeps 20% of ₹2,000.00 — ₹400.00. You keep ₹1,600.00. " +
        "Rate from the global default (no rule matched).",
    });
  });

  it("invents no rate when the failure is something else", async () => {
    db.commissionRule.findMany.mockRejectedValue(Object.assign(new Error("down"), { code: "P1001" }));

    const quoted = await quoteRateAction("2000", BEFORE_THE_CHANGE);

    expect(quoted.ok).toBe(false);
    expect(quoted.ok === false && quoted.error).not.toMatch(/₹|%/);
  });
});

describe("a rate that is not a number yet", () => {
  it.each(["", "   ", "15oo", "1,500"])("says what to type rather than throwing: %j", async (typed) => {
    // This runs while the tutor is mid-keystroke, so most calls arrive on a
    // half-finished figure. A throw here reaches the browser as an opaque
    // digest, which is why the contract is `{ ok } | { error }`.
    const quoted = await quoteRateAction(typed, BEFORE_THE_CHANGE);

    expect(quoted.ok).toBe(false);
    expect(quoted.ok === false && quoted.error).toMatch(/rate/i);
  });
});

describe("signed out", () => {
  it("quotes nothing, because the rule depends on which tutor is asking", async () => {
    h.tutorContext.mockResolvedValue(null);

    const quoted = await quoteRateAction("2000", BEFORE_THE_CHANGE);

    expect(quoted.ok).toBe(false);
    expect(db.commissionRule.findMany).not.toHaveBeenCalled();
  });
});
