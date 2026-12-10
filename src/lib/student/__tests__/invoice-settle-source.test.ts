import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who paid an invoice, as the audit trail tells it, and which captures are kept
 * out of tutor payouts.
 *
 * `settleInvoicePayment` runs for card captures and for money staff marked paid
 * by hand (Pay now's self-heal, the void, `markPaidAction`, any sync). Only the
 * first is "paid online" by the family. The database is mocked: .env is live.
 */

const db = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    invoice: { findUnique: vi.fn(), updateMany: vi.fn() },
    auditLog: { findFirst: vi.fn(), create: vi.fn() },
    ledgerEntry: { createMany: vi.fn() },
  };
  return {
    tx,
    payment: { findUnique: vi.fn(), findMany: vi.fn() },
    invoice: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    auditLog: { findMany: vi.fn(), findFirst: vi.fn() },
    // No rules on this environment: the documented 20% global default prices the tax.
    commissionRule: { findMany: vi.fn(async () => []) },
    // The payment's own ledger group, which `taxOut` prices the tax like; a
    // settled refund's tax, which `payoutAmounts` reads.
    ledgerEntry: { findMany: vi.fn() },
    // Refunds that hold money against a payment (`payoutAmounts`).
    refund: { findMany: vi.fn() },
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
});
const h = vi.hoisted(() => ({ raiseNotification: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notify", () => ({ raiseNotification: h.raiseNotification, escalationRecipients: async () => ["staff_1"] }));
vi.mock("@/lib/student/payments", () => ({
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { countForPayout, payoutAmounts, settleInvoicePayment } = await import("../invoice-payment");

/** A Pay now order (it writes this note), captured by card. */
const PAID = {
  id: "pay_1",
  status: "paid",
  paidAt: new Date("2026-12-09T10:00:00Z"),
  payerUserId: "par_1",
  studentId: "stu_1",
  gatewayPaymentId: "pay_RZP1",
  paymentMethod: "upi",
  tutorId: "tut_1",
  createdAt: new Date("2026-12-09T09:50:00Z"),
  note: "Invoice IBG-0001 for Asha",
};

const money = (value: string) => new Prisma.Decimal(value);

/** An invoice row as the settle selects it. */
function invoice(over: { id?: string; number?: string; status?: string; paymentId?: string | null; tax?: string } = {}) {
  return {
    id: over.id ?? "inv_1",
    number: over.number ?? "IBG-0001",
    status: over.status ?? "issued",
    paymentId: over.paymentId === undefined ? "pay_1" : over.paymentId,
    amount: money("1000.00"),
    tax: money(over.tax ?? "0.00"),
    currency: "INR",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.payment.findUnique.mockResolvedValue(PAID);
  db.invoice.findFirst.mockResolvedValue(invoice());
  db.tx.invoice.updateMany.mockResolvedValue({ count: 1 });
  db.tx.auditLog.findFirst.mockResolvedValue(null);
  db.auditLog.findFirst.mockResolvedValue(null);
  db.invoice.findMany.mockResolvedValue([]);
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.refund.findMany.mockResolvedValue([]);
  h.raiseNotification.mockResolvedValue({ created: 1, duplicates: 0, error: null });
});

describe("settleInvoicePayment on a payment that never belonged to an invoice", () => {
  it("answers none from two reads: no transaction, no audit read", async () => {
    // Every checkout's webhook comes here: a plain order, no invoice, no note.
    db.payment.findUnique.mockResolvedValue({ ...PAID, note: null });
    db.invoice.findFirst.mockResolvedValue(null);

    expect(await settleInvoicePayment("order_checkout")).toBe("none");

    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.auditLog.findFirst).not.toHaveBeenCalled();
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
    expect(db.tx.auditLog.findFirst).not.toHaveBeenCalled();
  });

  it("answers already, with no transaction, for a payment whose invoice it has paid", async () => {
    // A package checkout's own invoice, a transfer used by Mark paid (offline),
    // or the webhook's retry after the first settle.
    db.invoice.findFirst.mockResolvedValue(invoice({ status: "paid" }));

    expect(await settleInvoicePayment("order_1")).toBe("already");

    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.auditLog.findFirst).not.toHaveBeenCalled();
  });
});

describe("settleInvoicePayment with more than one invoice pointing at the payment", () => {
  // Whatever order Postgres hands them back in: paid, then issued, then draft, then void.
  it.each([
    { found: ["void", "issued"], chosen: "issued" },
    { found: ["draft", "issued"], chosen: "issued" },
    { found: ["issued", "void", "draft"], chosen: "issued" },
    { found: ["void", "draft"], chosen: "draft" },
    { found: ["draft", "void"], chosen: "draft" },
  ])("matches the $chosen one of $found", async ({ found, chosen }) => {
    const rows = found.map((status) => invoice({ id: `inv_${status}`, status }));
    db.invoice.findFirst.mockResolvedValue(rows[0]);
    db.invoice.findMany.mockResolvedValue(rows);

    await settleInvoicePayment("order_1");

    expect(db.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { paymentId: "pay_1" } }));
    expect(db.tx.invoice.updateMany).toHaveBeenCalledTimes(1);
    expect(db.tx.invoice.updateMany.mock.calls[0]![0].where).toEqual({
      id: `inv_${chosen}`,
      paymentId: "pay_1",
      status: "issued",
    });
  });

  it("reads them all only when the first found is not already paid by it", async () => {
    db.invoice.findFirst.mockResolvedValue(invoice({ status: "paid" }));
    await settleInvoicePayment("order_1");
    expect(db.invoice.findMany).not.toHaveBeenCalled();
  });

  it("answers already, and writes nothing, when an issued invoice and the paid one both point at it", async () => {
    // Postgres hands back the issued one first; this payment already paid the other.
    const pointing = [
      invoice({ id: "inv_issued", status: "issued", tax: "180.00" }),
      invoice({ id: "inv_paid", number: "IBG-0002", status: "paid" }),
    ];
    db.invoice.findFirst.mockResolvedValue(pointing[0]);
    db.invoice.findMany.mockResolvedValue(pointing);

    expect(await settleInvoicePayment("order_1")).toBe("already");

    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.tx.invoice.updateMany).not.toHaveBeenCalled();
    expect(db.tx.auditLog.create).not.toHaveBeenCalled();
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
    // Nor is the issued one's tax priced.
    expect(db.commissionRule.findMany).not.toHaveBeenCalled();
    expect(h.raiseNotification).not.toHaveBeenCalled();
  });
});

describe("settleInvoicePayment names where the money came from", () => {
  it("records money staff marked paid by hand as paid offline, in the staff member's name", async () => {
    db.payment.findUnique.mockResolvedValue({ ...PAID, gatewayPaymentId: null, paymentMethod: null });

    expect(await settleInvoicePayment("order_1", { actorId: "staff_user" })).toBe("settled");

    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "invoice.paid_offline",
        actorId: "staff_user",
        entityId: "inv_1",
        metadata: { source: "staff-recorded", method: null },
      }),
    });
  });

  it("never names the family for it, even when the system settles it (Pay now, a void, a sync)", async () => {
    db.payment.findUnique.mockResolvedValue({ ...PAID, gatewayPaymentId: null, paymentMethod: null });

    await settleInvoicePayment("order_1");

    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.paid_offline", actorId: null }),
    });
  });

  it("keeps a card capture as paid online, with the family as actor", async () => {
    // Staff calling it does not turn a card payment into an offline one.
    await settleInvoicePayment("order_1", { actorId: "staff_user" });

    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "invoice.paid_online",
        actorId: "par_1",
        metadata: { source: "online capture", method: "upi" },
      }),
    });
  });
});

