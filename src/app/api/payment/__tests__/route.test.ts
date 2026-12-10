// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/api/payment`'s two lanes.
 *
 * Bare `/payment/` — the footer's "Payment" link — renders the open-amount
 * form, which posts an `amount` and no `plan`. The plan checkout's schema
 * refused every one of those with "Invalid input", so nobody could pay from
 * that page. And the plan lane's order note `student_id` held the tutor's id.
 */

const h = vi.hoisted(() => ({
  razorpay: vi.fn(async () => ({ id: "order_123" })),
  account: null as { id: string } | null,
  profilesByPhone: [] as Array<{ userId: string }>,
  paymentsByPhone: [] as Array<{ studentId: string }>,
  viewer: null as { id: string; accountType?: string | null } | null,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findFirst: vi.fn(async () => ({ displayName: "Priya Menon" })) },
    user: { findFirst: vi.fn(async () => h.account) },
    studentProfile: { findMany: vi.fn(async () => h.profilesByPhone) },
    payment: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => h.paymentsByPhone) },
  },
}));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.viewer }));
vi.mock("@/lib/booking/checkout-loader", () => ({
  PLAN_NOTE: "plan",
  PER_SESSION_NOTE: "per_session",
  loadCheckoutTutor: vi.fn(async () => ({
    id: "tut-1",
    slug: "priya-menon",
    displayName: "Priya Menon",
    hourlyRate: "2500.00",
    currency: "INR",
    city: null,
    subjects: [],
  })),
}));

const { POST } = await import("../route");

let ip = 0;
function post(body: Record<string, string>) {
  return POST(
    new Request("http://localhost/api/payment/", {
      method: "POST",
      // A fresh address each time, so the per-IP limit is not what answers.
      headers: { "content-type": "application/json", "x-real-ip": `10.0.0.${++ip}` },
      body: JSON.stringify(body),
    }) as unknown as Parameters<typeof POST>[0],
  );
}

const payer = { name: "Asha Rao", email: "asha@example.test", country: "IN", phone: "98765 43210" };

/** Exactly what `FreeAmountForm` sends: every field, as the strings FormData holds. */
const openAmount = {
  ...payer,
  tutorId: "tut-1",
  currency: "INR",
  amount: "4500",
  note: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.account = null;
  h.profilesByPhone = [];
  h.paymentsByPhone = [];
  h.viewer = null;
});

describe("POST /api/payment", () => {
  it("takes the open-amount form: an order for the typed figure, with no plan on it", async () => {
    const response = await post(openAmount);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ orderId: "order_123", amount: 450000, currency: "INR" });
    const [, order] = h.razorpay.mock.calls[0] as unknown as [string, { notes: Record<string, string> }];
    expect(order.notes).not.toHaveProperty("plan");
  });

  it("charges exact minor units and stores the same figure as a Decimal string, with no float drift", async () => {
    const { prisma } = await import("@/lib/db");
    // 1.005 and 4500.10 are the classic float traps: 1.005 * 100 is
    // 100.49999999999999, and 4500.1 * 100 is 450009.99999999994.
    for (const [typed, minor, stored] of [
      ["1.005", 101, "1.01"],
      ["4500.10", 450010, "4500.10"],
    ] as const) {
      vi.mocked(prisma.payment.create).mockClear();
      h.razorpay.mockClear();

      const response = await post({ ...openAmount, amount: typed });

      expect(response.status).toBe(200);
      const [, order] = h.razorpay.mock.calls[0] as unknown as [string, { amount: number }];
      expect(order.amount).toBe(minor);
      const [args] = vi.mocked(prisma.payment.create).mock.calls[0] as unknown as [{ data: { amount: unknown } }];
      expect(args.data.amount).toBe(stored);
    }
  });

  it("uses a three-decimal currency's own scale", async () => {
    const { prisma } = await import("@/lib/db");
    const response = await post({ ...openAmount, currency: "KWD", amount: "10.125" });

    expect(response.status).toBe(200);
    const [, order] = h.razorpay.mock.calls[0] as unknown as [string, { amount: number }];
    expect(order.amount).toBe(10125);
    // The column holds two decimals, as it always has.
    const [args] = vi.mocked(prisma.payment.create).mock.calls[0] as unknown as [{ data: { amount: unknown } }];
    expect(args.data.amount).toBe("10.13");
  });

  it("refuses a body that names a plan and an amount", async () => {
    const response = await post({ ...openAmount, tutor: "priya-menon", plan: "starter" });

    expect(response.status).toBe(400);
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("never writes the tutor's id as the order's student_id", async () => {
    h.viewer = { id: "stu-9" };
    const response = await post({ ...payer, tutor: "priya-menon", plan: "starter" });

    expect(response.status).toBe(200);
    const [, order] = h.razorpay.mock.calls[0] as unknown as [string, { notes: Record<string, string> }];
    expect(order.notes.student_id).toBe("stu-9");
    expect(order.notes.tutor_id).toBe("tut-1");
  });

  it("attaches a signed-in payer's order to their own account, whatever address they typed", async () => {
    const { prisma } = await import("@/lib/db");
    h.viewer = { id: "stu-own" };
    h.account = { id: "stu-somebody-else" };

    for (const body of [{ ...payer, tutor: "priya-menon", plan: "starter" }, openAmount]) {
      vi.mocked(prisma.payment.create).mockClear();
      expect((await post(body)).status).toBe(200);
      const [args] = vi.mocked(prisma.payment.create).mock.calls[0] as unknown as [{ data: { studentId: unknown } }];
      expect(args.data.studentId).toBe("stu-own");
    }
  });

  it("takes a signed-out returning payer's money onto their existing account, by email then by phone", async () => {
    // Every payer gets an account on first capture and few ever sign in, so a
    // "sign in first" refusal here turned away every repeat payment.
    const { prisma } = await import("@/lib/db");
    const studentIdOf = () =>
      (vi.mocked(prisma.payment.create).mock.calls.at(-1) as unknown as [{ data: { studentId: unknown } }])[0].data.studentId;

    for (const body of [{ ...payer, tutor: "priya-menon", plan: "starter" }, openAmount]) {
      h.account = { id: "stu-by-email" };
      h.paymentsByPhone = [{ studentId: "stu-by-phone" }];
      expect((await post(body)).status).toBe(200);
      expect(studentIdOf()).toBe("stu-by-email");

      h.account = null;
      expect((await post(body)).status).toBe(200);
      expect(studentIdOf()).toBe("stu-by-phone");

      // A number shared by two accounts is no match; capture makes or links one by email.
      h.profilesByPhone = [{ userId: "stu-sibling" }];
      expect((await post(body)).status).toBe(200);
      expect(studentIdOf()).toBeNull();
      h.profilesByPhone = [];
    }
    expect(vi.mocked(prisma.studentProfile.findMany).mock.calls[0]).toEqual([
      expect.objectContaining({ where: { phone: { endsWith: "9876543210" } } }),
    ]);
  });

  it("refuses a signed-in tutor account", async () => {
    h.viewer = { id: "tut-user", accountType: "tutor" };
    expect((await post(openAmount)).status).toBe(403);
    expect(h.razorpay).not.toHaveBeenCalled();
  });
});
