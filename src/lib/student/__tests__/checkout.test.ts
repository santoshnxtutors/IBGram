import { describe, expect, it } from "vitest";

import {
  CheckoutError,
  MAX_SESSIONS,
  packageQuote,
  razorpayOrderInput,
  refundEligibility,
  type Discount,
  type RefundPolicy,
} from "../checkout";

/**
 * These assert on the arithmetic, the boundaries and the sentences — never on
 * a mock. There is nothing to mock: the module takes rows and a clock as
 * arguments and returns numbers.
 */

const INR = "INR";

/** The policy most of the refund cases use. Overridden per test. */
const POLICY: RefundPolicy = { windowDays: 7, retainedPercent: 0, nonRefundableSessions: 0 };

const PACKAGE = {
  sessionsTotal: 10,
  sessionsUsed: 2,
  ratePerSession: "2000.00",
  currency: INR,
  status: "active",
  startsAt: new Date("2026-03-01T06:00:00.000Z"),
};

/* -------------------------------------------------------------------------- */

describe("packageQuote — the amount that becomes a charge", () => {
  it("quotes 10 sessions at 2,000.00 as 2,000,000 paise", () => {
    const quote = packageQuote({ sessions: 10, ratePerSession: "2000.00", currency: INR });
    expect(quote.total).toBe("20000.00");
    expect(quote.amountMinor).toBe(2_000_000);
    expect(Number.isInteger(quote.amountMinor)).toBe(true);
  });

  it("does not drift on a rate that is not representable as a float", () => {
    // 1250.10 * 3 is 3750.2999999999997 in IEEE-754. A float quote would send
    // 375029 paise and print 3,750.30 on the invoice.
    const quote = packageQuote({ sessions: 3, ratePerSession: "1250.10", currency: INR });
    expect(quote.subtotal).toBe("3750.30");
    expect(quote.amountMinor).toBe(375_030);
  });

  it("keeps 999.99 as 999.99, not 999.9899999999999", () => {
    const quote = packageQuote({ sessions: 1, ratePerSession: 999.99, currency: INR });
    expect(quote.total).toBe("999.99");
    expect(quote.amountMinor).toBe(99_999);
  });

  it("rounds half-up, once, at the end", () => {
    // 1,000.01 x 1 less 50.5% is 495.00495. Half-up to two places is 495.00.
    // Rounding the discount first (50.50) and subtracting gives 949.51 — a
    // different number, which is why the round happens once.
    const quote = packageQuote({
      sessions: 1,
      ratePerSession: "1000.01",
      currency: INR,
      discounts: [{ kind: "percent", value: "50.5", label: "Half term" }],
    });
    expect(quote.total).toBe("495.00");
    expect(quote.amountMinor).toBe(49_500);
  });

  it("rounds a half paisa up, where a float toFixed rounds it down", () => {
    // (1.005).toFixed(2) is "1.00" in JS because 1.005 is not representable.
    // 100.50 x 1 less 99% is 1.005, and half-up makes it 1.01.
    const quote = packageQuote({
      sessions: 1,
      ratePerSession: "100.50",
      currency: INR,
      discounts: [{ kind: "percent", value: 99, label: "Scholarship" }],
    });
    expect(quote.total).toBe("1.01");
    expect(quote.amountMinor).toBe(101);
  });

  it("takes every discount off the subtotal, so their order cannot change the price", () => {
    const a: Discount = { kind: "percent", value: 10, label: "Referral" };
    const b: Discount = { kind: "percent", value: 10, label: "Sibling" };
    const forwards = packageQuote({ sessions: 10, ratePerSession: "2000.00", currency: INR, discounts: [a, b] });
    const backwards = packageQuote({ sessions: 10, ratePerSession: "2000.00", currency: INR, discounts: [b, a] });
    expect(forwards.total).toBe(backwards.total);
    // 20% of 20,000.00, not the 19% that compounding would give.
    expect(forwards.discount).toBe("4000.00");
    expect(forwards.total).toBe("16000.00");
  });

  it("mixes a percentage and a flat amount, and reports each line", () => {
    const quote = packageQuote({
      sessions: 10,
      ratePerSession: "2000.00",
      currency: INR,
      discounts: [
        { kind: "percent", value: 10, label: "Referral" },
        { kind: "flat", value: "500.00", label: "Voucher" },
      ],
    });
    expect(quote.discount).toBe("2500.00");
    expect(quote.total).toBe("17500.00");
    expect(quote.applied).toEqual([
      { kind: "percent", label: "Referral", amount: "2000.00" },
      { kind: "flat", label: "Voucher", amount: "500.00" },
    ]);
  });

  it("allows a full scholarship and reports nothing to pay", () => {
    const quote = packageQuote({
      sessions: 4,
      ratePerSession: "2000.00",
      currency: INR,
      discounts: [{ kind: "percent", value: 100, label: "Full scholarship" }],
    });
    expect(quote.total).toBe("0.00");
    expect(quote.amountMinor).toBe(0);
  });

  it("treats an absent discount list as no discount", () => {
    expect(packageQuote({ sessions: 1, ratePerSession: "100.00", currency: INR }).discount).toBe("0.00");
    expect(
      packageQuote({ sessions: 1, ratePerSession: "100.00", currency: INR, discounts: [] }).applied,
    ).toEqual([]);
  });

  it("accepts the largest package and refuses one session more", () => {
    expect(packageQuote({ sessions: MAX_SESSIONS, ratePerSession: "100.00", currency: INR }).sessions).toBe(
      MAX_SESSIONS,
    );
    expect(() => packageQuote({ sessions: MAX_SESSIONS + 1, ratePerSession: "100.00", currency: INR })).toThrow(
      CheckoutError,
    );
  });
});

