import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { PRICE } from "@/lib/tutor/subscription";

import type { TutorScope } from "../t3-data";

/**
 * The entitlement loader and the renewal webhook — the two places where
 * Teacher Pro can go wrong in a way that costs money.
 *
 * Prisma is replaced; `isNotMigrated` and `isValidWebhookSignature` are the
 * real ones, because a gate that fails open and a signature check that passes
 * anything are exactly what these tests exist to catch. Razorpay is reached
 * through `global.fetch`, so the HMAC and the order re-read run the real code.
 */
const db = {
  tutorSubscription: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  lessonTemplate: { count: vi.fn() },
  tutorResource: { count: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));
vi.mock("@/lib/integrations/inbox", () => ({
  recordInbound: vi.fn(async () => "event_1"),
  settleInbound: vi.fn(async () => undefined),
}));

const { countResources, countTemplates, loadEntitlement, loadSubscriptionRow } = await import(
  "../subscription-data"
);
const { POST } = await import("@/app/api/webhooks/razorpay-subscription/route");

const SECRET = "whsec_test";
process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
process.env.RAZORPAY_KEY_ID = "rzp_test_key";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

const scope: TutorScope = {
  tutorId: "tut_1",
  userId: "usr_1",
  displayName: "Asha",
  timezone: "Asia/Kolkata",
  currency: "INR",
  hourlyRate: "1200.00",
};

/** What Prisma throws when 005 has not been applied. */
function missingTable() {
  return Object.assign(new Error("The table `TutorSubscription` does not exist"), { code: "P2021" });
}

/** What the driver throws underneath it. */
function missingRelation() {
  return Object.assign(new Error("relation does not exist"), { code: "42P01" });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.tutorSubscription.findUnique.mockResolvedValue(null);
  db.lessonTemplate.count.mockResolvedValue(0);
  db.tutorResource.count.mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

/* -------------------------------------------------------------------------- */
/* the loader fails closed                                                    */
/* -------------------------------------------------------------------------- */

describe("loadEntitlement fails closed", () => {
  it("is free when the tutor has never subscribed", async () => {
    const entitlement = await loadEntitlement(scope);
    expect(entitlement.plan).toBe("free");
    expect(entitlement.definition.features).toEqual([]);
  });

  it("is free, not an exception, when the table has not been migrated (P2021)", async () => {
    db.tutorSubscription.findUnique.mockRejectedValue(missingTable());
    await expect(loadEntitlement(scope)).resolves.toMatchObject({ plan: "free" });
  });

  it("is free when the driver reports 42P01", async () => {
    db.tutorSubscription.findUnique.mockRejectedValue(missingRelation());
    await expect(loadEntitlement(scope)).resolves.toMatchObject({ plan: "free" });
  });

  it("is free on an ordinary database failure, and says so in the log", async () => {
    db.tutorSubscription.findUnique.mockRejectedValue(new Error("connection terminated"));
    await expect(loadEntitlement(scope)).resolves.toMatchObject({ plan: "free" });
    expect(console.error).toHaveBeenCalled();
  });

  it("is free when the stored plan is a string nobody recognises", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      plan: "enterprise",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      cancelAtPeriodEnd: false,
      earnedForMonth: null,
    });
    await expect(loadEntitlement(scope)).resolves.toMatchObject({ plan: "free" });
  });

  it("is free when the paid period has already ended", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date(Date.now() - 1000),
      cancelAtPeriodEnd: false,
      earnedForMonth: null,
    });
    await expect(loadEntitlement(scope)).resolves.toMatchObject({ plan: "free" });
  });

  it("is pro while the period is live", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      cancelAtPeriodEnd: false,
      earnedForMonth: null,
    });
    const entitlement = await loadEntitlement(scope);
    expect(entitlement.plan).toBe("pro");
    expect(entitlement.definition.features).toContain("past-papers");
  });

  it("keeps pro on a failed renewal, and marks it as in grace", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      plan: "pro",
      status: "past_due",
      source: "paid",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      cancelAtPeriodEnd: false,
      earnedForMonth: null,
    });
    const entitlement = await loadEntitlement(scope);
    expect(entitlement.plan).toBe("pro");
    expect(entitlement.inGrace).toBe(true);
  });

  it("reads the row with the tutor from the scope, never an argument", async () => {
    await loadSubscriptionRow(scope);
    expect(db.tutorSubscription.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tutorId: "tut_1" } }),
    );
  });
});

