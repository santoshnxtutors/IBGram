import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Voiding an issued invoice that has a card payment open on it
 * (`startInvoicePayment`). Money already captured, even with its webhook still
 * on the way, settles the invoice and refuses the void; a checkout nobody
 * finished does not block it.
 */

const db = vi.hoisted(() => ({ invoice: { findUnique: vi.fn(), updateMany: vi.fn() } }));
const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  syncPayment: vi.fn(),
  settleInvoicePayment: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/razorpay", () => ({ syncPayment: h.syncPayment }));
vi.mock("@/lib/student/invoice-payment", () => ({ settleInvoicePayment: h.settleInvoicePayment }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("@/lib/notifications/templates", () => ({ renderTemplate: vi.fn() }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));

const { voidInvoiceAction } = await import("../invoice-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const VOID = form({ id: "inv_1", reason: "Reissuing with the right amount" });

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue({ staffId: "me" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db));
  h.settleInvoicePayment.mockResolvedValue("settled");
  db.invoice.findUnique.mockResolvedValue({
    id: "inv_1",
    number: "INV-1",
    status: "issued",
    notes: null,
    payment: { orderId: "order_1", status: "pending" },
  });
  db.invoice.updateMany.mockResolvedValue({ count: 1 });
});

describe("voidInvoiceAction with a card payment open on the invoice", () => {
  it("refuses, and settles the invoice, when the gateway says the money is in", async () => {
    // Our row still says pending: the webhook has not landed yet.
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "paid" });

    const result = await voidInvoiceAction(VOID);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("Refund the payment instead");
    expect(h.syncPayment).toHaveBeenCalledWith("order_1");
    expect(h.settleInvoicePayment).toHaveBeenCalledWith("order_1");
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("still voids over a checkout nobody finished", async () => {
    h.syncPayment.mockResolvedValue({ orderId: "order_1", status: "pending" });

    expect(await voidInvoiceAction(VOID)).toMatchObject({ ok: true });
    expect(h.settleInvoicePayment).not.toHaveBeenCalled();
    expect(db.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", status: { in: ["draft", "issued"] } },
      data: { status: "void" },
    });
  });
});
