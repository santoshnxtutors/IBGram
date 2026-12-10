import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Paying an issued invoice by card: the figure comes from the Invoice row, only
 * the student it is billed to (or a parent with money scope over them) may
 * open the order, and the capture marks it paid exactly once.
 */

const db = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    invoice: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    payment: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    auditLog: { create: vi.fn(), findFirst: vi.fn() },
  };
  return {
    tx,
    invoice: { findUnique: vi.fn(), findFirst: vi.fn() },
    payment: { findUnique: vi.fn() },
    studentProfile: { findUnique: vi.fn() },
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
});

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  loadMoneyChildren: vi.fn(),
  razorpay: vi.fn(),
  syncPayment: vi.fn(),
  raiseNotification: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay, syncPayment: h.syncPayment }));
vi.mock("@/lib/integrations/runtime", () => ({ razorpayKeys: async () => ({ keyId: "rzp_test", keySecret: "s" }) }));
vi.mock("@/lib/notify", () => ({ raiseNotification: h.raiseNotification, escalationRecipients: async () => ["staff_1"] }));
vi.mock("@/lib/student/payments", async (importOriginal) => ({
  // The real rule, the one the pages show Pay now by.
  onlinePayRefusal: (await importOriginal<typeof import("@/lib/student/payments")>()).onlinePayRefusal,
  loadMoneyChildren: h.loadMoneyChildren,
  loadPayingFor: vi.fn(),
  loadStudentPackageTerms: vi.fn(),
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { startInvoicePayment } = await import("../actions");
const { settleInvoicePayment } = await import("@/lib/student/invoice-payment");

const INVOICE = {
  id: "inv_1",
  number: "IBG-0001",
  kind: "tuition",
  studentId: "stu_1",
  tutorId: "tut_1",
  packageId: null,
  amount: "1180.00",
  tax: "0.00",
  currency: "INR",
  status: "issued",
  tutor: { displayName: "A Tutor" },
  payment: null,
};

/** The same invoice once a first press has opened an order on it, still pending in our row. */
const OPEN = { ...INVOICE, payment: { orderId: "order_old", status: "pending" } };

const PARENT = { id: "par_1", email: "p@example.com", firstName: "Priya", accountType: "parent" };

/** What settleInvoicePayment reads for order_old once it is paid. */
function paidOrderOld() {
  db.payment.findUnique.mockResolvedValue({ id: "pay_0", status: "paid", paidAt: null, payerUserId: null, studentId: "stu_1" });
  db.invoice.findFirst.mockResolvedValue({ id: "inv_1", number: "IBG-0001" });
  db.tx.invoice.updateMany.mockResolvedValue({ count: 1 });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "stu_1", email: "s@example.com", firstName: "Asha", accountType: "student" });
  h.loadMoneyChildren.mockResolvedValue([]);
  h.razorpay.mockResolvedValue({ id: "order_new" });
  h.syncPayment.mockResolvedValue({ orderId: "order_old", status: "pending" });
  h.raiseNotification.mockResolvedValue({ created: 1, duplicates: 0, error: null });
  db.invoice.findUnique.mockResolvedValue(INVOICE);
  db.studentProfile.findUnique.mockResolvedValue({ phone: "+91 90000 00000" });
  db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: null });
  db.tx.payment.create.mockResolvedValue({ id: "pay_1" });
  db.tx.payment.updateMany.mockResolvedValue({ count: 1 });
  db.tx.auditLog.findFirst.mockResolvedValue(null);
});

