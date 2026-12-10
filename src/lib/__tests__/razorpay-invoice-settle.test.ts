// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every way an order is read back goes through `syncPayment`: the webhook, both
 * result pages (`/payment/?order_id=` and the dashboard's `?paid=`), the admin
 * Sync button, a webhook replay and the void. Only the webhook and `?paid=`
 * used to settle the invoice, so an invoice paid through any other path stayed
 * outstanding and overdue, and a capture after a void was recorded with no
 * flag. Here the real settle runs behind a mocked database and gateway.
 */

const h = vi.hoisted(() => {
  const row = {
    id: "payment-1",
    orderId: "order_inv1",
    status: "pending" as string,
    gatewayPaymentId: null as string | null,
    studentId: "stu_1" as string | null,
    payerUserId: null as string | null,
    tutorId: null as string | null,
    tutorName: null,
    customerEmail: "s@example.com",
    customerName: "Asha",
    amount: "1180.00",
    currency: "INR",
    note: "Invoice IBG-0001",
    paymentMethod: null as string | null,
    paidAt: null as Date | null,
    createdAt: new Date("2026-12-01T10:00:00Z"),
  };
  const tx = {
    $executeRaw: vi.fn(),
    invoice: { findUnique: vi.fn(), updateMany: vi.fn() },
    auditLog: { findFirst: vi.fn(), create: vi.fn() },
  };
  return {
    row,
    tx,
    gateway: { order: {} as Record<string, unknown>, payments: [] as Record<string, unknown>[] },
    prisma: {
      payment: {
        findUnique: vi.fn(async () => ({ ...row })),
        findFirst: vi.fn(async () => ({ studentId: row.studentId })),
        updateMany: vi.fn(async ({ where, data }: { where: { status?: { not?: string } }; data: Record<string, unknown> }) => {
          if (where.status?.not === "paid" && row.status === "paid") return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      invoice: { findFirst: vi.fn(), findUnique: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
    raiseNotification: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })),
  };
});

vi.mock("@/lib/db", () => ({ prisma: h.prisma }));
vi.mock("@/lib/notify", () => ({ raiseNotification: h.raiseNotification, escalationRecipients: async () => ["staff_1"] }));
vi.mock("@/lib/integrations/runtime", () => ({ razorpayKeys: async () => ({ keyId: "rzp_test", keySecret: "s" }) }));
vi.mock("@/lib/money/post-payment", () => ({ postPaymentToLedger: vi.fn(async () => ({ posted: true })) }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/automation/emit", () => ({ emitEvent: vi.fn() }));
vi.mock("@/lib/chat/service", () => ({ openConversation: vi.fn(), displayName: () => "Someone" }));
vi.mock("@/lib/students", () => ({ ensureStudentAccount: vi.fn() }));

const { syncPayment } = await import("@/lib/razorpay");

const CAPTURED = { id: "pay_RZP1", status: "captured", method: "upi", created_at: 1_765_274_400 };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h.row, { status: "pending", gatewayPaymentId: null, paymentMethod: null, paidAt: null });
  // `startInvoicePayment` opens every invoice order with the invoice's id in its notes.
  h.gateway.order = { status: "paid", notes: { invoice_id: "inv_1", invoice_number: "IBG-0001" } };
  h.gateway.payments = [CAPTURED];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => Response.json(url.endsWith("/payments") ? { items: h.gateway.payments } : h.gateway.order)),
  );
  h.prisma.invoice.findFirst.mockResolvedValue({ id: "inv_1", number: "IBG-0001" });
  h.tx.invoice.updateMany.mockResolvedValue({ count: 1 });
  h.tx.auditLog.findFirst.mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const SETTLE = { where: { id: "inv_1", paymentId: "payment-1", status: "issued" } };

describe("syncPayment settles the invoice an order was opened for", () => {
  it("as soon as any sync sees the capture (Sync button, replay, the public result page)", async () => {
    const payment = await syncPayment("order_inv1");

    expect(payment?.status).toBe("paid");
    expect(h.tx.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining(SETTLE));
    expect(h.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.paid_online", entityId: "inv_1" }),
    });
  });

  it("flags a capture that lands after the invoice was voided, and tells the leads", async () => {
    h.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    h.tx.invoice.findUnique.mockResolvedValue({ status: "void", paymentId: "payment-1" });

    await syncPayment("order_inv1");

    expect(h.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.payment_orphaned", entityId: "inv_1" }),
    });
    expect(h.raiseNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "invoice.payment_orphaned", subjectId: "inv_1" }),
      ["staff_1"],
    );
  });

  it("matches a capture through the order's notes when the invoice was marked paid offline meanwhile", async () => {
    h.prisma.invoice.findFirst.mockResolvedValue(null);
    h.prisma.invoice.findUnique.mockResolvedValue({ id: "inv_1", number: "IBG-0001" });
    h.tx.invoice.updateMany.mockResolvedValue({ count: 0 });
    h.tx.invoice.findUnique.mockResolvedValue({ status: "paid", paymentId: "pay_manual" });

    await syncPayment("order_inv1");

    expect(h.prisma.invoice.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "inv_1" } }));
    expect(h.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.payment_orphaned", entityId: "inv_1" }),
    });
  });

  it("settles a row staff marked paid by hand, as paid offline", async () => {
    Object.assign(h.row, { status: "paid", paidAt: new Date("2026-12-08T10:00:00Z") });
    // Nothing was ever paid at the gateway.
    h.gateway.order = { status: "created", notes: [] };
    h.gateway.payments = [];

    await syncPayment("order_inv1");

    expect(h.tx.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining(SETTLE));
    expect(h.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "invoice.paid_offline", actorId: null }),
    });
  });

  it("still settles from a completed paid row, whose sync no longer asks the gateway", async () => {
    Object.assign(h.row, { status: "paid", gatewayPaymentId: "pay_RZP1", paidAt: new Date("2026-12-08T10:00:00Z") });

    await syncPayment("order_inv1");

    expect(fetch).not.toHaveBeenCalled();
    expect(h.tx.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining(SETTLE));
  });

  it("leaves the invoice alone while the order is unpaid, and never fails the sync over it", async () => {
    h.gateway.order = { status: "attempted", notes: { invoice_id: "inv_1" } };
    h.gateway.payments = [{ id: "pay_x", status: "failed" }];
    expect((await syncPayment("order_inv1"))?.status).toBe("failed");
    expect(h.prisma.invoice.findFirst).not.toHaveBeenCalled();

    // A database failure while settling is logged; the payment row is already right.
    Object.assign(h.row, { status: "pending" });
    h.gateway.order = { status: "paid", notes: { invoice_id: "inv_1" } };
    h.gateway.payments = [CAPTURED];
    h.prisma.invoice.findFirst.mockRejectedValue(new Error("connection terminated"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(syncPayment("order_inv1")).resolves.toMatchObject({ status: "paid" });
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});