describe("settleInvoicePayment and an invoice that moved on", () => {
  it("finds the invoice from the order's notes once it points at another payment, and flags the capture", async () => {
    // Marked paid offline with a bank transfer while this card checkout was
    // still open; the card payment lands afterwards.
    db.invoice.findFirst.mockResolvedValue(null);
    db.invoice.findUnique.mockResolvedValue(invoice({ status: "paid", paymentId: "pay_manual" }));
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "paid", paymentId: "pay_manual" });

    expect(await settleInvoicePayment("order_1", { invoiceId: "inv_1" })).toBe("orphaned");

    expect(db.invoice.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "inv_1" } }));
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "invoice.payment_orphaned",
        entityId: "inv_1",
        metadata: expect.objectContaining({ paymentId: "pay_1", invoicePaymentId: "pay_manual", invoiceStatus: "paid" }),
      }),
    });
    expect(h.raiseNotification).toHaveBeenCalledTimes(1);
  });

  it("finds the invoice Mark paid (offline) took the order off, on any path, and flags the capture", async () => {
    // No invoice points at the order any more, and no notes are read: a hand
    // mark on the payments desk, or a sync that took the early return.
    db.payment.findUnique.mockResolvedValue({ ...PAID, gatewayPaymentId: null, paymentMethod: null });
    db.invoice.findFirst.mockResolvedValue(null);
    db.auditLog.findFirst.mockImplementation(async ({ where }: { where: { action: string } }) =>
      where.action === "invoice.paid_offline" ? { entityId: "inv_1" } : null,
    );
    db.invoice.findUnique.mockResolvedValue(invoice({ status: "paid", paymentId: "pay_manual" }));
    db.tx.invoice.findUnique.mockResolvedValue({ status: "paid", paymentId: "pay_manual" });
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });

    expect(await settleInvoicePayment("order_1", { actorId: "staff_user" })).toBe("orphaned");

    // Before the transaction, on the indexed `createdAt`: Mark paid (offline)
    // came after the order was opened.
    expect(db.auditLog.findFirst).toHaveBeenCalledWith({
      where: {
        action: "invoice.paid_offline",
        entityType: "Invoice",
        createdAt: { gte: PAID.createdAt },
        metadata: { path: ["replacedOrderId"], equals: "order_1" },
      },
      select: { entityId: true },
    });
    expect(db.auditLog.findFirst.mock.invocationCallOrder[0]).toBeLessThan(db.$transaction.mock.invocationCallOrder[0]!);
    expect(db.invoice.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "inv_1" } }));
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "invoice.payment_orphaned",
        entityId: "inv_1",
        metadata: expect.objectContaining({ paymentId: "pay_1", invoicePaymentId: "pay_manual", source: "staff-recorded" }),
      }),
    });
    expect(h.raiseNotification).toHaveBeenCalledTimes(1);
  });

  it("applies a payment to the invoice it paid, not the void one it was captured on", async () => {
    // Captured on inv_a after it was voided, then used to mark inv_b paid:
    // both point at it, and Postgres hands back the void one first.
    const pointing = [
      invoice({ id: "inv_a", number: "IBG-0001", status: "void" }),
      invoice({ id: "inv_b", number: "IBG-0002", status: "paid" }),
    ];
    db.invoice.findFirst.mockResolvedValue(pointing[0]);
    db.invoice.findMany.mockResolvedValue(pointing);
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "void", paymentId: "pay_1" });

    expect(await settleInvoicePayment("order_1")).toBe("already");

    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.raiseNotification).not.toHaveBeenCalled();
  });

  it("flags each orphaned payment once, not only the first on an invoice", async () => {
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "void", paymentId: "pay_1" });

    await settleInvoicePayment("order_1");

    expect(db.tx.auditLog.findFirst).toHaveBeenCalledWith({
      where: {
        action: "invoice.payment_orphaned",
        entityType: "Invoice",
        entityId: "inv_1",
        metadata: { path: ["paymentId"], equals: "pay_1" },
      },
      select: { id: true },
    });
  });
});

