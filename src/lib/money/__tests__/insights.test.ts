import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  ageInvoices,
  ageingBucket,
  abandonedCheckouts,
  collectionRate,
  daysPastDue,
  groupRevenue,
  lifetimeValue,
  monthKey,
  packageRevenue,
  ratioOf,
  recognisedIn,
  refundRate,
  type InvoiceRow,
  type LedgerEntryRow,
  type RevenueRow,
} from "../insights";

/**
 * Finance insights, against figures worked out by hand.
 *
 * Every fixture below shows its longhand in a comment and the assertion names
 * the exact rupee string. Recomputing the implementation's own arithmetic
 * inside the test proves nothing — it agrees with any bug that is consistent.
 *
 * Four properties get as much attention as the totals, because each one is a
 * way these numbers lie rather than break:
 *
 *   1. **Null, not zero, with nothing to divide.** `0/0` renders "NaN%" and a
 *      hard zero reads as a performance claim.
 *   2. **The groups sum to the total.** A breakdown that quietly drops its
 *      unattributed rows is how a city gets closed on bad evidence.
 *   3. **MRR is recognised, not sold.** A package booked at sale date would
 *      show one brilliant month and three dead ones.
 *   4. **Exclusions are counted.** An LTV over a subset, presented as an LTV,
 *      understates by exactly the business that predates the foreign key.
 */

const D = (value: string) => new Prisma.Decimal(value);

/* -------------------------------------------------------------------------- */

