import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { toMoney } from "../decimal";
import {
  ACCOUNTS,
  LedgerError,
  buildTransaction,
  isBalanced,
  recordCancellationFee,
  recordOneOffSessionDelivered,
  recordPackageSale,
  recordPayment,
  recordPayout,
  recordRefund,
  recordSessionDelivered,
  toStoredEntries,
  totals,
  unbalancedGroups,
} from "../ledger";

/**
 * Double-entry.
 *
 * The spec asks for three properties: every entry balances, debits equal
 * credits per transaction, and no float arithmetic anywhere.
 *
 * The first two are the same invariant seen from two angles, and it is the
 * only thing that makes a ledger checkable — you never have to trust a single
 * write, only that each group sums to zero. So every builder here is asserted
 * to balance, and the amounts are hand-computed rather than recomputed from
 * the implementation.
 *
 * A fourth property is asserted that the spec does not name but a ledger lives
 * or dies by: **cash moves exactly once per transaction**. A transaction can
 * balance perfectly and still claim twice as much money moved as actually
 * left the account — which is a bug I wrote into `recordRefund` first time
 * round, and which balancing alone did not catch.
 */

const DATE = new Date("2026-03-01T12:00:00Z");

/** Net movement on one account across a group: debits minus credits. */
function net(entries: readonly { account: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[], account: string) {
  return entries
    .filter((entry) => entry.account === account)
    .reduce((sum, entry) => sum.plus(entry.debit).minus(entry.credit), new Prisma.Decimal(0));
}

describe("every transaction balances", () => {
  it("balances a payment", () => {
    // 5,000 in; 20% (1,000) kept; 4,000 owed to the tutor.
    const entries = recordPayment({
      txnId: "t1",
      paymentId: "p1",
      gross: 5000,
      commission: 1000,
      entryDate: DATE,
    });
    expect(isBalanced(entries)).toBe(true);

    const { debits, credits } = totals(entries);
    expect(debits.toFixed(2)).toBe("5000.00");
    expect(credits.toFixed(2)).toBe("5000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-1000.00");
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-4000.00");
  });

  it("balances a payment carrying a gateway fee", () => {
    // 5,000 in, 1,000 commission, 118.00 fee. Cash nets 4,882.00.
    const entries = recordPayment({
      txnId: "t2",
      paymentId: "p2",
      gross: 5000,
      commission: 1000,
      gatewayFee: "118.00",
      entryDate: DATE,
    });
    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.cash).toFixed(2)).toBe("4882.00");
    expect(net(entries, ACCOUNTS.fees).toFixed(2)).toBe("118.00");
    // The fee is ours, not the tutor's: their share is untouched by it.
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-4000.00");
  });

  it("balances a refund and moves cash exactly once", () => {
    /**
     * The bug this test exists for. An earlier version debited a `refunds`
     * account AND the two sources for the same money, then credited cash for
     * double the amount to make it balance — so the ledger claimed 2,000 left
     * the account when 1,000 did. Balancing did not catch it; this does.
     */
    const entries = recordRefund({
      txnId: "t3",
      refundId: "r1",
      amount: 1000,
      fromTutorPayable: 800,
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.cash).toFixed(2)).toBe("-1000.00");
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("800.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("200.00");
    // And the total that moved is the refund, not twice it.
    expect(totals(entries).debits.toFixed(2)).toBe("1000.00");
  });

  it("books a goodwill refund against revenue when no source is named", () => {
    const entries = recordRefund({ txnId: "t4", refundId: "r2", amount: 500, entryDate: DATE });
    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.refunds).toFixed(2)).toBe("500.00");
    expect(net(entries, ACCOUNTS.cash).toFixed(2)).toBe("-500.00");
  });

  it("balances a payout and settles the liability", () => {
    const entries = recordPayout({ txnId: "t5", payoutId: "po1", netAmount: 4000, entryDate: DATE });
    expect(isBalanced(entries)).toBe(true);
    // The payable goes down; no revenue moves, because it was recognised when
    // the student paid.
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("4000.00");
    expect(net(entries, ACCOUNTS.cash).toFixed(2)).toBe("-4000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("0.00");
  });

  it("holds a package sale as deferred revenue, not as earnings", () => {
    // A package is a promise. Booking it as revenue on the day it sells
    // overstates the month and leaves nothing to book when teaching happens.
    const entries = recordPackageSale({ txnId: "t6", packageId: "k1", amount: 12000, entryDate: DATE });
    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("-12000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("0.00");
  });

  it("converts deferred revenue when a session is delivered", () => {
    // One 1,200 session at 20%: 240 kept, 960 owed.
    const entries = recordSessionDelivered({
      txnId: "t7",
      packageId: "k1",
      rate: 1200,
      commission: 240,
      entryDate: DATE,
    });
    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("1200.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-240.00");
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-960.00");
    // No cash moves — the money arrived when the package was sold.
    expect(net(entries, ACCOUNTS.cash).toFixed(2)).toBe("0.00");
  });

  it("a full package sale then full delivery leaves deferred revenue at zero", () => {
    const sale = recordPackageSale({ txnId: "s", packageId: "k2", amount: 2400, entryDate: DATE });
    const first = recordSessionDelivered({ txnId: "d1", packageId: "k2", rate: 1200, commission: 240, entryDate: DATE });
    const second = recordSessionDelivered({ txnId: "d2", packageId: "k2", rate: 1200, commission: 240, entryDate: DATE });
    const all = [...sale, ...first, ...second];
    expect(net(all, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("0.00");
    expect(net(all, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-1920.00");
  });
});

describe("refusing what cannot be posted", () => {
  it("refuses a one-sided transaction", () => {
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        lines: [{ account: ACCOUNTS.cash, debit: 100 }],
      }),
    ).toThrow(LedgerError);
  });

  it("refuses an entry that is both a debit and a credit", () => {
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        lines: [
          { account: ACCOUNTS.cash, debit: 100, credit: 100 },
          { account: ACCOUNTS.commission, credit: 100 },
        ],
      }),
    ).toThrow(/either a debit or a credit/);
  });

  it("refuses a negative amount", () => {
    // A negative debit is a credit written backwards. Allowing it would make
    // the sign the source of truth instead of the column.
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        lines: [
          { account: ACCOUNTS.cash, debit: -100 },
          { account: ACCOUNTS.commission, credit: -100 },
        ],
      }),
    ).toThrow(/never negative/);
  });

  it("refuses a zero entry", () => {
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        lines: [
          { account: ACCOUNTS.cash, debit: 0 },
          { account: ACCOUNTS.commission, credit: 0 },
        ],
      }),
    ).toThrow(/records nothing/);
  });

  it("refuses an unknown account", () => {
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        // @ts-expect-error — deliberately wrong, this is the guard under test
        lines: [{ account: "slush_fund", debit: 100 }, { account: ACCOUNTS.cash, credit: 100 }],
      }),
    ).toThrow(/Unknown account/);
  });

  it("refuses a group that does not balance", () => {
    expect(() =>
      buildTransaction({
        txnId: "x",
        refType: "Payment",
        refId: "p",
        entryDate: DATE,
        lines: [
          { account: ACCOUNTS.cash, debit: 100 },
          { account: ACCOUNTS.commission, credit: 99 },
        ],
      }),
    ).toThrow(/does not balance/);
  });

  it("refuses commission larger than the payment", () => {
    expect(() =>
      recordPayment({ txnId: "x", paymentId: "p", gross: 100, commission: 150, entryDate: DATE }),
    ).toThrow(/cannot exceed/);
  });
});

