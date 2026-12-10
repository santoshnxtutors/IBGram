import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Staff marking a card order paid by hand (the family paid by bank transfer
 * after opening it) used to leave its invoice issued and overdue until somebody
 * pressed Pay now. `markPaidAction` makes no gateway call, so it settles the
 * invoice itself, after its commit, in the staff member's name.
 */

const db = vi.hoisted(() => ({
  payment: { findUnique: vi.fn(), updateMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  ledgerEntry: { count: vi.fn(), createMany: vi.fn() },
}));
const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  settleInvoicePayment: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: vi.fn(),
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("../work", () => ({ isPlaceholderStaffId: (id: string) => id.startsWith("env:") }));
vi.mock("@/lib/razorpay", () => ({ razorpay: vi.fn(), syncPayment: vi.fn(), ORDER_ID_RE: /^[\w-]{3,45}$/ }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/student/invoice-payment", () => ({ settleInvoicePayment: h.settleInvoicePayment }));

const { markPaidAction } = await import("../payment-actions");

const MARK = { paymentId: "pay_1", reference: "NEFT 9981", reason: "Bank statement checked, ticket 77." };

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue({ staffId: "staff_1", userId: "user_staff", username: "ravi" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db));
  h.settleInvoicePayment.mockResolvedValue("settled");
  db.payment.findUnique.mockResolvedValue({
    id: "pay_1",
    orderId: "order_inv1",
    status: "pending",
    amount: new Prisma.Decimal("1180.00"),
    currency: "INR",
    tutorId: null,
    paidAt: null,
  });
  db.payment.updateMany.mockResolvedValue({ count: 1 });
  db.commissionRule.findMany.mockResolvedValue([]);
  db.ledgerEntry.count.mockResolvedValue(0);
});

describe("markPaidAction and the invoice the order was opened for", () => {
  it("settles it once the mark commits, naming the staff member", async () => {
    expect(await markPaidAction(MARK)).toMatchObject({ ok: true });

    expect(h.settleInvoicePayment).toHaveBeenCalledWith("order_inv1", { actorId: "user_staff" });
    expect(h.mutateAs.mock.invocationCallOrder[0]).toBeLessThan(h.settleInvoicePayment.mock.invocationCallOrder[0]!);
  });

  it("names nobody for the cutover owner, who has no User row", async () => {
    h.requireConfirmed.mockResolvedValue({ staffId: "env:owner", userId: "env:owner", username: "owner" });
    await markPaidAction(MARK);
    expect(h.settleInvoicePayment).toHaveBeenCalledWith("order_inv1", { actorId: null });
  });

  it("still reports the payment marked paid when the invoice could not be settled", async () => {
    h.settleInvoicePayment.mockRejectedValue(new Error("connection terminated"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await markPaidAction(MARK)).toMatchObject({ ok: true });
    quiet.mockRestore();
  });

  it("does not settle anything when the mark is rolled back", async () => {
    db.payment.updateMany.mockResolvedValue({ count: 0 });
    expect(await markPaidAction(MARK)).toMatchObject({ ok: false });
    expect(h.settleInvoicePayment).not.toHaveBeenCalled();
  });
});