describe("settleInvoicePayment and a taxed invoice", () => {
  type Row = { account: string; debit: string; credit: string; refType: string; refId: string; txnId: string };
  const posted = () => db.tx.ledgerEntry.createMany.mock.calls.flatMap((call) => call[0].data as Row[]);

  // 1,180.00 paid an invoice of 1,000.00 + 180.00 tax. Booked at the 20%
  // default on the whole 1,180.00: 236.00 commission, 944.00 the tutor's. On
  // 1,000.00 the commission is 200.00, so 36.00 of the tax comes out of
  // commission and the other 144.00 out of the tutor's share.
  it.each([
    { path: "a card capture", payment: PAID },
    { path: "money staff marked paid by hand", payment: { ...PAID, gatewayPaymentId: null, paymentMethod: null } },
  ])("moves the tax into tax when $path turns it paid, once", async ({ payment }) => {
    db.payment.findUnique.mockResolvedValue(payment);
    db.invoice.findFirst.mockResolvedValue(invoice({ tax: "180.00" }));

    expect(await settleInvoicePayment("order_1", { actorId: "staff_user" })).toBe("settled");

    const rows = posted();
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.txnId === "invoice-tax:inv_1" && row.refType === "Invoice" && row.refId === "inv_1")).toBe(
      true,
    );
    expect(rows.find((row) => row.account === "commission")).toMatchObject({ debit: "36.00", credit: "0.00" });
    expect(rows.find((row) => row.account === "tutor_payable")).toMatchObject({ debit: "144.00", credit: "0.00" });
    expect(rows.find((row) => row.account === "tax")).toMatchObject({ debit: "0.00", credit: "180.00" });
    // In the transaction, after the write that turned the invoice paid.
    expect(db.tx.ledgerEntry.createMany.mock.invocationCallOrder[0]).toBeGreaterThan(
      db.tx.invoice.updateMany.mock.invocationCallOrder[0]!,
    );

    // The retry: under the lock it is paid by this payment already.
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "paid", paymentId: "pay_1" });
    expect(await settleInvoicePayment("order_1", { actorId: "staff_user" })).toBe("already");
    // And once the invoice reads paid, the settle stops before the transaction.
    db.invoice.findFirst.mockResolvedValue(invoice({ status: "paid", tax: "180.00" }));
    expect(await settleInvoicePayment("order_1", { actorId: "staff_user" })).toBe("already");

    expect(db.tx.ledgerEntry.createMany).toHaveBeenCalledTimes(1);
  });

  it("posts nothing for a capture the invoice no longer takes", async () => {
    db.invoice.findFirst.mockResolvedValue(invoice({ status: "void", tax: "180.00" }));
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "void", paymentId: "pay_1" });

    expect(await settleInvoicePayment("order_1")).toBe("orphaned");

    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("posts nothing for an invoice without tax", async () => {
    expect(await settleInvoicePayment("order_1")).toBe("settled");
    expect(db.tx.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.commissionRule.findMany).not.toHaveBeenCalled();
  });
});

