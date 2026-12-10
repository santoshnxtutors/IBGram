import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Marking an issued invoice paid with money that came in outside the website.
 *
 * Before this a bank transfer could be recorded but never tied to its invoice:
 * the invoice stayed issued, Pay now stayed live, and a card payment booked the
 * cash and the tutor's share a second time. The action links the invoice to a
 * payment already recorded (which booked the money once) and posts nothing but
 * the invoice's tax, moved out of the commission and the tutor's share. A
 * package invoice is settled by its package sale instead, which booked it.
 */

const db = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  invoice: { findUnique: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  payment: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  familyMember: { findMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn(), findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  tuitionPackage: { findUnique: vi.fn() },
}));
const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  requireCapability: vi.fn(),
  syncPayment: vi.fn(),
  settleInvoicePayment: vi.fn(),
}));

class FakeAccessDenied extends Error {
  constructor(
    readonly capability: string,
    readonly reason: string,
  ) {
    super(`denied ${capability}`);
  }
}

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/razorpay", () => ({ syncPayment: h.syncPayment }));
vi.mock("@/lib/student/invoice-payment", async (importOriginal) => ({
  // The real tax split (`taxOut`): the settle shares it.
  ...(await importOriginal<typeof import("@/lib/student/invoice-payment")>()),
  settleInvoicePayment: h.settleInvoicePayment,
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("@/lib/notifications/templates", () => ({ renderTemplate: vi.fn() }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireConfirmed: h.requireConfirmed,
  requireCapability: h.requireCapability,
  AccessDeniedError: FakeAccessDenied,
  isMissingTableError: () => false,
}));

const { markInvoicePaidOfflineAction, offlinePaymentChoices } = await import("../invoice-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const REASON = "NEFT N221104471 landed on 9 Dec, ticket 412";
const MARK = form({ id: "inv_1", paymentId: "pay_manual", reason: REASON });

/** Issued, 1,000.00 + 180.00 tax = 1,180.00 owed, nothing open at the gateway. */
const INVOICE = {
  number: "INV-2026-000123",
  kind: "tuition",
  packageId: null,
  status: "issued",
  amount: new Prisma.Decimal("1000.00"),
  tax: new Prisma.Decimal("180.00"),
  currency: "INR",
  studentId: "stu_1",
  payerUserId: null,
  tutorId: "tut_1",
  paymentId: null,
  payment: null,
};

/** The same invoice with no tax. */
const UNTAXED = { ...INVOICE, tax: new Prisma.Decimal("0.00") };

const TRANSFER = {
  id: "pay_manual",
  orderId: "manual-neft-n221104471",
  tutorId: "tut_1",
  paidAt: new Date("2026-12-09T05:00:00Z"),
  createdAt: new Date("2026-12-09T05:00:00Z"),
  paymentMethod: "bank_transfer",
  bankReference: "NEFT N221104471",
};

/** A package invoice for 10 sessions of IB Physics HL at 1,000.00, no tax. */
const PACKAGE_INVOICE = { ...UNTAXED, kind: "package", packageId: "pkg_1" };
const PACKAGE = { id: "pkg_1", subject: "IB Physics HL", sessionsTotal: 10, paymentId: null };
const SETTLE_BY_SALE = form({ id: "inv_1", reason: REASON });

type MutateInput = { action: string; metadata: Record<string, unknown>; run: (tx: unknown) => Promise<unknown> };
type EntryRow = { account: string; debit: string; credit: string; refType: string; refId: string; txnId: string; entryDate: Date };

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockImplementation(async (capability: string, reason: string) => {
    if ((reason ?? "").trim().length < 8) throw new FakeAccessDenied(capability, "no-reason");
    return { staffId: "staff_1", userId: "user_staff" };
  });
  h.requireCapability.mockResolvedValue({ staffId: "staff_1", userId: "user_staff" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: MutateInput) => input.run(db));
  h.settleInvoicePayment.mockResolvedValue("settled");
  db.invoice.findUnique.mockResolvedValue(INVOICE);
  db.invoice.updateMany.mockResolvedValue({ count: 1 });
  db.payment.findFirst.mockResolvedValue(TRANSFER);
  // The parent who sent the transfer is in the student's family.
  db.familyMember.findMany.mockResolvedValue([{ userId: "stu_1" }, { userId: "par_1" }]);
  // No commission rules: the documented 20% default applies.
  db.commissionRule.findMany.mockResolvedValue([]);
  db.tuitionPackage.findUnique.mockResolvedValue(PACKAGE);
  // The package was sold for 10,000.00 and nothing has been paid against it.
  // The transfer's own group, which `taxOut` reads, was booked by the payments desk.
  db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: { refType?: string } }) =>
    where.refType === "Payment"
      ? [{ txnId: "payment:pay_manual", entryDate: TRANSFER.paidAt }]
      : [{ credit: new Prisma.Decimal("10000.00") }],
  );
  db.invoice.findMany.mockResolvedValue([]);
});