describe("packageQuote — currencies that are not two decimal places", () => {
  it("sends yen as whole yen, with no subunit", () => {
    const quote = packageQuote({ sessions: 3, ratePerSession: "5000", currency: "JPY" });
    // No decimal point at all: a yen total of "15000.00" is a total that
    // cannot be charged.
    expect(quote.total).toBe("15000");
    // 1 minor unit per yen, so the gateway figure equals the major figure.
    expect(quote.amountMinor).toBe(15_000);
  });

  it("refuses a fractional yen rate instead of rounding it away", () => {
    expect(() => packageQuote({ sessions: 1, ratePerSession: "5000.50", currency: "JPY" })).toThrow(
      /no subunit/,
    );
  });

  it("sends a Kuwaiti dinar in fils, to three places", () => {
    const quote = packageQuote({ sessions: 2, ratePerSession: "12.345", currency: "KWD" });
    expect(quote.total).toBe("24.690");
    expect(quote.amountMinor).toBe(24_690);
  });

  it("rounds a dinar to three places, not two", () => {
    // 10.001 less 50% is 5.0005, which is 5.001 fils-wise and would be 5.00 if
    // the module had assumed two decimals everywhere.
    const quote = packageQuote({
      sessions: 1,
      ratePerSession: "10.001",
      currency: "KWD",
      discounts: [{ kind: "percent", value: 50, label: "Half" }],
    });
    expect(quote.total).toBe("5.001");
    expect(quote.amountMinor).toBe(5_001);
  });
});