describe("payoutAmounts", () => {
  const flag = (paymentId: string) => ({ metadata: { paymentId, orderId: `order_${paymentId}` } });
  /** Payments as the run and the earnings read pass them, created and paid on 1 October. */
  const asked = (...rows: (string | [string, string])[]) =>
    rows.map((row) => {
      const [id, amount] = typeof row === "string" ? [row, "2000.00"] : row;
      return { id, amount: money(amount), createdAt: new Date("2026-10-01T09:00:00Z"), paidAt: new Date("2026-10-01T09:00:00Z") };
    });
  type Refund = { id: string; paymentId: string; amount: Prisma.Decimal; status: string };
  /** Refunds on file, answered as Postgres would: only the payments and statuses asked about. */
  const refunds = (...rows: [string, string, string][]) => {
    const all: Refund[] = rows.map(([paymentId, amount, status], index) => ({
      id: `ref_${index + 1}`,
      paymentId,
      amount: money(amount),
      status,
    }));
    db.refund.findMany.mockImplementation(
      async ({ where }: { where: { paymentId: { in: string[] }; status: { in: string[] } } }) =>
        all.filter((row) => where.paymentId.in.includes(row.paymentId) && where.status.in.includes(row.status)),
    );
  };
  /** What each settled refund's ledger group booked back to tax, as `refundSources` writes it. */
  const taxBack = (...rows: [string, string][]) =>
    db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: { refId: { in: string[] } } }) =>
      rows.filter(([refId]) => where.refId.in.includes(refId)).map(([refId, debit]) => ({ refId, debit: money(debit) })),
    );

  beforeEach(() => {
    db.auditLog.findMany.mockResolvedValue([]);
    db.refund.findMany.mockResolvedValue([]);
    db.ledgerEntry.findMany.mockResolvedValue([]);
  });

  it("holds an orphaned payment back until it is refunded or counted towards another invoice", async () => {
    db.auditLog.findMany.mockResolvedValue([
      flag("held"),
      flag("counted"),
      flag("refunded"),
      flag("part"),
      flag("someone_else"),
      { metadata: null },
    ]);
    // `counted` paid another of the family's invoices, an untaxed one.
    db.invoice.findMany.mockResolvedValue([{ paymentId: "counted", tax: money("0.00") }]);
    // 2,000.00 taken on `part`, 1,500.00 sent back: 500.00 is the family's money we keep.
    refunds(["refunded", "2000.00", "settled"], ["part", "1000.00", "settled"], ["part", "500.00", "settled"]);

    const amounts = await payoutAmounts(asked("plain", "held", "counted", "refunded", "part"));

    expect([...amounts.keys()].sort()).toEqual(["held", "part", "refunded"]);
    expect(amounts.get("held")!.isZero()).toBe(true);
    expect(amounts.get("refunded")!.isZero()).toBe(true);
    expect(amounts.get("part")!.toFixed(2)).toBe("500.00");
  });

  it("keeps it all held while a refund on it is still on its way, settled ones or not", async () => {
    db.auditLog.findMany.mockResolvedValue([flag("asked"), flag("mixed")]);
    // Requested, approved or processing: none of it has gone back yet.
    refunds(["asked", "500.00", "requested"], ["mixed", "500.00", "settled"], ["mixed", "500.00", "processing"]);

    const amounts = await payoutAmounts(asked("asked", "mixed"));

    expect(amounts.get("asked")!.isZero()).toBe(true);
    expect(amounts.get("mixed")!.isZero()).toBe(true);
  });

  it("counts a payment that paid a taxed invoice without its tax", async () => {
    db.invoice.findMany.mockResolvedValue([
      { paymentId: "taxed", tax: money("180.00") },
      { paymentId: "untaxed", tax: money("0.00") },
    ]);

    const amounts = await payoutAmounts(asked("plain", ["taxed", "1180.00"], "untaxed"));

    expect(db.invoice.findMany.mock.calls[0]![0].where).toEqual({
      paymentId: { in: ["plain", "taxed", "untaxed"] },
      status: "paid",
    });
    expect([...amounts.keys()]).toEqual(["taxed"]);
    expect(amounts.get("taxed")!.toFixed(2)).toBe("1000.00");
  });

  it("takes refunded money off: in full, in part, and while it is on its way back", async () => {
    refunds(
      ["full", "1000.00", "settled"],
      ["part", "500.00", "settled"],
      // Each of these still holds money that is going back.
      ["asked", "100.00", "requested"],
      ["approved", "200.00", "approved"],
      ["sending", "300.00", "processing"],
    );

    const amounts = await payoutAmounts(
      asked(["full", "1000.00"], ["part", "2000.00"], ["asked", "1000.00"], ["approved", "1000.00"], ["sending", "1000.00"]),
    );

    expect(Object.fromEntries([...amounts].map(([id, amount]) => [id, amount.toFixed(2)]))).toEqual({
      full: "0.00",
      part: "1500.00",
      asked: "900.00",
      approved: "800.00",
      sending: "700.00",
    });
    // One read for every payment's refunds, and only those that hold money.
    expect(db.refund.findMany).toHaveBeenCalledTimes(1);
    expect(db.refund.findMany.mock.calls[0]![0].where).toEqual({
      paymentId: { in: ["full", "part", "asked", "approved", "sending"] },
      status: { in: ["requested", "approved", "processing", "settled"] },
    });
  });

  it("counts a payment in full again once its refund is declined, or failed and left", async () => {
    refunds(["declined", "1000.00", "declined"], ["failed", "400.00", "failed"]);

    const amounts = await payoutAmounts(asked(["declined", "1000.00"], ["failed", "1000.00"]));

    expect(amounts.size).toBe(0);
    // Nothing settled: no refund's ledger group is read.
    expect(db.ledgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("takes only the part of a refund that was not tax off a payment that paid a taxed invoice", async () => {
    // Each paid an invoice of 1,000.00 + 180.00 tax, and 590.00 of it went back.
    db.invoice.findMany.mockResolvedValue(
      ["booked", "legacy", "on-its-way"].map((paymentId) => ({ paymentId, tax: money("180.00") })),
    );
    refunds(["booked", "590.00", "settled"], ["legacy", "590.00", "settled"], ["on-its-way", "590.00", "approved"]);
    // `booked`'s refund took 90.00 back out of tax; `legacy` settled before refunds booked tax.
    taxBack(["ref_1", "90.00"]);

    const amounts = await payoutAmounts(asked(["booked", "1180.00"], ["legacy", "1180.00"], ["on-its-way", "1180.00"]));

    // 1,180.00 - 180.00 tax - (590.00 - 90.00): the tutor's side of the 500.00 left.
    expect(Object.fromEntries([...amounts].map(([id, amount]) => [id, amount.toFixed(2)]))).toEqual({
      booked: "500.00",
      legacy: "500.00",
      "on-its-way": "500.00",
    });
    expect(db.ledgerEntry.findMany).toHaveBeenCalledTimes(1);
    expect(db.ledgerEntry.findMany.mock.calls[0]![0].where).toEqual({
      refType: "Refund",
      refId: { in: ["ref_1", "ref_2"] },
      account: "tax",
      debit: { gt: 0 },
    });
  });

  it("goes by what a refund's group booked back to tax, not by a share of it", async () => {
    db.invoice.findMany.mockResolvedValue([{ paymentId: "taxed", tax: money("180.00") }]);
    refunds(["taxed", "590.00", "settled"]);
    // Its group took 100.00 back out of tax, where a share would say 90.00.
    taxBack(["ref_1", "100.00"]);

    const amounts = await payoutAmounts(asked(["taxed", "1180.00"]));

    // 1,180.00 - 180.00 - (590.00 - 100.00).
    expect(amounts.get("taxed")!.toFixed(2)).toBe("510.00");
  });

  it("never counts below zero", async () => {
    refunds(["over", "1500.00", "settled"]);
    const amounts = await payoutAmounts(asked(["over", "1000.00"]));
    expect(amounts.get("over")!.toFixed(2)).toBe("0.00");
  });

  it("reads nothing for no payments, and no refund ledger when nothing has settled", async () => {
    expect((await payoutAmounts([])).size).toBe(0);
    expect(db.invoice.findMany).not.toHaveBeenCalled();
    expect(db.refund.findMany).not.toHaveBeenCalled();

    db.auditLog.findMany.mockResolvedValue([flag("someone_else")]);
    expect((await payoutAmounts(asked("plain"))).size).toBe(0);
    expect(db.ledgerEntry.findMany).not.toHaveBeenCalled();
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("reads flags only from the earliest payment asked about, and finds one written after it", async () => {
    // `early` was paid (3 Oct) before its row's createdAt (5 Oct), so the bound
    // is 3 Oct. Its flag was written on 10 Oct, before `late` existed at all.
    const payments = [
      { id: "late", amount: money("2000.00"), createdAt: new Date("2026-10-20T09:00:00Z"), paidAt: new Date("2026-10-20T09:00:00Z") },
      { id: "early", amount: money("2000.00"), createdAt: new Date("2026-10-05T09:00:00Z"), paidAt: new Date("2026-10-03T09:00:00Z") },
    ];
    const flags = [{ ...flag("early"), createdAt: new Date("2026-10-10T09:00:00Z") }];
    // As Postgres answers it: only rows at or after the bound.
    db.auditLog.findMany.mockImplementation(async ({ where }: { where: { createdAt?: { gte: Date } } }) =>
      flags.filter((row) => !where.createdAt || row.createdAt >= where.createdAt.gte),
    );

    const amounts = await payoutAmounts(payments);

    expect(db.auditLog.findMany).toHaveBeenCalledTimes(1);
    expect(db.auditLog.findMany).toHaveBeenCalledWith({
      where: {
        action: "invoice.payment_orphaned",
        entityType: "Invoice",
        createdAt: { gte: new Date("2026-10-03T09:00:00Z") },
      },
      select: { metadata: true },
    });
    expect(amounts.get("early")!.isZero()).toBe(true);
    // One invoice read for every payment asked about, not one each.
    expect(db.invoice.findMany).toHaveBeenCalledTimes(1);
    expect(db.invoice.findMany.mock.calls[0]![0].where.paymentId).toEqual({ in: ["late", "early"] });
  });
});

describe("countForPayout", () => {
  it("leaves out a payment refunded in full and counts one refunded in part at what is left", async () => {
    db.auditLog.findMany.mockResolvedValue([]);
    db.ledgerEntry.findMany.mockResolvedValue([]);
    db.refund.findMany.mockResolvedValue([
      { id: "ref_1", paymentId: "full", amount: money("1000.00"), status: "settled" },
      { id: "ref_2", paymentId: "part", amount: money("250.00"), status: "settled" },
    ]);
    const at = new Date("2026-10-01T09:00:00Z");
    const row = (id: string, amount: string) => ({ id, amount: money(amount), createdAt: at, paidAt: at, note: id });

    const counted = await countForPayout([row("full", "1000.00"), row("part", "1000.00"), row("plain", "1000.00")]);

    expect(counted.map((payment) => [payment.id, payment.amount.toFixed(2), payment.note])).toEqual([
      ["part", "750.00", "part"],
      ["plain", "1000.00", "plain"],
    ]);
  });
});