describe("startInvoicePayment", () => {
  it("charges the invoice's own total and ties the new order to it", async () => {
    const result = await startInvoicePayment("inv_1");

    expect(result).toMatchObject({ ok: true, orderId: "order_new", amountMinor: 118000, number: "IBG-0001" });
    expect(h.razorpay).toHaveBeenCalledWith("/orders", expect.objectContaining({ amount: 118000, currency: "INR" }));
    expect(db.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: "1180.00", studentId: "stu_1", payerUserId: null, orderId: "order_new" }),
      select: { id: true },
    });
    expect(db.tx.invoice.update).toHaveBeenCalledWith({ where: { id: "inv_1" }, data: { paymentId: "pay_1" } });
  });

  it("refuses an invoice billed to someone else, before any order", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, studentId: "stu_other" });

    expect(await startInvoicePayment("inv_1")).toEqual({ ok: false, error: "That invoice is not on your account." });
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("lets a linked parent pay their child's invoice, as the payer on the child's account", async () => {
    h.getServerUser.mockResolvedValue(PARENT);
    h.loadMoneyChildren.mockResolvedValue([{ studentId: "stu_1", name: "Asha" }]);

    const result = await startInvoicePayment("inv_1");

    expect(result.ok).toBe(true);
    expect(db.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ studentId: "stu_1", payerUserId: "par_1" }),
      select: { id: true },
    });
  });

  it("hands back the order already open on the invoice instead of opening a second", async () => {
    db.invoice.findUnique.mockResolvedValue(OPEN);
    db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: "pay_0" });
    db.tx.payment.findUnique.mockResolvedValue({ orderId: "order_old", status: "pending", amount: "1180.00", currency: "INR" });

    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: true, orderId: "order_old" });
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("re-stamps a reused order with whoever pays it, under the invoice's lock, once Razorpay says it is unpaid", async () => {
    // The student opened the order and closed the sheet; the parent pays it.
    h.getServerUser.mockResolvedValue(PARENT);
    h.loadMoneyChildren.mockResolvedValue([{ studentId: "stu_1", name: "Asha" }]);
    db.invoice.findUnique.mockResolvedValue(OPEN);
    db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: "pay_0" });
    db.tx.payment.findUnique.mockResolvedValue({ orderId: "order_old", status: "pending", amount: "1180.00", currency: "INR" });

    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: true, orderId: "order_old" });
    // Asked first, and outside the transaction.
    expect(h.syncPayment).toHaveBeenCalledWith("order_old");
    expect(h.syncPayment.mock.invocationCallOrder[0]).toBeLessThan(db.$transaction.mock.invocationCallOrder[0]!);
    expect(db.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.tx.payment.updateMany).toHaveBeenCalledWith({
      where: { id: "pay_0", status: { not: "paid" } },
      data: {
        customerName: "Priya",
        customerEmail: "p@example.com",
        customerPhone: "+91 90000 00000",
        payerUserId: "par_1",
        note: "Invoice IBG-0001 for Asha",
      },
    });
  });

  it("settles an invoice whose open order was already paid, instead of dead-ending", async () => {
    // Staff marked the order paid by hand, so no webhook will ever settle it.
    // A row we hold as paid is not asked of Razorpay: a manual payment has no order there.
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, payment: { orderId: "order_old", status: "paid" } });
    paidOrderOld();

    expect(await startInvoicePayment("inv_1")).toEqual({ ok: false, error: "This invoice has just been paid. Refresh the page." });
    expect(h.syncPayment).not.toHaveBeenCalled();
    expect(db.payment.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { orderId: "order_old" } }));
    expect(db.tx.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "inv_1", paymentId: "pay_0", status: "issued" } }),
    );
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("asks Razorpay before re-stamping, and settles an open order that is paid there instead", async () => {
    // The student's UPI collect was approved after their sheet closed, and our
    // row still says pending. The parent pressing next must not become its payer.
    h.getServerUser.mockResolvedValue(PARENT);
    h.loadMoneyChildren.mockResolvedValue([{ studentId: "stu_1", name: "Asha" }]);
    db.invoice.findUnique.mockResolvedValue(OPEN);
    db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: "pay_0" });
    db.tx.payment.findUnique.mockResolvedValue({ orderId: "order_old", status: "pending", amount: "1180.00", currency: "INR" });
    h.syncPayment.mockResolvedValue({ orderId: "order_old", status: "paid" });
    paidOrderOld();

    expect(await startInvoicePayment("inv_1")).toEqual({ ok: false, error: "This invoice has just been paid. Refresh the page." });
    expect(h.syncPayment).toHaveBeenCalledWith("order_old");
    // Settled, and nobody re-stamped onto the paid order.
    expect(db.tx.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "inv_1", paymentId: "pay_0", status: "issued" } }),
    );
    expect(db.tx.payment.updateMany).not.toHaveBeenCalled();
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("re-stamps nobody onto an open order it could not check with Razorpay", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    db.invoice.findUnique.mockResolvedValue(OPEN);
    db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: "pay_0" });
    db.tx.payment.findUnique.mockResolvedValue({ orderId: "order_old", status: "pending", amount: "1180.00", currency: "INR" });
    h.syncPayment.mockRejectedValue(new Error("Razorpay answered 503"));

    expect(await startInvoicePayment("inv_1")).toEqual({
      ok: false,
      error: "We could not start this payment. Nothing has been charged — please try again.",
    });
    expect(db.tx.payment.updateMany).not.toHaveBeenCalled();
    expect(h.razorpay).not.toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("still refuses, and settles, an order captured between the Razorpay check and the lock", async () => {
    db.invoice.findUnique.mockResolvedValue(OPEN);
    db.tx.invoice.findUnique.mockResolvedValue({ status: "issued", paymentId: "pay_0" });
    db.tx.payment.findUnique.mockResolvedValue({ orderId: "order_old", status: "paid", amount: "1180.00", currency: "INR" });
    paidOrderOld();

    expect(await startInvoicePayment("inv_1")).toEqual({ ok: false, error: "This invoice has just been paid. Refresh the page." });
    expect(db.tx.payment.updateMany).not.toHaveBeenCalled();
    expect(db.tx.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "inv_1", paymentId: "pay_0", status: "issued" } }),
    );
  });

  it("refuses a package invoice: the package sale already booked that cash", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, packageId: "pkg_1" });

    expect(await startInvoicePayment("inv_1")).toEqual({
      ok: false,
      error: "This invoice is for a package and cannot be paid online. Message the IBGram team to settle it.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a package-kind invoice with no package linked: the kind alone is enough", async () => {
    // The console's kind and package fields are independent, and the package
    // select defaults to "No package". Paid by card, it would book the cash and
    // pay the tutor a second time.
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, kind: "package", packageId: null });

    expect(await startInvoicePayment("inv_1")).toEqual({
      ok: false,
      error: "This invoice is for a package and cannot be paid online. Message the IBGram team to settle it.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("says why an invoice cannot be paid online before asking anyone for a phone number", async () => {
    db.studentProfile.findUnique.mockResolvedValue({ phone: null });

    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, amount: "0.00" });
    expect(await startInvoicePayment("inv_1")).toEqual({ ok: false, error: "This invoice has nothing to pay." });
    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, kind: "package" });
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: expect.stringContaining("is for a package") });
    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, amount: "1000.00", tax: "180.00" });
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: expect.stringContaining("includes tax") });
    expect(db.studentProfile.findUnique).not.toHaveBeenCalled();

    // A payable invoice still needs the number.
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: expect.stringContaining("Add your mobile number") });
  });

  it("refuses an invoice with tax, which nothing posts yet", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, amount: "1000.00", tax: "180.00" });

    expect(await startInvoicePayment("inv_1")).toEqual({
      ok: false,
      error: "This invoice includes tax and cannot be paid online yet. Message the IBGram team to settle it.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("says a zero invoice has nothing to pay, rather than throwing", async () => {
    db.invoice.findUnique.mockResolvedValue({ ...INVOICE, amount: "0.00" });

    await expect(startInvoicePayment("inv_1")).resolves.toEqual({ ok: false, error: "This invoice has nothing to pay." });
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("refuses a paid, void or draft invoice, and a tutor account", async () => {
    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, status: "paid" });
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: "This invoice is already paid. Thank you." });
    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, status: "void" });
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: "This invoice is no longer open for payment." });
    db.invoice.findUnique.mockResolvedValueOnce({ ...INVOICE, status: "draft" });
    expect(await startInvoicePayment("inv_1")).toMatchObject({ ok: false, error: "That invoice is not on your account." });
    h.getServerUser.mockResolvedValue({ id: "stu_1", email: "t@example.com", accountType: "tutor" });
    expect((await startInvoicePayment("inv_1")).ok).toBe(false);
    expect(h.razorpay).not.toHaveBeenCalled();
  });
});