describe("auditing the whole ledger", () => {
  it("finds nothing wrong with balanced groups", () => {
    const entries = [
      ...recordPayment({ txnId: "a", paymentId: "p1", gross: 1000, commission: 200, entryDate: DATE }),
      ...recordPayout({ txnId: "b", payoutId: "po1", netAmount: 800, entryDate: DATE }),
    ];
    expect(unbalancedGroups(entries)).toEqual([]);
  });

  it("names exactly the group that does not balance", () => {
    const good = recordPayment({ txnId: "good", paymentId: "p1", gross: 1000, commission: 200, entryDate: DATE });
    // Hand-built, because the builders refuse to produce this.
    const bad = [
      { txnId: "bad", debit: toMoney(500), credit: toMoney(0) },
      { txnId: "bad", debit: toMoney(0), credit: toMoney(400) },
    ];

    const problems = unbalancedGroups([...good, ...bad]);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.txnId).toBe("bad");
    expect(problems[0]!.difference.toFixed(2)).toBe("100.00");
  });

  it("reports problems in a stable order", () => {
    const entries = [
      { txnId: "zebra", debit: toMoney(1), credit: toMoney(0) },
      { txnId: "alpha", debit: toMoney(1), credit: toMoney(0) },
    ];
    expect(unbalancedGroups(entries).map((p) => p.txnId)).toEqual(["alpha", "zebra"]);
  });
});