describe("packageQuote — refusals, with a stated reason", () => {
  const cases: Array<[string, () => unknown, RegExp]> = [
    [
      "a negative session count",
      () => packageQuote({ sessions: -3, ratePerSession: "2000.00", currency: INR }),
      /at least one session/,
    ],
    [
      "zero sessions",
      () => packageQuote({ sessions: 0, ratePerSession: "2000.00", currency: INR }),
      /at least one session/,
    ],
    [
      "a fractional session count",
      () => packageQuote({ sessions: 2.5, ratePerSession: "2000.00", currency: INR }),
      /whole sessions/,
    ],
    [
      "a NaN session count",
      () => packageQuote({ sessions: Number.NaN, ratePerSession: "2000.00", currency: INR }),
      /finite number/,
    ],
    [
      "a zero rate",
      () => packageQuote({ sessions: 4, ratePerSession: "0", currency: INR }),
      /more than zero/,
    ],
    [
      "a negative rate",
      () => packageQuote({ sessions: 4, ratePerSession: "-100.00", currency: INR }),
      /more than zero/,
    ],
    [
      "a non-finite rate",
      () => packageQuote({ sessions: 4, ratePerSession: Number.POSITIVE_INFINITY, currency: INR }),
      /not a rate per session/,
    ],
    [
      "a NaN rate",
      () => packageQuote({ sessions: 4, ratePerSession: Number.NaN, currency: INR }),
      /not a rate per session/,
    ],
    [
      "a rate that is not a number at all",
      () => packageQuote({ sessions: 4, ratePerSession: "two thousand", currency: INR }),
      /not a rate per session/,
    ],
    [
      "a rate finer than the currency",
      () => packageQuote({ sessions: 4, ratePerSession: "2000.005", currency: INR }),
      /2 decimal places/,
    ],
    [
      "an unknown currency",
      () => packageQuote({ sessions: 4, ratePerSession: "2000.00", currency: "XYZ" }),
      /not a currency this checkout can take/,
    ],
    [
      "a lowercase currency code",
      () => packageQuote({ sessions: 4, ratePerSession: "2000.00", currency: "inr" }),
      /not a currency this checkout can take/,
    ],
    [
      "a discount worth more than the package",
      () =>
        packageQuote({
          sessions: 1,
          ratePerSession: "100.00",
          currency: INR,
          discounts: [{ kind: "flat", value: "150.00", label: "Oversized voucher" }],
        }),
      /on a package of/,
    ],
    [
      "a percentage over 100",
      () =>
        packageQuote({
          sessions: 1,
          ratePerSession: "100.00",
          currency: INR,
          discounts: [{ kind: "percent", value: 101, label: "Broken code" }],
        }),
      /more than the whole price/,
    ],
    [
      "a negative discount, which is a surcharge",
      () =>
        packageQuote({
          sessions: 1,
          ratePerSession: "100.00",
          currency: INR,
          discounts: [{ kind: "flat", value: "-50.00", label: "Adjustment" }],
        }),
      /surcharge/,
    ],
    [
      "a flat discount finer than the currency",
      () =>
        packageQuote({
          sessions: 1,
          ratePerSession: "100.00",
          currency: INR,
          discounts: [{ kind: "flat", value: "0.005", label: "Odd voucher" }],
        }),
      /finer than INR/,
    ],
    [
      "an amount above the per-order limit",
      () => packageQuote({ sessions: 200, ratePerSession: "9000000.00", currency: INR }),
      /per-order limit/,
    ],
  ];

  for (const [what, run, message] of cases) {
    it(`refuses ${what}`, () => {
      expect(run).toThrow(CheckoutError);
      expect(run).toThrow(message);
    });
  }

  it("never coerces a bad input into a quote", () => {
    // The point of the block above: not one of those returns a plausible
    // number. A quote of 0.00 for a negative session count is the failure
    // mode being tested against.
    for (const [, run] of cases) {
      let returned: unknown = "did not throw";
      try {
        returned = run();
      } catch {
        returned = undefined;
      }
      expect(returned).toBeUndefined();
    }
  });
});

/* -------------------------------------------------------------------------- */