describe("the limit counts", () => {
  it("count only the tutor's own live rows", async () => {
    db.lessonTemplate.count.mockResolvedValue(3);
    db.tutorResource.count.mockResolvedValue(21);
    expect(await countTemplates(scope)).toBe(3);
    expect(await countResources(scope)).toBe(21);
    expect(db.lessonTemplate.count).toHaveBeenCalledWith({
      where: { tutorId: "tut_1", isActive: true },
    });
  });

  it("are 0 when the teaching tables are not migrated", async () => {
    db.lessonTemplate.count.mockRejectedValue(missingTable());
    db.tutorResource.count.mockRejectedValue(missingRelation());
    expect(await countTemplates(scope)).toBe(0);
    expect(await countResources(scope)).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* the webhook                                                                */
/* -------------------------------------------------------------------------- */

const ORDER = "order_LtestABC123";
const PAYMENT = "pay_LtestXYZ789";

function body(event: string) {
  return JSON.stringify({
    event,
    payload: { payment: { entity: { id: PAYMENT, order_id: ORDER } } },
  });
}

function signed(raw: string, secret = SECRET) {
  return new Request("https://ibgram.com/api/webhooks/razorpay-subscription", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": createHmac("sha256", secret).update(raw).digest("hex"),
    },
    body: raw,
  });
}

/** Razorpay's side: one paid Teacher Pro order for the one-year term. */
function gateway() {
  return vi.fn(async (url: string) => {
    if (url.endsWith(`/orders/${ORDER}`)) {
      return Response.json({
        status: "paid",
        amount: PRICE.year.amount * 100,
        amount_paid: PRICE.year.amount * 100,
        currency: "INR",
        notes: { product: "teacher-pro", interval: "year", tutor_id: "tut_1" },
      });
    }
    if (url.endsWith(`/orders/${ORDER}/payments`)) {
      return Response.json({ items: [{ id: PAYMENT, status: "captured" }] });
    }
    throw new Error(`unexpected call to ${url}`);
  });
}

/**
 * The row, modelled the way the database actually behaves: `externalRef` holds
 * the pending order id and the guarded `updateMany` consumes it atomically, so
 * a replay matches nothing.
 */
function pendingRow() {
  const row = {
    tutorId: "tut_1",
    externalRef: ORDER,
    plan: "free",
    status: "active",
    currentPeriodEnd: null as Date | null,
  };

  db.tutorSubscription.findFirst.mockImplementation(async ({ where }: { where: { externalRef: string } }) =>
    row.externalRef === where.externalRef
      ? { tutorId: row.tutorId, currentPeriodEnd: row.currentPeriodEnd }
      : null,
  );

  db.tutorSubscription.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (where.externalRef !== row.externalRef) return { count: 0 };
      if (where.plan && where.plan !== row.plan) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  );

  return row;
}

describe("the subscription webhook verifies the signature first", () => {
  it("refuses a body with the wrong signature, and reads nothing", async () => {
    vi.stubGlobal("fetch", gateway());
    pendingRow();

    const raw = body("order.paid");
    const response = await POST(signed(raw, "the-wrong-secret"));

    expect(response.status).toBe(401);
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
    expect(db.tutorSubscription.findFirst).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a body with no signature header at all", async () => {
    vi.stubGlobal("fetch", gateway());
    pendingRow();

    const raw = body("order.paid");
    const response = await POST(
      new Request("https://ibgram.com/api/webhooks/razorpay-subscription", {
        method: "POST",
        body: raw,
      }),
    );

    expect(response.status).toBe(401);
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a signature computed over a DIFFERENT body", async () => {
    vi.stubGlobal("fetch", gateway());
    pendingRow();

    const raw = body("order.paid");
    const request = new Request("https://ibgram.com/api/webhooks/razorpay-subscription", {
      method: "POST",
      headers: { "x-razorpay-signature": createHmac("sha256", SECRET).update(body("payment.failed")).digest("hex") },
      body: raw,
    });

    expect((await POST(request)).status).toBe(401);
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("accepts a correctly signed delivery and grants the term", async () => {
    vi.stubGlobal("fetch", gateway());
    const row = pendingRow();

    const response = await POST(signed(body("order.paid")));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, applied: "granted" });
    expect(row.plan).toBe("pro");
    expect(row.status).toBe("active");
    // Consumed: the pending order id is gone, replaced by the captured payment.
    expect(row.externalRef).toBe(PAYMENT);
  });
});

describe("the subscription webhook is idempotent", () => {
  it("does not extend the period twice when a renewal is replayed", async () => {
    vi.stubGlobal("fetch", gateway());
    const row = pendingRow();

    const first = await POST(signed(body("order.paid")));
    await expect(first.json()).resolves.toMatchObject({ applied: "granted" });

    const grantedEnd = row.currentPeriodEnd;
    expect(grantedEnd).toBeInstanceOf(Date);
    expect(db.tutorSubscription.updateMany).toHaveBeenCalledTimes(1);

    // Razorpay retries the same event. And again.
    const second = await POST(signed(body("order.paid")));
    const third = await POST(signed(body("payment.captured")));

    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({ applied: "already applied" });
    await expect(third.json()).resolves.toMatchObject({ applied: "already applied" });

    // The period is exactly where the first delivery left it.
    expect(row.currentPeriodEnd).toBe(grantedEnd);
    expect(db.tutorSubscription.updateMany).toHaveBeenCalledTimes(1);
  });

  it("grants the term the order says it bought, counted from today", async () => {
    vi.stubGlobal("fetch", gateway());
    const row = pendingRow();
    const before = Date.now();

    await POST(signed(body("order.paid")));

    const end = row.currentPeriodEnd as Date;
    const months = (end.getUTCFullYear() - new Date(before).getUTCFullYear()) * 12 +
      (end.getUTCMonth() - new Date(before).getUTCMonth());
    expect(months).toBe(PRICE.year.months);
  });

  it("ignores a student payment arriving on the same Razorpay account", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith(`/orders/${ORDER}`)
          ? Response.json({ status: "paid", amount: 500000, currency: "INR", notes: { customer_name: "A parent" } })
          : Response.json({ items: [] }),
      ),
    );
    const row = pendingRow();

    const response = await POST(signed(body("order.paid")));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ applied: "not a paid Teacher Pro order" });
    expect(row.plan).toBe("free");
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("does not grant anything for an order the gateway has not marked paid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          status: "created",
          amount: PRICE.year.amount * 100,
          currency: "INR",
          notes: { product: "teacher-pro", interval: "year" },
        }),
      ),
    );
    const row = pendingRow();

    await POST(signed(body("order.paid")));

    expect(row.plan).toBe("free");
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("marks a failed renewal past_due without revoking the live term", async () => {
    vi.stubGlobal("fetch", gateway());
    const row = pendingRow();
    row.plan = "pro";
    row.currentPeriodEnd = new Date(Date.now() + 30 * 86_400_000);
    const end = row.currentPeriodEnd;

    const response = await POST(signed(body("payment.failed")));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ applied: "marked past_due" });
    expect(row.status).toBe("past_due");
    // The period they paid for is untouched.
    expect(row.currentPeriodEnd).toBe(end);
  });

  it("does not mark a failed FIRST payment past_due", async () => {
    vi.stubGlobal("fetch", gateway());
    const row = pendingRow();

    await POST(signed(body("payment.failed")));

    expect(row.status).toBe("active");
    expect(row.plan).toBe("free");
  });

  it("answers 200 and touches nothing for an event with no order id", async () => {
    vi.stubGlobal("fetch", gateway());
    pendingRow();

    const raw = JSON.stringify({ event: "subscription.updated", payload: {} });
    const response = await POST(signed(raw));

    expect(response.status).toBe(200);
    expect(db.tutorSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("answers 400 for a signed body that is not JSON", async () => {
    vi.stubGlobal("fetch", gateway());
    pendingRow();

    const response = await POST(signed("not json at all"));
    expect(response.status).toBe(400);
  });
});
