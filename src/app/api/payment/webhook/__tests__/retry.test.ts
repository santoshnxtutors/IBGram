/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webhook answered 200 when `fulfilPackage` could not read the order back
 * from Razorpay, so Razorpay never retried and a parent who had closed the tab
 * never got their lessons. That case now fails the delivery; every other
 * "none" is an answer and still settles.
 */

const h = vi.hoisted(() => ({ fulfil: vi.fn(), settle: vi.fn() }));

vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: h.fulfil }));
vi.mock("@/lib/integrations/inbox", () => ({ recordInbound: async () => "evt-1", settleInbound: h.settle }));
vi.mock("@/lib/student/invoice-payment", () => ({ settleInvoicePayment: async () => "none" }));
vi.mock("@/lib/razorpay", () => ({
  ORDER_ID_RE: /^order_[A-Za-z0-9]+$/,
  isValidWebhookSignature: () => true,
  syncPayment: async () => ({}),
}));

const { POST } = await import("../route");

const deliver = () =>
  POST(
    new Request("http://localhost/api/payment/webhook/", {
      method: "POST",
      body: JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { order_id: "order_abc" } } } }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/payment/webhook/", () => {
  it("fails the delivery, so Razorpay retries, when the order could not be read back", async () => {
    h.fulfil.mockResolvedValue({ state: "none", reason: "the order could not be read back from Razorpay", retry: true });

    await expect(deliver()).rejects.toThrow();
    expect(h.settle).toHaveBeenCalledWith("evt-1", expect.objectContaining({ ok: false }));
  });

  it("settles a payment that simply bought no plan", async () => {
    h.fulfil.mockResolvedValue({ state: "none", reason: "this payment did not buy a plan", planless: true });

    expect((await deliver()).status).toBe(200);
    expect(h.settle).toHaveBeenCalledWith("evt-1", { ok: true });
  });
});