describe("markInvoicePaidOfflineAction", () => {
  it("marks the invoice paid with the family's recorded transfer, and posts nothing", async () => {
    db.invoice.findUnique.mockResolvedValue(UNTAXED);
    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result).toMatchObject({ ok: true });
    expect(h.syncPayment).not.toHaveBeenCalled();
    expect(db.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", status: "issued", paymentId: null },
      data: { status: "paid", paidAt: TRANSFER.paidAt, paymentId: "pay_manual" },
    });
    // The transfer booked the cash and the tutor's share when it was recorded.
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.payment.create).not.toHaveBeenCalled();

    const audit = h.mutateAs.mock.calls[0]![1] as MutateInput;
    expect(audit.action).toBe("invoice.paid_offline");
    expect(audit.metadata).toMatchObject({ method: "bank_transfer", reference: "NEFT N221104471", source: "staff-recorded" });
  });

  it("moves a taxed invoice's tax out of the commission and the tutor's share into tax, once", async () => {
    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result).toMatchObject({ ok: true });
    expect(!result.ok || result.message).toContain("₹180.00 tax moved out of the commission and the tutor's share");
    // The 1,180.00 was booked at the 20% default: 236.00 commission, 944.00
    // tutor. On the 1,000.00 net it is 200.00 and 800.00, so 36.00 and 144.00
    // of the tax come back out of them.
    expect(db.ledgerEntry.createMany).toHaveBeenCalledTimes(1);
    const rows = db.ledgerEntry.createMany.mock.calls[0]![0].data as EntryRow[];
    expect(rows.map(({ account, debit, credit }) => ({ account, debit, credit }))).toEqual([
      { account: "commission", debit: "36.00", credit: "0.00" },
      { account: "tutor_payable", debit: "144.00", credit: "0.00" },
      { account: "tax", debit: "0.00", credit: "180.00" },
    ]);
    expect(rows.every((row) => row.txnId === "invoice-tax:inv_1" && row.refType === "Invoice" && row.refId === "inv_1")).toBe(true);
    // Dated with the payment, so it lands in the period the payment did.
    expect(rows[0]!.entryDate).toEqual(TRANSFER.paidAt);
    // Written after the invoice turned paid, in the same transaction.
    expect(db.invoice.updateMany.mock.invocationCallOrder[0]!).toBeLessThan(
      db.ledgerEntry.createMany.mock.invocationCallOrder[0]!,
    );
    expect((h.mutateAs.mock.calls[0]![1] as MutateInput).metadata).toMatchObject({ taxHeld: "180.00" });
  });

  it("posts no tax when the invoice changed under it and nothing turned paid", async () => {
    db.invoice.updateMany.mockResolvedValue({ count: 0 });

    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result.ok).toBe(false);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("only takes a recorded payment for exactly the total, from this family, not already used", async () => {
    await markInvoicePaidOfflineAction(MARK);

    const where = db.payment.findFirst.mock.calls[0]![0].where;
    expect(where).toMatchObject({
      id: "pay_manual",
      status: "paid",
      currency: "INR",
      // 1,000.00 + 180.00, by hand.
      amount: "1180.00",
      invoices: { none: { status: { not: "void" } } },
      packages: { none: {} },
      refunds: { none: { status: { in: ["requested", "approved", "processing", "settled"] } } },
    });
    expect(where.OR).toContainEqual({ studentId: { in: ["stu_1", "par_1"] } });
    expect(where.OR).toContainEqual({ payerUserId: { in: ["stu_1", "par_1"] } });
    // Booked to another tutor it pays them, and booked to nobody it pays no
    // tutor: only this tutor's money closes this tutor's invoice.
    expect(where.tutorId).toBe("tut_1");
    expect(where.AND).toBeUndefined();
  });

  it("takes only money booked to no tutor for an invoice that names none, and says so", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, tutorId: null });
    db.payment.findFirst.mockResolvedValue(null);

    const result = await markInvoicePaidOfflineAction(MARK);

    expect(db.payment.findFirst.mock.calls[0]![0].where.tutorId).toBeNull();
    expect(!result.ok && result.error).toContain("by this family, booked to no tutor, and not already used");
  });

  it("checks the payment again under the invoice's and the payment's locks", async () => {
    // Free when the form was read, used for another invoice by the time the lock was ours.
    db.payment.findFirst.mockResolvedValueOnce(TRANSFER).mockResolvedValueOnce(null);

    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result).toEqual({ ok: false, error: "That payment was used for another invoice a moment ago. Reload and choose again." });
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a payment that cannot pay this invoice", async () => {
    db.payment.findFirst.mockResolvedValue(null);

    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("cannot pay this invoice");
    expect(!result.ok && result.error).toContain("booked to this invoice's tutor");
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses any invoice that is not issued", async () => {
    for (const status of ["draft", "paid", "void"]) {
      db.invoice.findUnique.mockResolvedValue({ ...INVOICE, status });
      expect(await markInvoicePaidOfflineAction(MARK)).toEqual({
        ok: false,
        error: `Only an issued invoice can be marked paid. This one is ${status}.`,
      });
    }
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("needs a reason, and a payment to link", async () => {
    expect(await markInvoicePaidOfflineAction(form({ id: "inv_1", paymentId: "pay_manual", reason: "paid" }))).toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters before confirming.",
    });
    expect(await markInvoicePaidOfflineAction(form({ id: "inv_1", reason: REASON }))).toEqual({
      ok: false,
      error: "Choose the recorded payment that paid this invoice.",
    });
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("settles by the card checkout instead when the gateway says that money is in, and refuses", async () => {
    db.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      paymentId: "pay_card",
      payment: { orderId: "order_1", status: "pending", gatewayPaymentId: null },
    });
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "paid", gatewayPaymentId: "pay_RZP1" });

    const result = await markInvoicePaidOfflineAction(MARK);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe(
      "This invoice has already been paid by card (order order_1), so it is now marked paid with that payment. The payment you chose was not used: refund it, or use it on another invoice.",
    );
    expect(h.syncPayment).toHaveBeenCalledWith("order_1");
    expect(h.settleInvoicePayment).toHaveBeenCalledWith("order_1");
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("says staff marked the order paid when they did, not that a card paid it", async () => {
    // Marked paid on the payments desk: no Razorpay payment id.
    db.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      paymentId: "pay_card",
      payment: { orderId: "order_1", status: "paid", gatewayPaymentId: null },
    });
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "paid", gatewayPaymentId: null });

    let result = await markInvoicePaidOfflineAction(MARK);
    expect(!result.ok && result.error).toContain("already been paid: staff marked its order order_1 paid, so it is now marked paid");
    expect(!result.ok && result.error).not.toContain("card");

    // The gateway unreachable: the row we hold says how it was paid.
    h.syncPayment.mockRejectedValue(new Error("Razorpay is not configured"));
    // And the settle did not take: it does not claim the invoice is now paid.
    h.settleInvoicePayment.mockResolvedValue("orphaned");
    result = await markInvoicePaidOfflineAction(MARK);
    expect(!result.ok && result.error).toContain("staff marked its order order_1 paid. Reload it to check it now shows as paid.");
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("replaces a card checkout nobody finished", async () => {
    db.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      paymentId: "pay_card",
      payment: { orderId: "order_1", status: "pending" },
    });
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "pending" });

    expect(await markInvoicePaidOfflineAction(MARK)).toMatchObject({ ok: true });
    expect(db.invoice.updateMany).toHaveBeenCalledWith({
      // The order read from the gateway, not one opened since.
      where: { id: "inv_1", status: "issued", paymentId: "pay_card" },
      data: { status: "paid", paidAt: TRANSFER.paidAt, paymentId: "pay_manual" },
    });
    expect((h.mutateAs.mock.calls[0]![1] as MutateInput).metadata).toMatchObject({ replacedOrderId: "order_1" });
  });
});

