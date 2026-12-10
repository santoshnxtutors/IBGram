// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Both Razorpay webhooks verify against the integrations hub's secret when it
 * holds one, and against `.env` otherwise.
 *
 * The failure this guards is quiet in both directions: verifying against the
 * wrong one 401s every delivery (Razorpay retries for hours, then disables the
 * webhook), and a rotation done in the hub that the route ignores keeps
 * accepting deliveries signed with the old secret.
 */

const h = vi.hoisted(() => ({
  isValid: vi.fn(),
  loadIntegration: vi.fn(),
}));

vi.mock("@/lib/integrations/inbox", () => ({
  recordInbound: async () => "evt-1",
  settleInbound: async () => undefined,
}));
vi.mock("@/lib/integrations/store", () => ({ loadIntegration: h.loadIntegration }));
vi.mock("@/lib/student/invoice-payment", () => ({ settleInvoicePayment: async () => "none" }));
vi.mock("@/lib/razorpay", () => ({
  ORDER_ID_RE: /^order_[A-Za-z0-9]+$/,
  isValidWebhookSignature: h.isValid,
  syncPayment: async () => ({}),
  razorpay: async () => ({}),
}));
vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: async () => ({ state: "none", retry: false }) }));
vi.mock("@/lib/db", () => ({ prisma: { tutorSubscription: { findFirst: async () => null } } }));

const payment = await import("../route");
const subscription = await import("../../../webhooks/razorpay-subscription/route");

const BODY = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { order_id: "order_ABC123" } } } });

function deliver(handler: (request: Request) => Promise<Response>) {
  return handler(
    new Request("https://www.ibgram.com/api/payment/webhook", {
      method: "POST",
      headers: { "x-razorpay-signature": "sig" },
      body: BODY,
    }),
  );
}

function hubRow(secrets: Record<string, string>) {
  return { config: {}, secrets };
}

beforeEach(() => {
  h.isValid.mockReset().mockReturnValue(true);
  h.loadIntegration.mockReset().mockResolvedValue(null);
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "11".repeat(32));
  vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "env-secret");
  vi.stubEnv("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/payment/webhook", () => {
  it("verifies with the hub's secret when the row holds one", async () => {
    h.loadIntegration.mockResolvedValue(hubRow({ webhookSecret: "hub-secret" }));

    const response = await deliver(payment.POST);

    expect(response.status).toBe(200);
    expect(h.isValid).toHaveBeenCalledWith(BODY, "sig", "hub-secret");
  });

  it("keeps verifying with RAZORPAY_WEBHOOK_SECRET before anything is moved", async () => {
    await deliver(payment.POST);
    expect(h.isValid).toHaveBeenCalledWith(BODY, "sig", "env-secret");
  });

  it("still refuses a bad signature", async () => {
    h.isValid.mockReturnValue(false);
    const response = await deliver(payment.POST);
    expect(response.status).toBe(401);
  });
});

describe("POST /api/webhooks/razorpay-subscription", () => {
  it("prefers its own secret, from the hub first", async () => {
    vi.stubEnv("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET", "env-sub-secret");
    h.loadIntegration.mockResolvedValue(hubRow({ subscriptionWebhookSecret: "hub-sub-secret", webhookSecret: "hub-secret" }));

    await deliver(subscription.POST);

    expect(h.isValid).toHaveBeenCalledWith(BODY, "sig", "hub-sub-secret");
  });

  it("uses its own .env secret over the shared hub one", async () => {
    // Two endpoints with two secrets, and only the shared one moved so far.
    vi.stubEnv("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET", "env-sub-secret");
    h.loadIntegration.mockResolvedValue(hubRow({ webhookSecret: "hub-secret" }));

    await deliver(subscription.POST);

    expect(h.isValid).toHaveBeenCalledWith(BODY, "sig", "env-sub-secret");
  });

  it("falls back to the shared secret on a single-endpoint setup", async () => {
    h.loadIntegration.mockResolvedValue(hubRow({ webhookSecret: "hub-secret" }));

    await deliver(subscription.POST);

    expect(h.isValid).toHaveBeenCalledWith(BODY, "sig", "hub-secret");
  });
});
