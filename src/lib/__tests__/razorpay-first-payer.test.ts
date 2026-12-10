// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A first-time payer who buys from a tutor with no login.
 *
 * The chat unlock was the only thing that created a new payer's account, and
 * it stops when the tutor has no login. The payment stayed linked to nobody,
 * `fulfilPackage` refused it ("not linked to an account yet"), and every later
 * sync returned early, so no package or invoice was ever written. The database
 * and Razorpay are mocked: .env points at production.
 */

const h = vi.hoisted(() => {
  const row = {
    id: "payment-1",
    orderId: "order_firstpayer1",
    status: "pending",
    gatewayPaymentId: null as string | null,
    studentId: null as string | null,
    payerUserId: null as string | null,
    tutorId: "tutor-1",
    tutorName: "Dr Mehta",
    customerEmail: "new.parent@example.com",
    customerName: "New Parent",
    amount: "10000.00",
    currency: "INR",
    note: null,
    paymentMethod: null as string | null,
    paidAt: null as Date | null,
    createdAt: new Date("2026-12-01T10:00:00Z"),
  };
  const state = { accountExists: false };
  return {
    row,
    state,
    prisma: {
      payment: {
        findUnique: vi.fn(async () => ({ ...row })),
        findFirst: vi.fn(async () => ({ studentId: row.studentId })),
        updateMany: vi.fn(async ({ where, data }: { where: { studentId?: null }; data: Record<string, unknown> }) => {
          if ("studentId" in where && row.studentId !== null) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      tutor: { findUnique: vi.fn(async () => ({ userId: null })) },
      user: { findFirst: vi.fn(async () => (state.accountExists ? { id: "user-new" } : null)) },
      // A paid sync settles the invoice the order was opened for; this one has none.
      invoice: { findFirst: vi.fn(async () => null) },
    },
    ensureStudentAccount: vi.fn(async () => {
      state.accountExists = true;
      return { id: "user-new", credentials: { email: "new.parent@example.com", password: "pw-123456" } };
    }),
    sendGuardedEmail: vi.fn<(mail: { eventType: string; templateKey: string; to: string }) => Promise<{ ok: boolean }>>(
      async () => ({ ok: true }),
    ),
  };
});

vi.mock("@/lib/db", () => ({ prisma: h.prisma }));
vi.mock("@/lib/students", () => ({ ensureStudentAccount: h.ensureStudentAccount }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/money/post-payment", () => ({ postPaymentToLedger: vi.fn(async () => ({ posted: true })) }));
vi.mock("@/lib/chat/service", () => ({ openConversation: vi.fn(), displayName: () => "Someone" }));

const { syncPayment } = await import("@/lib/razorpay");

beforeEach(() => {
  vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_key");
  vi.stubEnv("RAZORPAY_KEY_SECRET", "rzp_test_secret");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith("/payments")
          ? { items: [{ id: "pay_1", status: "captured", method: "upi", created_at: 1_764_583_200 }] }
          : { status: "paid" },
      ),
    ),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("syncPayment for a first-time payer and a tutor with no login", () => {
  it("creates and links the account, and emails its login once", async () => {
    await syncPayment(h.row.orderId);

    // `fulfilPackage` refuses a payment with no studentId; this is what it needs.
    expect(h.row.studentId).toBe("user-new");
    const credentials = h.sendGuardedEmail.mock.calls.filter(([mail]) => mail.eventType === "user.credentials");
    expect(credentials).toHaveLength(1);
    expect(credentials[0]![0]).toMatchObject({ templateKey: "student.credentials", to: "new.parent@example.com" });
  });
});