describe("no float arithmetic anywhere", () => {
  it("stores amounts as fixed-scale strings, never numbers", () => {
    const stored = toStoredEntries(
      recordPayment({ txnId: "t", paymentId: "p", gross: "0.30", commission: "0.03", entryDate: DATE }),
    );
    for (const row of stored) {
      expect(typeof row.debit).toBe("string");
      expect(typeof row.credit).toBe("string");
      expect(row.debit).toMatch(/^\d+\.\d{2}$/);
    }
  });

  it("balances where floats would not", () => {
    // Three 0.10 entries total 0.30 exactly. In IEEE-754 they total
    // 0.30000000000000004 and this group would not balance.
    const entries = buildTransaction({
      txnId: "float",
      refType: "Payment",
      refId: "p",
      entryDate: DATE,
      lines: [
        { account: ACCOUNTS.cash, debit: "0.10" },
        { account: ACCOUNTS.cash, debit: "0.10" },
        { account: ACCOUNTS.cash, debit: "0.10" },
        { account: ACCOUNTS.commission, credit: "0.30" },
      ],
    });
    expect(isBalanced(entries)).toBe(true);
    expect(totals(entries).debits.toFixed(2)).toBe("0.30");
  });

  it("keeps a thousand small entries exact", () => {
    // A thousand 0.01 debits is 10.00. With floats the sum drifts.
    const lines = Array.from({ length: 1000 }, () => ({ account: ACCOUNTS.cash, debit: "0.01" }));
    const entries = buildTransaction({
      txnId: "many",
      refType: "Payment",
      refId: "p",
      entryDate: DATE,
      lines: [...lines, { account: ACCOUNTS.commission, credit: "10.00" }],
    });
    expect(totals(entries).debits.toFixed(2)).toBe("10.00");
    expect(isBalanced(entries)).toBe(true);
  });
});

