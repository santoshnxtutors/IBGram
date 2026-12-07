import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An operator presses "Sync with gateway" because the webhook and the result
 * page did not get as far as writing the package. The sync used to stop at
 * the payment row, so the lessons never appeared.
 */

const h = vi.hoisted(() => ({
  status: "paid",
  fulfil: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { payment: { findUnique: async () => ({ id: "pay-1", status: "pending", paidAt: null }) } },
}));
vi.mock("../audit", () => ({
  mutateAs: async () => ({ status: h.status, paidAt: null }),
  AuditRequiredError: class extends Error {},
}));
vi.mock("../access", () => ({
  requireCapability: async () => ({ staffId: "staff-1" }),
  requireConfirmed: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("../work", () => ({ isPlaceholderStaffId: () => false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/razorpay", () => ({
  ORDER_ID_RE: /^order_[A-Za-z0-9]+$/,
  razorpay: vi.fn(),
  syncPayment: async () => ({ status: h.status }),
}));
vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: h.fulfil }));

const { syncPaymentAction } = await import("../payment-actions");

beforeEach(() => {
  vi.clearAllMocks();
  h.fulfil.mockResolvedValue({ state: "package", created: true });
});

describe("syncPaymentAction", () => {
  it("writes the package once the gateway says paid", async () => {
    h.status = "paid";

    expect(await syncPaymentAction({ orderId: "order_abc" })).toMatchObject({ ok: true });
    expect(h.fulfil).toHaveBeenCalledWith("order_abc");
  });

  it("reports the sync even when writing the package fails", async () => {
    h.status = "paid";
    h.fulfil.mockRejectedValue(new Error("database blip"));

    expect(await syncPaymentAction({ orderId: "order_abc" })).toMatchObject({ ok: true });
  });

  it("leaves an unpaid order alone", async () => {
    h.status = "pending";

    await syncPaymentAction({ orderId: "order_abc" });
    expect(h.fulfil).not.toHaveBeenCalled();
  });
});