describe("revenue by facet", () => {
  /**
   * Five paid rows. Longhand by city:
   *
   *   Gurgaon  12,000.00 + 8,500.00          = 20,500.00
   *   Mumbai    6,000.00 + 1,999.50          =  7,999.50
   *   (none)    4,000.00                     =  4,000.00
   *   ---------------------------------------------------
   *   total                                    32,499.50
   *
   * 20,500.00 + 7,999.50 + 4,000.00 = 32,499.50, and the coverage is
   * 28,499.50 / 32,499.50 = 0.876919... — seven eighths of the money has a
   * city, and the page must say so rather than imply all of it does.
   */
  const rows: RevenueRow[] = [
    { amount: D("12000.00"), city: "Gurgaon", subject: "Physics", tutor: "Asha R", tutorId: "t-1", source: "card" },
    { amount: D("8500.00"), city: "Gurgaon", subject: null, tutor: "Asha R", tutorId: "t-1", source: "upi" },
    { amount: D("6000.00"), city: "Mumbai", subject: "Maths AA", tutor: "Dev P", tutorId: "t-2", source: "card" },
    { amount: D("1999.50"), city: "Mumbai", subject: "Maths AA", tutor: "Dev P", tutorId: "t-2", source: null },
    { amount: D("4000.00"), city: null, subject: null, tutor: null, tutorId: null, source: "card" },
  ];

  it("totals the hand-computed figure", () => {
    const byCity = groupRevenue(rows, "city");
    expect(byCity.total.toFixed(2)).toBe("32499.50");
  });

  it("adds the groups up to the total, including the unattributed one", () => {
    for (const facet of ["city", "subject", "tutor", "source"] as const) {
      const breakdown = groupRevenue(rows, facet);
      const summed = breakdown.groups.reduce(
        (total, group) => total.plus(group.amount),
        new Prisma.Decimal(0),
      );
      expect(summed.toFixed(2), facet).toBe(breakdown.total.toFixed(2));
    }
  });

  it("groups cities by the hand-computed subtotals, biggest first", () => {
    const byCity = groupRevenue(rows, "city");
    expect(byCity.groups.map((g) => [g.label, g.amount.toFixed(2)])).toEqual([
      ["Gurgaon", "20500.00"],
      ["Mumbai", "7999.50"],
      ["Not recorded", "4000.00"],
    ]);
  });

  it("reports how partial the grouping is instead of implying completeness", () => {
    const byCity = groupRevenue(rows, "city");
    // 28,499.50 of 32,499.50 carries a city.
    expect(byCity.attributed.toFixed(2)).toBe("28499.50");
    expect(byCity.unattributed.toFixed(2)).toBe("4000.00");
    expect(byCity.unattributedRows).toBe(1);
    expect(byCity.coverage).toBeCloseTo(28499.5 / 32499.5, 10);

    // Subject is the thinnest facet: only the rows with a linked package.
    const bySubject = groupRevenue(rows, "subject");
    expect(bySubject.attributed.toFixed(2)).toBe("19999.50");
    expect(bySubject.unattributedRows).toBe(2);
  });

  it("keys tutors by id so a shared display name stays two rows", () => {
    const sameName: RevenueRow[] = [
      { amount: D("1000.00"), tutor: "A Sharma", tutorId: "t-9" },
      { amount: D("2000.00"), tutor: "A Sharma", tutorId: "t-10" },
    ];
    const byTutor = groupRevenue(sameName, "tutor");
    expect(byTutor.groups).toHaveLength(2);
    expect(byTutor.groups.map((g) => g.key)).toEqual(["t-10", "t-9"]);
  });

  it("does not reach Object.prototype through a database value", () => {
    const hostile: RevenueRow[] = [
      { amount: D("500.00"), city: "__proto__" },
      { amount: D("250.00"), city: "constructor" },
    ];
    const byCity = groupRevenue(hostile, "city");
    expect(byCity.groups.map((g) => g.amount.toFixed(2))).toEqual(["500.00", "250.00"]);
    expect(byCity.total.toFixed(2)).toBe("750.00");
  });

  it("leaves every share null rather than NaN when nothing was paid", () => {
    const nothing = groupRevenue([], "city");
    expect(nothing.total.toFixed(2)).toBe("0.00");
    expect(nothing.coverage).toBeNull();
    expect(nothing.groups).toEqual([]);

    // A zero-value paid row is not the same as no rows: there IS a row, but
    // still nothing to divide by.
    const zeroRow = groupRevenue([{ amount: D("0.00"), city: "Gurgaon" }], "city");
    expect(zeroRow.groups[0]!.share).toBeNull();
    expect(zeroRow.coverage).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */

describe("collection rate", () => {
  /**
   * Longhand. Gross is amount + tax:
   *
   *   issued  10,000.00 + 1,800.00 tax = 11,800.00   (not collected)
   *   paid     5,000.00 +   900.00 tax =  5,900.00   (collected)
   *   paid     2,000.00 +     0.00 tax =  2,000.00   (collected)
   *   draft    9,999.99                 -> ignored, never put to a payer
   *   void    50,000.00                 -> ignored, withdrawn
   *   ---------------------------------------------------------------
   *   issued  11,800.00 + 5,900.00 + 2,000.00 = 19,700.00
   *   collected          5,900.00 + 2,000.00 =  7,900.00
   *   rate     7,900.00 / 19,700.00           = 0.401015...
   */
  const invoices: InvoiceRow[] = [
    { status: "issued", amount: D("10000.00"), tax: D("1800.00") },
    { status: "paid", amount: D("5000.00"), tax: D("900.00") },
    { status: "paid", amount: D("2000.00"), tax: D("0.00") },
    { status: "draft", amount: D("9999.99"), tax: D("0.00") },
    { status: "void", amount: D("50000.00"), tax: D("0.00") },
  ];

  it("matches the hand-computed figures", () => {
    const collection = collectionRate(invoices);
    expect(collection.issued.toFixed(2)).toBe("19700.00");
    expect(collection.collected.toFixed(2)).toBe("7900.00");
    expect(collection.outstanding.toFixed(2)).toBe("11800.00");
    expect(collection.issuedCount).toBe(3);
    expect(collection.paidCount).toBe(2);
    expect(collection.rate).toBeCloseTo(7900 / 19700, 10);
  });

  it("is null, not zero, when nothing was issued", () => {
    // Zero would say "we collect nothing" — a claim about performance, where
    // the truth is that nobody has been invoiced yet.
    expect(collectionRate([]).rate).toBeNull();
    expect(collectionRate([{ status: "draft", amount: D("500.00") }]).rate).toBeNull();
  });

  it("reads 0 as a real rate when something was issued and none of it paid", () => {
    const none = collectionRate([{ status: "issued", amount: D("1000.00") }]);
    expect(none.rate).toBe(0);
  });

  it("treats a missing tax column as zero rather than refusing the row", () => {
    const collection = collectionRate([{ status: "paid", amount: D("100.00") }]);
    expect(collection.collected.toFixed(2)).toBe("100.00");
  });
});

/* -------------------------------------------------------------------------- */

describe("ageing", () => {
  const NOW = new Date("2026-11-11T12:00:00+05:30");
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

  it("puts each invoice in the bucket its day count names", () => {
    expect(ageingBucket(new Date("2026-12-01T00:00:00+05:30"), NOW)).toBe("current");
    expect(ageingBucket(NOW, NOW)).toBe("current");
    expect(ageingBucket(daysAgo(1), NOW)).toBe("1-30");
    expect(ageingBucket(daysAgo(30), NOW)).toBe("1-30");
    expect(ageingBucket(daysAgo(31), NOW)).toBe("31-60");
    expect(ageingBucket(daysAgo(60), NOW)).toBe("31-60");
    expect(ageingBucket(daysAgo(61), NOW)).toBe("61-90");
    expect(ageingBucket(daysAgo(90), NOW)).toBe("61-90");
    expect(ageingBucket(daysAgo(91), NOW)).toBe("90+");
    expect(ageingBucket(daysAgo(900), NOW)).toBe("90+");
  });

  it("files an undated invoice as undated, never as current", () => {
    // Nothing is known about when it falls due, and calling it current is how
    // a year-old debt reads as fresh.
    expect(ageingBucket(null, NOW)).toBe("undated");
    expect(ageingBucket(undefined, NOW)).toBe("undated");
    expect(ageingBucket(new Date("not a date"), NOW)).toBe("undated");
  });

  it("does not round a part-day into the next bucket", () => {
    // 30 days and 23 hours has not completed a 31st day.
    const nearly31 = new Date(NOW.getTime() - (30 * 86_400_000 + 23 * 3_600_000));
    expect(daysPastDue(nearly31, NOW)).toBe(30);
    expect(ageingBucket(nearly31, NOW)).toBe("1-30");
  });

  /**
   * Longhand, gross (amount + tax):
   *
   *   current  3,000.00                       =  3,000.00
   *   1-30     1,000.00 + 180.00 tax          =  1,180.00
   *   31-60    2,500.00                       =  2,500.00
   *   90+      7,000.00                       =  7,000.00
   *   undated    450.00                       =    450.00
   *   paid     9,000.00  -> not unpaid, ignored
   *   -----------------------------------------------------
   *   total unpaid                              14,130.00
   *   overdue (1-30 + 31-60 + 90+)              10,680.00
   */
  const invoices: InvoiceRow[] = [
    { status: "issued", amount: D("3000.00"), dueAt: new Date("2026-12-25T00:00:00+05:30") },
    { status: "issued", amount: D("1000.00"), tax: D("180.00"), dueAt: daysAgo(10) },
    { status: "issued", amount: D("2500.00"), dueAt: daysAgo(45) },
    { status: "issued", amount: D("7000.00"), dueAt: daysAgo(200) },
    { status: "issued", amount: D("450.00"), dueAt: null },
    { status: "paid", amount: D("9000.00"), dueAt: daysAgo(400) },
  ];

  it("buckets the hand-computed fixture", () => {
    const ageing = ageInvoices(invoices, NOW);
    expect(
      Object.fromEntries(ageing.buckets.map((b) => [b.key, b.amount.toFixed(2)])),
    ).toEqual({
      current: "3000.00",
      "1-30": "1180.00",
      "31-60": "2500.00",
      "61-90": "0.00",
      "90+": "7000.00",
      undated: "450.00",
    });
    expect(ageing.total.toFixed(2)).toBe("14130.00");
    expect(ageing.overdue.toFixed(2)).toBe("10680.00");
    expect(ageing.overdueCount).toBe(3);
  });

  it("ages a paid invoice not at all, however late it was", () => {
    // The paid 9,000.00 above is 400 days past its due date and must not
    // appear as debt anybody chases.
    const ageing = ageInvoices(invoices, NOW);
    const sumOf = ageing.buckets.reduce((t, b) => t.plus(b.amount), new Prisma.Decimal(0));
    expect(sumOf.toFixed(2)).toBe("14130.00");
  });

  it("always returns all six buckets, so an empty one is visibly empty", () => {
    const ageing = ageInvoices([], NOW);
    expect(ageing.buckets).toHaveLength(6);
    expect(ageing.total.toFixed(2)).toBe("0.00");
  });
});

/* -------------------------------------------------------------------------- */

describe("refund rate", () => {
  /**
   * Longhand, by value:
   *
   *   settled  8,000.00 + 1,250.50 = 9,250.50
   *   paid revenue                  = 92,505.00
   *   rate     9,250.50 / 92,505.00 = 0.1000054...  (just over 10%)
   *
   * By count it would be 2 settled out of 5 rows = 40%, which is the number
   * this metric must NOT report: it would make one trivial refund look like a
   * crisis and one huge refund look like nothing.
   */
  const refunds = [
    { status: "settled", amount: D("8000.00") },
    { status: "settled", amount: D("1250.50") },
    { status: "requested", amount: D("50000.00") },
    { status: "approved", amount: D("300.00") },
    { status: "failed", amount: D("999.00") },
    { status: "declined", amount: D("40000.00") },
  ];

  it("measures by value, not by count", () => {
    const summary = refundRate(D("92505.00"), refunds);
    expect(summary.refunded.toFixed(2)).toBe("9250.50");
    expect(summary.settledCount).toBe(2);
    expect(summary.rate).toBeCloseTo(9250.5 / 92505, 10);
    // 2/6 = 0.333..., the count-based answer, must not be what comes back.
    expect(summary.rate).not.toBeCloseTo(2 / 6, 4);
  });

  it("surfaces refunds still in flight instead of folding them in", () => {
    const summary = refundRate(D("92505.00"), refunds);
    // requested 50,000.00 + approved 300.00 = 50,300.00, not yet money gone.
    expect(summary.inFlight.toFixed(2)).toBe("50300.00");
    expect(summary.inFlightCount).toBe(2);
    expect(summary.refunded.toFixed(2)).toBe("9250.50");
  });

  it("is null, not zero, when no revenue was taken", () => {
    expect(refundRate(D("0.00"), refunds).rate).toBeNull();
    expect(refundRate(D("0.00"), []).rate).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */

describe("lifetime value", () => {
  /**
   * Longhand. Attributable rows only:
   *
   *   s-1   15,000.00 + 7,500.00 = 22,500.00
   *   s-2    9,000.00            =  9,000.00
   *   s-3    1,500.00            =  1,500.00
   *   -------------------------------------------
   *   attributed                   33,000.00 over 3 students
   *   average  33,000.00 / 3     = 11,000.00
   *
   * Two historic rows (null studentId) hold 40,000.00 between them. Folded in
   * they would give 73,000.00 / 3 = 24,333.33 and attribute a stranger's money
   * to three known students; dropped silently they would leave the headline
   * "LTV 11,000" looking like it covered everything.
   */
  const rows = [
    { studentId: "s-1", amount: D("15000.00") },
    { studentId: "s-1", amount: D("7500.00") },
    { studentId: "s-2", amount: D("9000.00") },
    { studentId: "s-3", amount: D("1500.00") },
    { studentId: null, amount: D("25000.00") },
    { studentId: null, amount: D("15000.00") },
  ];

  it("averages only what can be attributed, to the rupee", () => {
    const ltv = lifetimeValue(rows);
    expect(ltv.students).toBe(3);
    expect(ltv.attributed.toFixed(2)).toBe("33000.00");
    expect(ltv.average!.toFixed(2)).toBe("11000.00");
  });

  it("says how much was excluded, so the figure is not read as complete", () => {
    const ltv = lifetimeValue(rows);
    expect(ltv.excludedRows).toBe(2);
    expect(ltv.excludedAmount.toFixed(2)).toBe("40000.00");
  });

  it("treats a blank id as unattributable, not as a student called ''", () => {
    const ltv = lifetimeValue([{ studentId: "   ", amount: D("100.00") }]);
    expect(ltv.students).toBe(0);
    expect(ltv.excludedRows).toBe(1);
  });

  it("is null, not zero, when nothing can be attributed", () => {
    const ltv = lifetimeValue([{ studentId: null, amount: D("5000.00") }]);
    expect(ltv.average).toBeNull();
    expect(lifetimeValue([]).average).toBeNull();
  });

  it("rounds the average once, half-up, instead of carrying a fraction", () => {
    // 100.00 / 3 = 33.3333... -> 33.33;  200.00 / 3 = 66.6666... -> 66.67
    const a = lifetimeValue([
      { studentId: "s-1", amount: D("40.00") },
      { studentId: "s-2", amount: D("30.00") },
      { studentId: "s-3", amount: D("30.00") },
    ]);
    expect(a.average!.toFixed(2)).toBe("33.33");

    const b = lifetimeValue([
      { studentId: "s-1", amount: D("100.00") },
      { studentId: "s-2", amount: D("60.00") },
      { studentId: "s-3", amount: D("40.00") },
    ]);
    expect(b.average!.toFixed(2)).toBe("66.67");
  });
});

/* -------------------------------------------------------------------------- */

describe("abandoned checkouts", () => {
  /**
   * Longhand:
   *
   *   pending  12,000.00 + 500.00 = 12,500.00  over 2 rows
   *   failed    3,000.00          =  3,000.00  over 1 row
   *   paid     20,000.00          -> not abandoned
   *   -------------------------------------------------------
   *   abandoned 15,500.00 over 3 of 4 attempts = 0.75
   */
  const rows = [
    { status: "pending", amount: D("12000.00") },
    { status: "pending", amount: D("500.00") },
    { status: "failed", amount: D("3000.00") },
    { status: "paid", amount: D("20000.00") },
  ];

  it("counts and values the hand-computed fixture", () => {
    const abandoned = abandonedCheckouts(rows);
    expect(abandoned.pending.count).toBe(2);
    expect(abandoned.pending.value.toFixed(2)).toBe("12500.00");
    expect(abandoned.failed.value.toFixed(2)).toBe("3000.00");
    expect(abandoned.count).toBe(3);
    expect(abandoned.value.toFixed(2)).toBe("15500.00");
    expect(abandoned.attempts).toBe(4);
    expect(abandoned.rate).toBe(0.75);
  });

  it("keeps still-open apart from declined, because they need different work", () => {
    const abandoned = abandonedCheckouts(rows);
    expect(abandoned.pending.count).toBe(2);
    expect(abandoned.failed.count).toBe(1);
  });

  it("is null, not zero, when nobody has tried to check out", () => {
    expect(abandonedCheckouts([]).rate).toBeNull();
    expect(abandonedCheckouts([]).value.toFixed(2)).toBe("0.00");
  });
});

/* -------------------------------------------------------------------------- */

describe("MRR from packages", () => {
  const entry = (overrides: Partial<LedgerEntryRow>): LedgerEntryRow => ({
    entryDate: new Date("2026-11-05T10:00:00+05:30"),
    account: "deferred_revenue",
    debit: D("0.00"),
    credit: D("0.00"),
    refType: "TuitionPackage",
    ...overrides,
  });

  /**
   * One ten-session package at 2,000.00 per session, sold on 1 September for
   * 20,000.00, taught across three months:
   *
   *   Sep: 2 sessions x 2,000.00 =  4,000.00
   *   Oct: 5 sessions x 2,000.00 = 10,000.00
   *   Nov: 1 session  x 2,000.00 =  2,000.00
   *   --------------------------------------
   *   recognised                   16,000.00 over 8 sessions
   *   sold                         20,000.00
   *   still deferred                4,000.00  (2 sessions untaught)
   *
   * Booking the sale instead would report September as 20,000.00 and October
   * and November as nothing — one brilliant month and two dead ones, from the
   * same teaching.
   */
  const entries: LedgerEntryRow[] = [
    entry({ entryDate: new Date("2026-09-01T09:00:00+05:30"), credit: D("20000.00") }),
    entry({ entryDate: new Date("2026-09-10T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-09-24T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-10-02T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-10-09T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-10-16T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-10-23T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-10-30T09:00:00+05:30"), debit: D("2000.00") }),
    entry({ entryDate: new Date("2026-11-06T09:00:00+05:30"), debit: D("2000.00") }),
  ];

  it("recognises per month taught, not on the day it sold", () => {
    const revenue = packageRevenue(entries);
    expect(revenue.months.map((m) => [m.month, m.amount.toFixed(2), m.sessions])).toEqual([
      ["2026-11", "2000.00", 1],
      ["2026-10", "10000.00", 5],
      ["2026-09", "4000.00", 2],
    ]);
    // September is 4,000.00 — the two sessions actually taught — not the
    // 20,000.00 that landed in the bank that month.
    expect(recognisedIn(revenue, "2026-09")!.toFixed(2)).toBe("4000.00");
    expect(recognisedIn(revenue, "2026-09")!.toFixed(2)).not.toBe("20000.00");
  });

  it("totals the hand-computed recognition and the liability left over", () => {
    const revenue = packageRevenue(entries);
    expect(revenue.recognised.toFixed(2)).toBe("16000.00");
    expect(revenue.sessions).toBe(8);
    expect(revenue.sold.toFixed(2)).toBe("20000.00");
    expect(revenue.deferredBalance.toFixed(2)).toBe("4000.00");
  });

  it("puts the newest month first, so months[0] is the latest", () => {
    expect(packageRevenue(entries).months[0]!.month).toBe("2026-11");
  });

  it("ignores entries from any other account or reference", () => {
    const noise: LedgerEntryRow[] = [
      ...entries,
      // A payment's commission is revenue, but it is not package recognition.
      entry({ account: "commission", debit: D("99999.00") }),
      // A refund against deferred revenue is not a session delivered.
      entry({ refType: "Refund", debit: D("88888.00") }),
    ];
    expect(packageRevenue(noise).recognised.toFixed(2)).toBe("16000.00");
  });

  it("returns no months rather than a zero month when nothing was delivered", () => {
    const soldOnly = packageRevenue([
      entry({ entryDate: new Date("2026-11-01T09:00:00+05:30"), credit: D("20000.00") }),
    ]);
    expect(soldOnly.months).toEqual([]);
    expect(soldOnly.recognised.toFixed(2)).toBe("0.00");
    // The whole package is still a liability, which is the honest reading.
    expect(soldOnly.deferredBalance.toFixed(2)).toBe("20000.00");
    expect(recognisedIn(soldOnly, "2026-11")).toBeNull();
  });

  it("buckets a month boundary in IST, not UTC", () => {
    // 01:30 IST on 1 November is 20:00 UTC on 31 October. Under UTC this
    // session would be recognised in the wrong month, at both ends of every
    // month, for the whole series.
    const justAfterMidnightIST = new Date("2026-11-01T01:30:00+05:30");
    expect(monthKey(justAfterMidnightIST)).toBe("2026-11");
    const revenue = packageRevenue([entry({ entryDate: justAfterMidnightIST, debit: D("2000.00") })]);
    expect(revenue.months[0]!.month).toBe("2026-11");
  });
});

/* -------------------------------------------------------------------------- */

describe("ratioOf", () => {
  it("divides in Decimal and hands back a plain ratio", () => {
    expect(ratioOf(D("1.00"), D("8.00"))).toBe(0.125);
  });

  it("is null on a zero denominator, never NaN", () => {
    expect(ratioOf(D("5.00"), D("0.00"))).toBeNull();
    expect(ratioOf(D("0.00"), D("0.00"))).toBeNull();
  });

  it("does not inherit a float's drift", () => {
    // 0.1 + 0.2 as floats is 0.30000000000000004; as Decimals it is 0.3, so
    // dividing by it gives exactly 1.
    const tenth = D("0.10");
    const fifth = D("0.20");
    expect(ratioOf(tenth.plus(fifth), D("0.30"))).toBe(1);
  });
});