describe("refundEligibility — the unused-session rule", () => {
  const now = new Date("2026-03-03T06:00:00.000Z");

  it("refunds the unused sessions and nothing else", () => {
    const result = refundEligibility({ package: PACKAGE, now, policy: POLICY });
    expect(result.eligible).toBe(true);
    expect(result.unusedSessions).toBe(8);
    expect(result.refundableSessions).toBe(8);
    expect(result.amount).toBe("16000.00");
    expect(result.amountMinor).toBe(1_600_000);
  });

  it("quotes the same number it computes, in the sentence the student reads", () => {
    const result = refundEligibility({ package: PACKAGE, now, policy: POLICY });
    // The whole discipline: the figure in the reason IS `result.amount`.
    // `\s` rather than a literal space — Intl separates the currency code with
    // a non-breaking space, and an assertion on U+0020 would be testing the
    // formatter's whitespace rather than the number.
    expect(result.reason).toMatch(/INR\s16,000\.00\sis refundable\./);
    expect(result.reason).toContain("8 of your 10 sessions are unused");
  });

  it("clamps an over-consumed package at zero rather than quoting a negative", () => {
    // `sessionsUsed` is only ever incremented, so a correction can leave it
    // above the total. A negative base would offer money back for sessions
    // that were over-delivered.
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsTotal: 10, sessionsUsed: 12 },
      now,
      policy: POLICY,
    });
    expect(result.eligible).toBe(false);
    expect(result.amountMinor).toBe(0);
    expect(result.reason).toMatch(/nothing left to refund/);
  });

  it("says there is nothing to refund when every session was taught", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsUsed: 10 },
      now,
      policy: POLICY,
    });
    expect(result.eligible).toBe(false);
    expect(result.amount).toBe("0.00");
    expect(result.reason).toMatch(/Every session on this package has been taught/);
  });

  it("holds back the non-refundable sessions and says so", () => {
    const result = refundEligibility({
      package: PACKAGE,
      now,
      policy: { ...POLICY, nonRefundableSessions: 2 },
    });
    expect(result.unusedSessions).toBe(8);
    expect(result.refundableSessions).toBe(6);
    expect(result.amount).toBe("12000.00");
    expect(result.reason).toContain("hold 2 unused sessions back as non-refundable, leaving 6");
  });

  it("refunds nothing when the hold-back covers every unused session", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsUsed: 8 },
      now,
      policy: { ...POLICY, nonRefundableSessions: 2 },
    });
    expect(result.unusedSessions).toBe(2);
    expect(result.eligible).toBe(false);
    expect(result.amountMinor).toBe(0);
    expect(result.reason).toMatch(/hold the first 2 back as non-refundable/);
  });

  it("takes the administration charge off at full precision, rounding once", () => {
    // 3 x 1,000.01 = 3,000.03, less 12.5% = 375.003750, leaving 2,625.026250.
    // Half-up to two places is 2,625.03.
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsTotal: 3, sessionsUsed: 0, ratePerSession: "1000.01" },
      now,
      policy: { ...POLICY, retainedPercent: 12.5 },
    });
    expect(result.amount).toBe("2625.03");
    expect(result.amountMinor).toBe(262_503);
    expect(result.reason).toMatch(/Less a 12\.5% administration charge of INR\s375\.00\./);
  });

  it("is not eligible when the charge takes the whole refund", () => {
    const result = refundEligibility({
      package: PACKAGE,
      now,
      policy: { ...POLICY, retainedPercent: 100 },
    });
    expect(result.amountMinor).toBe(0);
    // Still explains the arithmetic — "not eligible" without a reason is what
    // generates the support ticket.
    expect(result.reason).toContain("Less a 100% administration charge");
    expect(result.eligible).toBe(false);
  });

  it("leaves the charge out of the sentence when there is no charge", () => {
    const result = refundEligibility({ package: PACKAGE, now, policy: POLICY });
    expect(result.reason).not.toMatch(/administration charge/);
  });

  it("gets the singular right for one unused session", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsUsed: 9 },
      now,
      policy: POLICY,
    });
    expect(result.reason).toContain("1 of your 10 sessions is unused");
  });

  it("accepts a Decimal-as-string rate exactly as the loader hands it over", () => {
    // `src/lib/student/payments.ts` converts the Decimal column with
    // `.toString()` once, at the boundary. This is that string, unparsed.
    const result = refundEligibility({
      package: { ...PACKAGE, ratePerSession: "1833.33" },
      now,
      policy: POLICY,
    });
    expect(result.amount).toBe("14666.64");
  });
});