describe("a cancellation fee reaches the books", () => {
  /**
   * The gap this closes: `cancelSessionAction` quoted a fee, charged it, wrote
   * it to the session and recorded it in audit metadata — and posted nothing.
   * So `/admin/finance` under-reported by the total of every late
   * cancellation, invisibly: both numbers were individually correct and
   * nothing compared them.
   */

  it("releases a consumed package session from deferred revenue", () => {
    // The family prepaid this session; cancelling late discharges the promise
    // without teaching, so the liability becomes revenue.
    const entries = recordCancellationFee({
      txnId: "t-1",
      sessionId: "s-1",
      fee: "1200.00",
      fromDeferred: true,
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("1200.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-1200.00");
    // Billing a receivable here would charge a family twice for one session.
    expect(net(entries, ACCOUNTS.receivable).toFixed(2)).toBe("0.00");
  });

  it("bills the family when nothing was consumed", () => {
    const entries = recordCancellationFee({
      txnId: "t-2",
      sessionId: "s-2",
      fee: "900.00",
      fromDeferred: false,
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.receivable).toFixed(2)).toBe("900.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-900.00");
    // No prepayment exists to release.
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("0.00");
  });

  it("never credits the tutor for a class they did not teach", () => {
    /**
     * `DEFAULT_POLICY` gives the tutor no share of a cancellation fee. Quietly
     * crediting `tutor_payable` here would have `/admin/payouts` pay a tutor
     * for a cancelled class — and nobody notices until payouts are
     * reconciled by hand.
     */
    for (const fromDeferred of [true, false]) {
      const entries = recordCancellationFee({
        txnId: "t-3",
        sessionId: "s-3",
        fee: "1500.00",
        fromDeferred,
        entryDate: DATE,
      });
      expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("0.00");
    }
  });

  it("posts nothing at all for a waived fee", () => {
    /**
     * An empty group, not a zero-zero pair. A balanced row of zeroes passes
     * every reconciliation check and adds one useless entry per cancellation
     * inside the free window — which is most of them. The zero fee is already
     * recorded on the session, with its explanation.
     */
    expect(
      recordCancellationFee({
        txnId: "t-4",
        sessionId: "s-4",
        fee: "0",
        fromDeferred: true,
        entryDate: DATE,
      }),
    ).toEqual([]);
  });

  it("refuses a negative fee", () => {
    expect(() =>
      recordCancellationFee({
        txnId: "t-5",
        sessionId: "s-5",
        fee: "-100",
        fromDeferred: false,
        entryDate: DATE,
      }),
    ).toThrow(LedgerError);
  });

  it("references the session, so finance can trace the charge", () => {
    // `refType`/`refId` are how somebody answers "what is this 1,200 for?".
    const entries = recordCancellationFee({
      txnId: "t-6",
      sessionId: "sess-abc",
      fee: "1200",
      fromDeferred: true,
      entryDate: DATE,
    });
    expect(entries.every((e) => e.refType === "TeachingSession")).toBe(true);
    expect(entries.every((e) => e.refId === "sess-abc")).toBe(true);
  });
});

describe("a one-off class delivered", () => {
  it("debits receivable, never deferred revenue", () => {
    /**
     * `recordSessionDelivered` debits `deferred_revenue`, which is right for a
     * package — the family prepaid and the liability is released per session.
     * A one-off has no prepayment, so using that function would drive
     * `deferred_revenue` negative: a balance meaning "we delivered more than
     * we ever sold", which is nonsense on a balance sheet.
     */
    const entries = recordOneOffSessionDelivered({
      txnId: "t-7",
      sessionId: "s-7",
      rate: "2000.00",
      commission: "400.00",
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.receivable).toFixed(2)).toBe("2000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-400.00");
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-1600.00");
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("0.00");
  });

  it("refuses commission above the rate", () => {
    // Otherwise the tutor's share is negative and the group balances while
    // claiming we owe the tutor less than nothing.
    expect(() =>
      recordOneOffSessionDelivered({
        txnId: "t-8",
        sessionId: "s-8",
        rate: "500",
        commission: "600",
        entryDate: DATE,
      }),
    ).toThrow(LedgerError);
  });

  it("posts nothing for a zero-rate class", () => {
    // A converted demo is free. An empty group keeps the ledger free of rows
    // that say nothing happened.
    expect(
      recordOneOffSessionDelivered({
        txnId: "t-9",
        sessionId: "s-9",
        rate: "0",
        commission: "0",
        entryDate: DATE,
      }),
    ).toEqual([]);
  });

  it("gives the whole rate to the tutor when commission is zero", () => {
    const entries = recordOneOffSessionDelivered({
      txnId: "t-10",
      sessionId: "s-10",
      rate: "1000",
      commission: "0",
      entryDate: DATE,
    });
    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("-1000.00");
    // No zero-value commission row: an entry for nothing is noise.
    expect(entries.some((e) => e.account === ACCOUNTS.commission)).toBe(false);
  });
});

describe("a consumed session discharges its whole liability", () => {
  /**
   * The defect: `sessionsUsed` went up by a WHOLE session while only the fee
   * left `deferred_revenue`. A 10 x 1,000 package with nine delivered and the
   * tenth cancelled late at a 50% fee was left holding a 500 credit against a
   * package with zero deliverable sessions — a promise to teach a lesson that
   * can never be taught, permanent, on the balance sheet. And `insights.ts`
   * recognises revenue from `deferred_revenue` debits, so it under-reported
   * by half the value of every late-cancelled package session.
   */

  it("releases the session's value, not merely the fee", () => {
    const entries = recordCancellationFee({
      txnId: "t-cf-1",
      sessionId: "s-1",
      fee: "500.00",
      fromDeferred: true,
      sessionValue: "1000.00",
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    // The whole obligation leaves, because the session is gone.
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("1000.00");
    // 500 charged as the fee, 500 forfeited — both earned, because the policy
    // consumed the session and nothing is refunded.
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-1000.00");
    expect(net(entries, ACCOUNTS.tutorPayable).toFixed(2)).toBe("0.00");
  });

  it("leaves no residue on a package that is now fully consumed", () => {
    // The reviewer's scenario, end to end: sale, nine deliveries, one late
    // cancellation. `deferred_revenue` must land exactly on zero.
    const sale = recordPackageSale({
      txnId: "t-sale",
      packageId: "pkg-1",
      amount: "10000.00",
      entryDate: DATE,
    });
    const delivered = Array.from({ length: 9 }, (_, i) =>
      recordSessionDelivered({
        txnId: `t-d-${i}`,
        packageId: "pkg-1",
        rate: "1000.00",
        commission: "200.00",
        entryDate: DATE,
      }),
    ).flat();
    const cancelled = recordCancellationFee({
      txnId: "t-cxl",
      sessionId: "s-10",
      fee: "500.00",
      fromDeferred: true,
      sessionValue: "1000.00",
      entryDate: DATE,
    });

    const all = [...sale, ...delivered, ...cancelled];
    expect(net(all, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("0.00");
    expect(isBalanced(all)).toBe(true);
  });

  it("releases only the fee when nothing was consumed", () => {
    // A one-off, or a package with no session left to burn: no prepayment was
    // released, so the family owes the fee and no liability is discharged.
    const entries = recordCancellationFee({
      txnId: "t-cf-2",
      sessionId: "s-2",
      fee: "500.00",
      fromDeferred: false,
      sessionValue: "1000.00",
      entryDate: DATE,
    });

    expect(net(entries, ACCOUNTS.receivable).toFixed(2)).toBe("500.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-500.00");
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("0.00");
  });

  it("is unchanged when the fee already equals the session value", () => {
    // A no-show at 100%: the two figures coincide, which is why that branch
    // happened to be correct before this fix.
    const entries = recordCancellationFee({
      txnId: "t-cf-3",
      sessionId: "s-3",
      fee: "1000.00",
      fromDeferred: true,
      sessionValue: "1000.00",
      entryDate: DATE,
    });

    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("1000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-1000.00");
    expect(entries).toHaveLength(2);
  });

  it("posts nothing for a waived fee that consumed nothing", () => {
    /**
     * The common case by far, and the one the empty group exists for: a
     * cancellation inside the free window. `quoteCancellation` sets
     * `consumesSession: false` on every waived branch, so the caller passes
     * `fromDeferred: false` and there is nothing to release and nothing to
     * charge.
     */
    expect(
      recordCancellationFee({
        txnId: "t-cf-4",
        sessionId: "s-4",
        fee: "0",
        fromDeferred: false,
        sessionValue: "1000.00",
        entryDate: DATE,
      }),
    ).toEqual([]);
  });

  it("still discharges the liability if a session was consumed with no fee", () => {
    /**
     * Unreachable through `quoteCancellation` today — every waived branch sets
     * `consumesSession: false` — but asserted because the alternative is the
     * exact bug this block fixes. If a policy ever waives the fee AND takes
     * the session, the lesson is still gone and the obligation to teach it
     * must leave the books. Returning an empty group there would strand the
     * liability for ever, which is how this was broken in the first place.
     */
    const entries = recordCancellationFee({
      txnId: "t-cf-5",
      sessionId: "s-5",
      fee: "0",
      fromDeferred: true,
      sessionValue: "1000.00",
      entryDate: DATE,
    });

    expect(isBalanced(entries)).toBe(true);
    expect(net(entries, ACCOUNTS.deferredRevenue).toFixed(2)).toBe("1000.00");
    expect(net(entries, ACCOUNTS.commission).toFixed(2)).toBe("-1000.00");
  });
});