describe("a package invoice, settled by its package sale", () => {
  beforeEach(() => {
    db.invoice.findUnique.mockResolvedValue(PACKAGE_INVOICE);
  });

  it("marks it paid against the sale with no payment and no ledger write, audited as the package sale", async () => {
    const result = await markInvoicePaidOfflineAction(SETTLE_BY_SALE);

    expect(result).toMatchObject({ ok: true });
    expect(!result.ok || result.message).toContain("against the sale of package 10 sessions · IB Physics HL");
    expect(db.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", status: "issued", paymentId: null },
      data: { status: "paid", paidAt: expect.any(Date), paymentId: null },
    });
    // The sale booked the cash; a recorded payment linked as well booked it twice.
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.payment.findFirst).not.toHaveBeenCalled();
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);

    const audit = h.mutateAs.mock.calls[0]![1] as MutateInput;
    expect(audit.action).toBe("invoice.paid_offline");
    expect(audit.metadata).toMatchObject({
      method: "package_sale",
      source: "package sale",
      packageId: "pkg_1",
      package: "10 sessions · IB Physics HL",
    });
    // The sale read: its own and its top-ups, deferred revenue, in the invoice's currency.
    expect(db.ledgerEntry.findMany.mock.calls[0]![0].where).toEqual({
      account: "deferred_revenue",
      currency: "INR",
      credit: { gt: 0 },
      OR: [{ refType: "TuitionPackage", refId: "pkg_1" }],
    });
  });

  it("will not take a recorded payment for it, whatever the kind says", async () => {
    for (const invoice of [PACKAGE_INVOICE, { ...PACKAGE_INVOICE, packageId: null }, { ...PACKAGE_INVOICE, kind: "tuition" }]) {
      db.invoice.findUnique.mockResolvedValue(invoice);
      expect(await markInvoicePaidOfflineAction(MARK)).toEqual({
        ok: false,
        error:
          "This is a package invoice, so it is settled by its package sale, not by a recorded payment. Reload it and use Mark paid: settled by the package sale.",
      });
    }
    expect(db.payment.findFirst).not.toHaveBeenCalled();
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("says what to do when it names no package", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...PACKAGE_INVOICE, packageId: null });

    expect(await markInvoicePaidOfflineAction(SETTLE_BY_SALE)).toEqual({
      ok: false,
      error:
        "This package invoice names no package, so there is no sale to settle it against. Void it and raise it again with its package chosen.",
    });
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("refuses tax, which a package sale does not book", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...PACKAGE_INVOICE, tax: new Prisma.Decimal("180.00") });

    const result = await markInvoicePaidOfflineAction(SETTLE_BY_SALE);

    expect(!result.ok && result.error).toContain("carries tax, and a package sale books none");
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a package with no sale on the books, and one whose sale is already used up", async () => {
    // Assigned, not sold: no deferred revenue was ever booked for it.
    db.ledgerEntry.findMany.mockResolvedValue([]);
    let result = await markInvoicePaidOfflineAction(SETTLE_BY_SALE);
    expect(!result.ok && result.error).toContain("No sale of this package in INR is on the books");

    // Sold for 1,000.00, and another invoice for 1,000.00 is already paid against it.
    db.ledgerEntry.findMany.mockResolvedValue([{ credit: new Prisma.Decimal("1000.00") }]);
    db.invoice.findMany.mockResolvedValue([{ amount: new Prisma.Decimal("1000.00"), tax: new Prisma.Decimal("0.00") }]);
    result = await markInvoicePaidOfflineAction(SETTLE_BY_SALE);
    expect(!result.ok && result.error).toBe(
      "This package's sales on the books come to ₹1,000.00 and invoices already paid against them take ₹1,000.00, so this invoice's ₹1,000.00 is not covered. Void it if it repeats another invoice; otherwise leave it issued and take it to finance.",
    );
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("lets go of a card checkout nobody finished, so a capture on it later is flagged", async () => {
    db.invoice.findUnique.mockResolvedValue({
      ...PACKAGE_INVOICE,
      paymentId: "pay_card",
      payment: { orderId: "order_1", status: "pending", gatewayPaymentId: null },
    });
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "pending", gatewayPaymentId: null });

    expect(await markInvoicePaidOfflineAction(SETTLE_BY_SALE)).toMatchObject({ ok: true });
    expect(db.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", status: "issued", paymentId: "pay_card" },
      data: { status: "paid", paidAt: expect.any(Date), paymentId: null },
    });
    expect((h.mutateAs.mock.calls[0]![1] as MutateInput).metadata).toMatchObject({ replacedOrderId: "order_1" });
  });
});

