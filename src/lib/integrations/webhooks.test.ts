import { describe, expect, it } from "vitest";

import {
  MAX_REPLAYS,
  dedupeKeyFor,
  razorpayOrderId,
  razorpayReplayPlan,
  replayRefusal,
  type StoredDelivery,
} from "./webhooks";

const RAZORPAY_BODY = JSON.stringify({
  event: "payment.captured",
  payload: { payment: { entity: { id: "pay_abc123", order_id: "order_Nx7KqP2mLw9TcB" } } },
});

const SNS_BODY = JSON.stringify({
  Type: "Notification",
  MessageId: "22b480bf-1b3e-5b1f-9f2a-5d7a0f3f2c11",
  TopicArn: "arn:aws:sns:ap-south-1:1:ses-bounces",
  Message: "{}",
});

function delivery(over: Partial<StoredDelivery> = {}): StoredDelivery {
  return {
    source: "razorpay",
    direction: "in",
    status: "received",
    signatureOk: true,
    rawBody: RAZORPAY_BODY,
    replayCount: 0,
    ...over,
  };
}

describe("dedupeKeyFor", () => {
  it("prefers Razorpay's own event id, so its retries land on one row", () => {
    const headers = new Headers({ "x-razorpay-event-id": "evt_Nx7KqP2mLw9TcB" });
    expect(dedupeKeyFor("razorpay", headers, RAZORPAY_BODY)).toBe("razorpay:evt_Nx7KqP2mLw9TcB");
  });

  it("prefers SNS's MessageId for SES", () => {
    expect(dedupeKeyFor("ses", new Headers(), SNS_BODY)).toBe(
      "ses:22b480bf-1b3e-5b1f-9f2a-5d7a0f3f2c11",
    );
  });

  it("falls back to a hash of the RAW body, so byte-identical retries dedupe", () => {
    const a = dedupeKeyFor("razorpay", new Headers(), RAZORPAY_BODY);
    const b = dedupeKeyFor("razorpay", new Headers(), RAZORPAY_BODY);
    expect(a).toBe(b);
    expect(a).toMatch(/^razorpay:sha256:[0-9a-f]{64}$/);
  });

  it("gives different bodies different keys", () => {
    expect(dedupeKeyFor("razorpay", new Headers(), RAZORPAY_BODY)).not.toBe(
      dedupeKeyFor("razorpay", new Headers(), `${RAZORPAY_BODY} `),
    );
  });

  it("never collides across providers, even on an identical body", () => {
    expect(dedupeKeyFor("razorpay", new Headers(), "{}")).not.toBe(
      dedupeKeyFor("ses", new Headers(), "{}"),
    );
  });

  it("still produces a key for a body that is not JSON at all", () => {
    expect(dedupeKeyFor("ses", new Headers(), "<html>502 Bad Gateway</html>")).toMatch(
      /^ses:sha256:[0-9a-f]{64}$/,
    );
  });

  it("reads a plain header bag as well as a Headers object", () => {
    expect(dedupeKeyFor("razorpay", { "x-razorpay-event-id": "evt_1" }, RAZORPAY_BODY)).toBe(
      "razorpay:evt_1",
    );
  });
});

describe("replayRefusal", () => {
  it("allows a verified delivery that still has its body", () => {
    expect(replayRefusal(delivery())).toBeNull();
  });

  it("NEVER replays a delivery whose signature failed", () => {
    const refusal = replayRefusal(delivery({ signatureOk: false, status: "rejected" }));
    expect(refusal).toMatch(/failed signature verification/);
    expect(refusal).toMatch(/cannot be proved to have come from razorpay/);
  });

  it("refuses when the verdict was never recorded, rather than assuming it passed", () => {
    expect(replayRefusal(delivery({ signatureOk: null }))).toMatch(/signature/);
  });

  it("refuses when the raw body was not stored", () => {
    expect(replayRefusal(delivery({ rawBody: null }))).toMatch(/nothing to replay/);
    expect(replayRefusal(delivery({ rawBody: "" }))).toMatch(/nothing to replay/);
  });

  it("stops after the replay cap, and says the problem is downstream", () => {
    expect(replayRefusal(delivery({ replayCount: MAX_REPLAYS - 1 }))).toBeNull();
    expect(replayRefusal(delivery({ replayCount: MAX_REPLAYS }))).toMatch(/already been replayed/);
    expect(replayRefusal(delivery({ replayCount: MAX_REPLAYS + 5 }))).toMatch(/downstream/);
  });

  it("refuses an outbound row", () => {
    expect(replayRefusal(delivery({ direction: "out" }))).toMatch(/inbound/);
  });
});

describe("razorpayOrderId", () => {
  it("reads the order id off a payment event and off an order event", () => {
    expect(razorpayOrderId(RAZORPAY_BODY)).toBe("order_Nx7KqP2mLw9TcB");
    expect(
      razorpayOrderId(JSON.stringify({ payload: { order: { entity: { id: "order_Zz1" } } } })),
    ).toBe("order_Zz1");
  });

  it("returns null rather than throwing on anything else", () => {
    expect(razorpayOrderId("not json")).toBeNull();
    expect(razorpayOrderId("{}")).toBeNull();
    expect(razorpayOrderId(JSON.stringify({ payload: { refund: { entity: {} } } }))).toBeNull();
  });
});

describe("razorpayReplayPlan — a replay must not double-record a payment", () => {
  it("refuses to act when the payment is already paid and carries a gateway id", () => {
    const plan = razorpayReplayPlan(RAZORPAY_BODY, { status: "paid", gatewayPaymentId: "pay_abc123" });
    expect(plan.act).toBe(false);
    expect(plan).toMatchObject({ act: false });
    if (plan.act) throw new Error("unreachable");
    expect(plan.reason).toContain("already recorded as paid");
    expect(plan.reason).toContain("pay_abc123");
    // Says plainly that pressing it would be harmless but pointless, which is
    // the fact that stops an operator pressing it a second time.
    expect(plan.reason).toContain("would change nothing");
  });

  it("acts on a payment that is still pending", () => {
    const plan = razorpayReplayPlan(RAZORPAY_BODY, { status: "pending", gatewayPaymentId: null });
    expect(plan.act).toBe(true);
    if (!plan.act) throw new Error("unreachable");
    expect(plan.orderId).toBe("order_Nx7KqP2mLw9TcB");
    expect(plan.note).toContain("cannot be recorded twice");
  });

  it("acts on a paid row that never got its gateway id — the half-written case", () => {
    // `syncPayment` only early-returns on paid AND gatewayPaymentId; a paid row
    // with no id is exactly the state a replay is for.
    const plan = razorpayReplayPlan(RAZORPAY_BODY, { status: "paid", gatewayPaymentId: null });
    expect(plan.act).toBe(true);
  });

  it("refuses when no such payment exists here", () => {
    const plan = razorpayReplayPlan(RAZORPAY_BODY, null);
    expect(plan.act).toBe(false);
    if (plan.act) throw new Error("unreachable");
    expect(plan.reason).toContain("order_Nx7KqP2mLw9TcB");
  });

  it("refuses an event that names no order", () => {
    const plan = razorpayReplayPlan(JSON.stringify({ event: "refund.created", payload: {} }), null);
    expect(plan.act).toBe(false);
    if (plan.act) throw new Error("unreachable");
    expect(plan.reason).toContain("names no order");
  });
});
