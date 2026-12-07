import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A payment that bought a package is not earned on the day it lands: its
 * lessons credit the tutor one at a time as they are taught. Posted as an
 * ordinary payment (commission + tutor_payable) it paid the tutor twice.
 * Checked under the same per-payment lock `createPackage` takes.
 */

const tx = vi.hoisted(() => ({
  $executeRaw: vi.fn(async () => 1),
  ledgerEntry: { count: vi.fn(), createMany: vi.fn() },
  tuitionPackage: { findFirst: vi.fn() },
}));

const db = vi.hoisted(() => ({
  payment: { findUnique: vi.fn() },
  commissionRule: { findMany: vi.fn(async () => []) },
  tutorLocation: { findFirst: vi.fn(async () => null) },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { postPaymentToLedger } = await import("../post-payment");

type Row = { account: string; debit: string; credit: string; refType: string };
const rows = (): Row[] => tx.ledgerEntry.createMany.mock.calls[0]![0].data;
const net = (account: string) =>
  rows()
    .filter((row) => row.account === account)
    .reduce((sum, row) => sum + Number(row.debit) - Number(row.credit), 0);

beforeEach(() => {
  vi.clearAllMocks();
  db.payment.findUnique.mockResolvedValue({
    id: "pay-1",
    status: "paid",
    amount: "10000.00",
    currency: "INR",
    tutorId: "tutor-1",
    paidAt: new Date("2026-05-10T09:00:00Z"),
    createdAt: new Date("2026-05-10T08:00:00Z"),
    orderId: "order_abc",
  });
  db.$transaction.mockImplementation(async (run: (client: typeof tx) => unknown) => run(tx));
  tx.ledgerEntry.count.mockResolvedValue(0);
  tx.ledgerEntry.createMany.mockResolvedValue({ count: 2 });
});

describe("postPaymentToLedger and a package", () => {
  it("books a payment that bought a package as deferred revenue, crediting nobody yet", async () => {
    tx.tuitionPackage.findFirst.mockResolvedValue({ id: "pkg-1" });

    const result = await postPaymentToLedger("pay-1");

    expect(result).toMatchObject({ posted: true, txnId: "pay_pay-1" });
    expect(net("cash")).toBe(10000);
    expect(net("deferred_revenue")).toBe(-10000);
    expect(rows().some((row) => row.account === "tutor_payable" || row.account === "commission")).toBe(false);
    // Keyed as a Payment group, so the idempotence guard still finds it.
    expect(rows().every((row) => row.refType === "Payment")).toBe(true);
    // The lock comes before the guard is read.
    expect(String((tx.$executeRaw.mock.calls[0] as unknown[])[0])).toContain("pg_advisory_xact_lock");
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.ledgerEntry.count.mock.invocationCallOrder[0]!);
  });

  it("still splits a payment with no package between commission and the tutor", async () => {
    tx.tuitionPackage.findFirst.mockResolvedValue(null);

    await postPaymentToLedger("pay-1");

    expect(net("cash")).toBe(10000);
    expect(net("tutor_payable")).toBe(-8000);
    expect(net("commission")).toBe(-2000);
  });
});