describe("refundEligibility — the window, judged in a real timezone", () => {
  const policy: RefundPolicy = { windowDays: 7, retainedPercent: 0, nonRefundableSessions: 0 };
  const bought = new Date("2026-03-01T06:00:00.000Z");

  it("includes the last day of the window", () => {
    // Day 7 of a 7-day window is inside it: `>` not `>=`. Closing at `>=`
    // gives six days to a student who was told seven.
    const result = refundEligibility({
      package: { ...PACKAGE, startsAt: bought },
      now: new Date("2026-03-08T12:00:00.000Z"),
      policy: { ...policy, timeZone: "Asia/Kolkata" },
    });
    expect(result.eligible).toBe(true);
  });

  it("lets the student's own zone decide which day it is", () => {
    // 23:00 UTC on day 8 is already 04:30 on day 9 in Asia/Kolkata, so the
    // window has closed for a student in Delhi and not for one in London.
    // Judging both against one zone hands a day to someone who does not have it.
    const at = new Date("2026-03-08T23:00:00.000Z");
    const pkg = { ...PACKAGE, startsAt: bought };
    expect(
      refundEligibility({ package: pkg, now: at, policy: { ...policy, timeZone: "Asia/Kolkata" } }).eligible,
    ).toBe(false);
    expect(
      refundEligibility({ package: pkg, now: at, policy: { ...policy, timeZone: "Europe/London" } }).eligible,
    ).toBe(true);
  });

  it("closes on the day after", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, startsAt: bought },
      now: new Date("2026-03-09T06:00:00.000Z"),
      policy: { ...policy, timeZone: "Asia/Kolkata" },
    });
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain("7-day refund window");
    expect(result.reason).toContain("2026-03-08");
    expect(result.deadline).toBe("2026-03-08");
  });

  it("counts calendar days, so a DST transition cannot shorten the window", () => {
    // Europe/London springs forward on 2026-03-29. A package bought on the
    // 28th and judged on the 4th of April is 7 calendar days old — but only
    // 6 days and 23 hours in milliseconds, which is the bug: a window counted
    // as `days * 86_400_000` would have the 4th of April land inside day 7
    // here and outside it in a zone with no transition.
    const pkg = { ...PACKAGE, startsAt: new Date("2026-03-28T12:00:00.000Z") };
    const london = { ...policy, timeZone: "Europe/London" };

    const onDaySeven = refundEligibility({
      package: pkg,
      now: new Date("2026-04-04T12:00:00.000Z"),
      policy: london,
    });
    expect(onDaySeven.eligible).toBe(true);
    expect(onDaySeven.deadline).toBe("2026-04-04");

    const onDayEight = refundEligibility({
      package: pkg,
      now: new Date("2026-04-05T12:00:00.000Z"),
      policy: london,
    });
    expect(onDayEight.eligible).toBe(false);
  });

  it("judges the deadline in the student's zone, not the server's", () => {
    // Bought at 20:30 UTC on 1 March. In Asia/Kolkata (+5:30) that is already
    // the 2nd; in Pacific/Honolulu (-10) it is still the 1st. A 1-day window
    // therefore ends on different dates for the two students, and judging both
    // in one hardcoded zone closes a day early for one of them.
    const pkg = { ...PACKAGE, startsAt: new Date("2026-03-01T20:30:00.000Z") };
    const oneDay = { ...policy, windowDays: 1 };

    expect(
      refundEligibility({ package: pkg, now: pkg.startsAt, policy: { ...oneDay, timeZone: "Asia/Kolkata" } })
        .deadline,
    ).toBe("2026-03-03");
    expect(
      refundEligibility({ package: pkg, now: pkg.startsAt, policy: { ...oneDay, timeZone: "Pacific/Honolulu" } })
        .deadline,
    ).toBe("2026-03-02");
  });

  it("falls back to a default zone rather than throwing on an unknown one", () => {
    // A typo in a stored profile must degrade, not blank the payments page.
    const result = refundEligibility({
      package: { ...PACKAGE, startsAt: bought },
      now: new Date("2026-03-03T06:00:00.000Z"),
      policy: { ...policy, timeZone: "Mars/Olympus_Mons" },
    });
    expect(result.eligible).toBe(true);
    expect(result.deadline).toBe("2026-03-08");
  });

  it("has no deadline when the policy sets none", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, startsAt: bought },
      now: new Date("2030-01-01T00:00:00.000Z"),
      policy: { ...policy, windowDays: null },
    });
    expect(result.deadline).toBeNull();
    expect(result.eligible).toBe(true);
  });

  it("closes a zero-day window the day after purchase, and not before", () => {
    const pkg = { ...PACKAGE, startsAt: bought };
    const sameDay = refundEligibility({
      package: pkg,
      now: new Date("2026-03-01T23:00:00.000Z"),
      policy: { ...policy, windowDays: 0, timeZone: "UTC" },
    });
    expect(sameDay.eligible).toBe(true);
    const nextDay = refundEligibility({
      package: pkg,
      now: new Date("2026-03-02T00:30:00.000Z"),
      policy: { ...policy, windowDays: 0, timeZone: "UTC" },
    });
    expect(nextDay.eligible).toBe(false);
  });

  it("crosses a month and a year boundary correctly", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, startsAt: new Date("2026-12-28T06:00:00.000Z") },
      now: new Date("2027-01-04T06:00:00.000Z"),
      policy: { ...policy, timeZone: "UTC" },
    });
    expect(result.deadline).toBe("2027-01-04");
    expect(result.eligible).toBe(true);
  });

  it("takes the time as a number as readily as a Date", () => {
    const asNumber = refundEligibility({
      package: { ...PACKAGE, startsAt: bought },
      now: new Date("2026-03-09T06:00:00.000Z").getTime(),
      policy: { ...policy, timeZone: "UTC" },
    });
    expect(asNumber.eligible).toBe(false);
  });

  it("refuses a time that is not a time", () => {
    expect(() =>
      refundEligibility({ package: PACKAGE, now: Number.NaN, policy }),
    ).toThrow(/not a point in time/);
  });
});

