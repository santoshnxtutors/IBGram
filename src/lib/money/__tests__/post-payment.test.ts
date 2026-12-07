import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Gateway payments reach the ledger.
 *
 * This covers the gap that made every other ledger check meaningless. The
 * admin console's own writers all posted correctly, but `syncPayment` — the
 * only writer that marks a REAL Razorpay payment paid — wrote the status and
 * nothing else. Production had 14 paid payments and zero `LedgerEntry` rows.
 *
 * Nothing caught it because every check was about BALANCE, and an empty table
 * balances: `unbalancedGroups` returned `[]` and the live "every transaction
 * balances" test passed, both truthfully and uselessly. So the assertions here
 * are about rows EXISTING and carrying the right amounts, not about balance —
 * balance is already covered in `ledger.test.ts`.
 */

const db = vi.hoisted(() => ({
  payment: { findUnique: vi.fn(), findMany: vi.fn() },
  ledgerEntry: { count: vi.fn(), createMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  tutorLocation: { findFirst: vi.fn() },
  // Posting runs in a transaction under the payment's advisory lock, and
  // books a checkout package's payment as deferred revenue. No package here.
  tuitionPackage: { findFirst: vi.fn(async () => null) },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { postPaymentToLedger, backfillLedger } = await import("../post-payment");

const PAID = {
  id: "pay-1",
  status: "paid",
  amount: "12000.00",
  currency: "INR",
  tutorId: "tutor-1",
  paidAt: new Date("2026-05-10T09:00:00Z"),
  createdAt: new Date("2026-05-10T08:00:00Z"),
  orderId: "order_abc",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.payment.findUnique.mockResolvedValue(PAID);
  db.ledgerEntry.count.mockResolvedValue(0);
  db.ledgerEntry.createMany.mockResolvedValue({ count: 3 });
  db.commissionRule.findMany.mockResolvedValue([]);
  db.tutorLocation.findFirst.mockResolvedValue(null);
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
});

describe("posting a gateway payment", () => {
  it("writes the ledger group, hand-checked", async () => {
    // 12,000.00 at the 20% default: commission 2,400.00, tutor share 9,600.00.
    const result = await postPaymentToLedger("pay-1");

    expect(result).toMatchObject({ posted: true, commission: "2400.00", tutorShare: "9600.00" });

    const rows = db.ledgerEntry.createMany.mock.calls[0]![0].data;
    const net = (account: string) =>
      rows
        .filter((row: { account: string }) => row.account === account)
        .reduce(
          (sum: number, row: { debit: string; credit: string }) =>
            sum + Number(row.debit) - Number(row.credit),
          0,
        );

    // Numbers are fine HERE: the test is checking what the Decimal code
    // produced, it is not doing the business arithmetic.
    expect(net("cash")).toBe(12000);
    expect(net("commission")).toBe(-2400);
    expect(net("tutor_payable")).toBe(-9600);
  });

  it("stores amounts as fixed-scale strings, never numbers", async () => {
    await postPaymentToLedger("pay-1");
    for (const row of db.ledgerEntry.createMany.mock.calls[0]![0].data) {
      expect(typeof row.debit).toBe("string");
      expect(row.debit).toMatch(/^\d+\.\d{2}$/);
    }
  });

  it("dates the entries when the money arrived, not when the sync ran", async () => {
    // A webhook replayed days later must not book the revenue into the wrong
    // month.
    await postPaymentToLedger("pay-1");
    for (const row of db.ledgerEntry.createMany.mock.calls[0]![0].data) {
      expect(row.entryDate).toEqual(PAID.paidAt);
    }
  });

  it("is idempotent — a replayed webhook does not post twice", async () => {
    // The decisive assertion. Posting twice would claim the money arrived
    // twice, and BOTH groups would balance, so no balance check would notice.
    db.ledgerEntry.count.mockResolvedValue(3);

    const result = await postPaymentToLedger("pay-1");

    expect(result).toMatchObject({ posted: false, reason: "already posted" });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a payment that is not paid", async () => {
    db.payment.findUnique.mockResolvedValue({ ...PAID, status: "pending" });
    const result = await postPaymentToLedger("pay-1");
    expect(result).toMatchObject({ posted: false });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("uses the tutor's city, so the rate matches what the payout will use", async () => {
    // The ledger credits tutor_payable here and the payout debits it later.
    // Resolving commission differently in the two places leaves a liability
    // that never nets to zero.
    db.tutorLocation.findFirst.mockResolvedValue({ citySlug: "gurgaon" });
    db.commissionRule.findMany.mockResolvedValue([
      {
        id: "city-rule",
        scope: "city",
        refId: "gurgaon",
        percentage: "10",
        flatFee: null,
        appliesTo: "tuition",
        priority: 10,
        effectiveFrom: new Date("2020-01-01T00:00:00Z"),
        effectiveTo: null,
        enabled: true,
      },
    ]);

    // 10% of 12,000.00 = 1,200.00.
    const result = await postPaymentToLedger("pay-1");
    expect(result).toMatchObject({ posted: true, commission: "1200.00", tutorShare: "10800.00" });
  });

  it("never throws, whatever the database does", async () => {
    // The caller is a webhook. Failing the payment flow because the
    // bookkeeping could not be written would turn an accounting problem into
    // a customer who believes their payment failed.
    db.payment.findUnique.mockRejectedValue(new Error("relation does not exist"));
    await expect(postPaymentToLedger("pay-1")).resolves.toMatchObject({ posted: false });
  });
});

describe("backfilling the payments taken before this existed", () => {
  it("posts each paid payment once and reports what it skipped", async () => {
    db.payment.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);
    db.payment.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "b" ? { ...PAID, id: "b", status: "pending" } : { ...PAID, id: where.id },
    );

    const result = await backfillLedger();

    expect(result.scanned).toBe(3);
    expect(result.posted).toBe(2);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.paymentId).toBe("b");
  });

  it("is safe to run twice", async () => {
    db.payment.findMany.mockResolvedValue([{ id: "a" }]);
    db.ledgerEntry.count.mockResolvedValue(3);

    const result = await backfillLedger();

    expect(result.posted).toBe(0);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});