describe("offlinePaymentChoices", () => {
  it("offers the family's unused recorded payments for an issued invoice, behind payments.record", async () => {
    db.invoice.findUnique.mockResolvedValue(INVOICE);
    db.payment.findMany.mockResolvedValue([
      { ...TRANSFER, customerName: "Priya Menon" },
      { id: "pay_x", orderId: "manual-cash-17", customerName: "Priya Menon", paymentMethod: "cash", bankReference: null, paidAt: null },
    ]);

    const choices = await offlinePaymentChoices("inv_1");

    expect(h.requireCapability).toHaveBeenCalledWith("payments.record");
    expect(db.payment.findMany.mock.calls[0]![0].where).toMatchObject({ status: "paid", amount: "1180.00" });
    expect(choices).toEqual([
      { id: "pay_manual", label: "Priya Menon · Bank Transfer · NEFT N221104471 · 9 Dec 2026" },
      { id: "pay_x", label: "Priya Menon · Cash · manual-cash-17" },
    ]);

    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, status: "paid" });
    expect(await offlinePaymentChoices("inv_1")).toEqual([]);
  });

  it("offers none for a package invoice, which its package sale settles", async () => {
    db.invoice.findUnique.mockResolvedValue(PACKAGE_INVOICE);
    expect(await offlinePaymentChoices("inv_1")).toEqual([]);
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });
});