describe("refundEligibility — states that are closed to a request", () => {
  const now = new Date("2026-03-03T06:00:00.000Z");

  for (const status of ["cancelled", "transferred", "expired"]) {
    it(`routes a ${status} package to a reason rather than a number`, () => {
      const result = refundEligibility({ package: { ...PACKAGE, status }, now, policy: POLICY });
      expect(result.eligible).toBe(false);
      expect(result.amountMinor).toBe(0);
      expect(result.amount).toBe("0.00");
      expect(result.reason.length).toBeGreaterThan(20);
    });
  }

  it("treats an exhausted package as having nothing unused", () => {
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsUsed: 10, status: "exhausted" },
      now,
      policy: POLICY,
    });
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/has been taught/);
  });

  it("still quotes an exhausted-status row that has unused sessions", () => {
    // The status is a cache of the balance, and the balance is the truth. A
    // row marked exhausted with sessions left is a stale write, not a reason
    // to withhold a refund the student is owed.
    const result = refundEligibility({
      package: { ...PACKAGE, sessionsUsed: 6, status: "exhausted" },
      now,
      policy: POLICY,
    });
    expect(result.eligible).toBe(true);
    expect(result.refundableSessions).toBe(4);
  });
});

describe("refundEligibility — a broken policy is refused, not applied", () => {
  const now = new Date("2026-03-03T06:00:00.000Z");

  it("refuses a negative hold-back", () => {
    expect(() =>
      refundEligibility({ package: PACKAGE, now, policy: { ...POLICY, nonRefundableSessions: -1 } }),
    ).toThrow(/non-negative number of sessions/);
  });

  it("refuses a fractional hold-back", () => {
    expect(() =>
      refundEligibility({ package: PACKAGE, now, policy: { ...POLICY, nonRefundableSessions: 1.5 } }),
    ).toThrow(/whole, non-negative/);
  });

  it("refuses a retained percentage outside 0-100", () => {
    expect(() =>
      refundEligibility({ package: PACKAGE, now, policy: { ...POLICY, retainedPercent: 120 } }),
    ).toThrow(/between 0 and 100/);
    expect(() =>
      refundEligibility({ package: PACKAGE, now, policy: { ...POLICY, retainedPercent: -5 } }),
    ).toThrow(/between 0 and 100/);
  });

  it("refuses a negative window", () => {
    expect(() =>
      refundEligibility({ package: PACKAGE, now, policy: { ...POLICY, windowDays: -7 } }),
    ).toThrow(/whole number of days or null/);
  });

  it("refuses an unknown currency on the package", () => {
    expect(() =>
      refundEligibility({ package: { ...PACKAGE, currency: "XYZ" }, now, policy: POLICY }),
    ).toThrow(/not a currency this checkout can take/);
  });
});

