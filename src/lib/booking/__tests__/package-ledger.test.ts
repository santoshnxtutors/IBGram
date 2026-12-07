import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A package written from a captured payment moves the payment's split into
 * deferred revenue, in the same transaction as the package.
 *
 * `syncPayment` posts `pay_<id>` (commission + tutor_payable for the whole
 * plan) before the package exists, and every lesson then credits the tutor
 * again as it is taught. Without the reversal, a checkout plan paid the tutor
 * twice and `deferred_revenue` went negative by the plan price.
 *
 * Driven through a renewal, the simplest path to `createPackage` (mocks as in
 * fulfil-renewal.test.ts).
 */

const NOW = new Date("2026-03-15T09:30:00Z");

const tx = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  tuitionPackage: { findFirst: vi.fn(), create: vi.fn() },
  ledgerEntry: { findMany: vi.fn(), createMany: vi.fn() },
  invoice: { create: vi.fn() },
  teachingSession: { createMany: vi.fn() },
}));

const db = vi.hoisted(() => ({
  payment: { findUnique: vi.fn() },
  tuitionPackage: { findFirst: vi.fn() },
  invoice: { count: vi.fn() },
  user: { findMany: vi.fn() },
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  tutorAvailability: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));

const gateway = vi.hoisted(() => ({ razorpay: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/razorpay", () => ({ razorpay: gateway.razorpay }));

const { fulfilPackage } = await import("../checkout-loader");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });

  db.payment.findUnique.mockResolvedValue({
    id: "pay_1",
    status: "paid",
    studentId: "stu_1",
    payerUserId: null,
    tutorId: "tut_1",
    amount: new Prisma.Decimal("8000.00"),
    currency: "INR",
    paidAt: NOW,
    note: null,
  });
  db.tuitionPackage.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.id === "pkg_old"
      ? { id: "pkg_old", subject: "Physics", curriculum: "IB", sessionsTotal: 4, startsAt: NOW, expiresAt: null }
      : null,
  );
  gateway.razorpay.mockResolvedValue({ notes: { renews: "pkg_old", per_session: "2000.00" } });
  db.studentProfile.findUnique.mockResolvedValue({ dateOfBirth: new Date(Date.UTC(1990, 0, 1)) });
  db.consentRecord.findMany.mockResolvedValue([]);
  db.invoice.count.mockResolvedValue(0);
  db.teachingSession.findMany.mockResolvedValue([]);
  db.tutorAvailability.findMany.mockResolvedValue([]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([]);

  db.$transaction.mockImplementation(async (run: (client: typeof tx) => unknown) => run(tx));
  tx.tuitionPackage.findFirst.mockResolvedValue(null);
  tx.tuitionPackage.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "pkg_new",
    sessionsTotal: data.sessionsTotal,
    subject: data.subject,
    expiresAt: data.expiresAt,
  }));
  tx.ledgerEntry.createMany.mockResolvedValue({ count: 3 });
  tx.invoice.create.mockResolvedValue({ number: "INV-2026-000001" });
});

afterEach(() => {
  vi.useRealTimers();
});

type Row = { account: string; debit: string; credit: string; refType: string; refId: string; txnId: string };

describe("createPackage and the payment's ledger group", () => {
  it("moves the payment's commission and tutor share into deferred revenue", async () => {
    tx.ledgerEntry.findMany.mockResolvedValue([
      { account: "commission", credit: new Prisma.Decimal("1600.00") },
      { account: "tutor_payable", credit: new Prisma.Decimal("6400.00") },
    ]);

    expect(await fulfilPackage("order_1")).toMatchObject({ state: "package", created: true });

    const rows: Row[] = tx.ledgerEntry.createMany.mock.calls[0]![0].data;
    const net = (account: string) =>
      rows.filter((row) => row.account === account).reduce((sum, row) => sum + Number(row.debit) - Number(row.credit), 0);
    expect(net("tutor_payable")).toBe(6400);
    expect(net("commission")).toBe(1600);
    expect(net("deferred_revenue")).toBe(-8000);
    expect(rows.every((row) => row.refType === "TuitionPackage" && row.refId === "pkg_new")).toBe(true);
    expect(rows[0]!.txnId).toBe("pkgsale_pay_1");
    // Read under the payment lock, after the package row.
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.ledgerEntry.findMany.mock.invocationCallOrder[0]!);
  });

  it("writes nothing extra when the payment is not posted yet (postPaymentToLedger books it as deferred)", async () => {
    tx.ledgerEntry.findMany.mockResolvedValue([]);

    expect(await fulfilPackage("order_1")).toMatchObject({ state: "package", created: true });
    expect(tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});