describe("settleInvoicePayment", () => {
  const PAID = { id: "pay_1", status: "paid", paidAt: new Date("2026-12-09T10:00:00Z"), payerUserId: null, studentId: "stu_1" };

  it("marks the invoice paid once, with one audit row; a retry changes nothing", async () => {
    db.payment.findUnique.mockResolvedValue(PAID);
    db.invoice.findFirst.mockResolvedValue({ id: "inv_1", number: "IBG-0001" });
    db.tx.invoice.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    // What the retry finds under the lock: settled, by this payment.
    db.tx.invoice.findUnique.mockResolvedValue({ status: "paid", paymentId: "pay_1" });

    expect(await settleInvoicePayment("order_new")).toBe("settled");
    expect(await settleInvoicePayment("order_new")).toBe("already");
    expect(h.raiseNotification).not.toHaveBeenCalled();

    expect(db.tx.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", paymentId: "pay_1", status: "issued" },
      data: { status: "paid", paidAt: PAID.paidAt },
    });
    expect(db.tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(db.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.paid_online", entityId: "inv_1" }),
    });
  });

  it("flags money captured after the invoice was voided, once, and tells the leads", async () => {
    // Voided while the checkout was still open; the capture lands afterwards.
    db.payment.findUnique.mockResolvedValue(PAID);
    db.invoice.findFirst.mockResolvedValue({ id: "inv_1", number: "IBG-0001" });
    db.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.tx.invoice.findUnique.mockResolvedValue({ status: "void", paymentId: "pay_1" });
    db.tx.auditLog.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "audit_1" });

    expect(await settleInvoicePayment("order_new")).toBe("orphaned");
    expect(await settleInvoicePayment("order_new")).toBe("orphaned");

    // One audit row however often the webhook retries.
    expect(db.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "invoice.payment_orphaned",
        entityType: "Invoice",
        entityId: "inv_1",
        metadata: expect.objectContaining({ invoiceStatus: "void", paymentId: "pay_1", orderId: "order_new" }),
      }),
    });
    expect(h.raiseNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "invoice.payment_orphaned", priority: "urgent", subjectType: "Invoice", subjectId: "inv_1" }),
      ["staff_1"],
    );
  });

  it("does nothing for an uncaptured order or one no invoice points at", async () => {
    db.payment.findUnique.mockResolvedValueOnce({ ...PAID, status: "created" });
    expect(await settleInvoicePayment("order_x")).toBe("none");
    db.payment.findUnique.mockResolvedValueOnce(PAID);
    db.invoice.findFirst.mockResolvedValueOnce(null);
    expect(await settleInvoicePayment("order_x")).toBe("none");
    expect(db.tx.invoice.updateMany).not.toHaveBeenCalled();
  });
});