/* -------------------------------------------------------------------------- */

describe("razorpayOrderInput", () => {
  const student = {
    id: "usr_1",
    name: "Aarav Mehta",
    email: "aarav@example.com",
    phone: "+919876543210",
    receipt: "IBG-PKG-0001",
    subject: "IB HL Mathematics",
  };

  const quote = packageQuote({ sessions: 10, ratePerSession: "2000.00", currency: INR });

  it("hands over the amount in paise, as an integer", () => {
    const order = razorpayOrderInput(quote, student);
    expect(order.amount).toBe(2_000_000);
    expect(Number.isInteger(order.amount)).toBe(true);
    expect(order.currency).toBe(INR);
    expect(order.receipt).toBe("IBG-PKG-0001");
  });

  it("carries the notes an operator needs to recognise the order", () => {
    const order = razorpayOrderInput(quote, student);
    expect(order.notes).toEqual({
      student_id: "usr_1",
      customer_name: "Aarav Mehta",
      customer_email: "aarav@example.com",
      customer_phone: "+919876543210",
      subject: "IB HL Mathematics",
      sessions: "10",
    });
  });

  it("leaves out what it was not given, rather than sending an empty string", () => {
    const order = razorpayOrderInput(quote, { id: "usr_2", name: "B", email: "b@example.com", receipt: "R-2" });
    expect(order.notes.customer_phone).toBeUndefined();
    expect(order.notes.subject).toBeUndefined();
    expect(order.notes.discount).toBeUndefined();
  });

  it("notes the discount only when one applied", () => {
    const discounted = packageQuote({
      sessions: 10,
      ratePerSession: "2000.00",
      currency: INR,
      discounts: [{ kind: "percent", value: 10, label: "Referral" }],
    });
    expect(razorpayOrderInput(discounted, student).notes.discount).toBe("2000.00 (Referral)");
  });

  it("trims the receipt and refuses an empty one", () => {
    expect(razorpayOrderInput(quote, { ...student, receipt: "  R-9  " }).receipt).toBe("R-9");
    expect(() => razorpayOrderInput(quote, { ...student, receipt: "   " })).toThrow(/needs a receipt reference/);
  });

  it("refuses a receipt over Razorpay's 40 characters instead of truncating it", () => {
    // Truncation is the hazard: two 45-character references cut to 40 can
    // become the same string, and then two purchases share one receipt.
    const long = "IBG-PACKAGE-RENEWAL-".padEnd(41, "X");
    expect(long.length).toBe(41);
    expect(() => razorpayOrderInput(quote, { ...student, receipt: long })).toThrow(/Razorpay takes 40/);
    expect(razorpayOrderInput(quote, { ...student, receipt: long.slice(0, 40) }).receipt).toHaveLength(40);
  });

  it("refuses an order for nothing", () => {
    const free = packageQuote({
      sessions: 4,
      ratePerSession: "2000.00",
      currency: INR,
      discounts: [{ kind: "percent", value: 100, label: "Full scholarship" }],
    });
    expect(free.amountMinor).toBe(0);
    expect(() => razorpayOrderInput(free, student)).toThrow(/nothing to pay/);
  });

  it("refuses a quote whose amount has been tampered with downstream", () => {
    // The quote crosses a server/client boundary, so the amount is re-checked
    // here rather than trusted. A float that arrived instead of an integer is
    // not a number of paise.
    expect(() => razorpayOrderInput({ ...quote, amountMinor: 1999.5 }, student)).toThrow(
      /not an amount in minor units/,
    );
    expect(() => razorpayOrderInput({ ...quote, amountMinor: -500 }, student)).toThrow(/nothing to pay/);
    expect(() => razorpayOrderInput({ ...quote, currency: "XYZ" }, student)).toThrow(
      /not a currency this checkout can take/,
    );
  });
});
