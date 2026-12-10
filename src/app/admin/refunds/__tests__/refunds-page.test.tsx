import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The refunds desk, RENDERED.
 *
 * What only a render can prove:
 *
 *   1. **The Approve button is ABSENT on your own request**, with a sentence
 *      saying why. The server refuses it either way — that is the control —
 *      but offering a button that always fails is a console that lies.
 *   2. **An off-platform payment announces itself**, because there is nothing
 *      at Razorpay to reverse and settling it needs a bank reference.
 *   3. **A viewer without `money.approve` gets the queue and no controls**, and
 *      is told so rather than left wondering.
 *   4. **A missing table degrades to a sentence**, not a 500.
 */

const h = vi.hoisted(() => ({
  refundFindMany: vi.fn(),
  can: vi.fn(),
  staffContext: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { refund: { findMany: h.refundFindMany } } }));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "approver" })),
  getStaffContext: h.staffContext,
  can: h.can,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/refunds",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../page")).default;
const { Prisma } = await import("@prisma/client");

const money = (value: string) => new Prisma.Decimal(value);

async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function refund(overrides: Record<string, unknown> = {}) {
  return {
    id: "ref-1",
    paymentId: "pay-1",
    amount: money("4500.00"),
    currency: "INR",
    reason: "Parent cancelled the remaining sessions.",
    requestedById: "requester",
    approvedById: null,
    declineReason: null,
    gatewayRefundId: null,
    status: "requested",
    failureReason: null,
    createdAt: new Date("2026-06-01T09:00:00Z"),
    approvedAt: null,
    settledAt: null,
    updatedAt: new Date("2026-06-01T09:00:00Z"),
    payment: {
      id: "pay-1",
      orderId: "order_ABC123",
      amount: money("12000.00"),
      currency: "INR",
      status: "paid",
      customerName: "Priya Menon",
      customerEmail: "priya@example.com",
      tutorId: "tutor-1",
      tutorName: "Asha R",
      gatewayPaymentId: "pay_RZPTEST",
      paidAt: new Date("2026-05-01T10:00:00Z"),
      student: { id: "user-7", firstName: "Priya", lastName: "Menon", email: "priya@example.com" },
      tutorRef: { id: "tutor-1", displayName: "Asha R", slug: "asha-r" },
      refunds: [{ id: "ref-1", amount: money("4500.00"), status: "requested" }],
    },
    requestedBy: { id: "requester", user: { username: "asha", firstName: "Asha", lastName: "R" } },
    approvedBy: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.can.mockResolvedValue(true);
  h.staffContext.mockResolvedValue({ staffId: "approver" });
  h.refundFindMany.mockResolvedValue([refund()]);
});

describe("the refunds desk renders", () => {
  it("draws the queue with the payment, the person, the amount and the reason", async () => {
    const html = await render();
    expect(html).toContain("Refunds");
    expect(html).toContain("order_ABC123");
    expect(html).toContain("Priya Menon");
    expect(html).toContain("Parent cancelled the remaining sessions.");
    expect(html).toContain("Asha R");
    // 4,500.00 asked for, out of a 12,000.00 payment, 7,500.00 still left.
    expect(html).toMatch(/4,500\.00/);
    expect(html).toMatch(/7,500\.00 left/);
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("offers Approve on somebody else's request", async () => {
    const html = await render();
    expect(html).toContain("Approve");
    expect(html).toContain("Decline");
  });

  it("does NOT offer Approve on your own request, and says why", async () => {
    h.staffContext.mockResolvedValue({ staffId: "requester" });
    const html = await render();
    expect(html).toContain("You asked for this one, so somebody else approves it.");
    expect(html).not.toContain(">Approve<");
    // Declining your own request only releases money; that stays available.
    expect(html).toContain("Decline");
  });

  it("marks an off-platform payment as one that has to be refunded by hand", async () => {
    h.refundFindMany.mockResolvedValue([
      refund({
        status: "approved",
        approvedById: "approver",
        payment: { ...refund().payment, gatewayPaymentId: null },
        approvedBy: { id: "approver", user: { username: "ravi", firstName: "Ravi", lastName: null } },
      }),
    ]);
    const html = await render();
    expect(html).toContain("Off-platform — refund by hand");
    expect(html).toContain("Settle");
    expect(html).toContain("Bank reference");
  });

  it("shows why a settlement failed, so a retry is informed", async () => {
    h.refundFindMany.mockResolvedValue([
      refund({ status: "failed", failureReason: "Razorpay: the amount exceeds the refundable balance" }),
    ]);
    const html = await render();
    expect(html).toContain("the amount exceeds the refundable balance");
    expect(html).toContain("Retry settlement");
  });

  it("offers a retry on a refund left processing, sent by Razorpay but not recorded", async () => {
    h.refundFindMany.mockResolvedValue([
      refund({ status: "processing", gatewayRefundId: "rfnd_SENT1", failureReason: "Razorpay sent this refund (rfnd_SENT1), but recording it failed" }),
    ]);
    const html = await render();
    expect(html).toContain("Retry settlement");
  });

  it("gives a read-only viewer the queue, the reason why, and no controls", async () => {
    h.can.mockResolvedValue(false);
    const html = await render();
    expect(html).toContain("order_ABC123");
    expect(html).toContain("Approve money");
    expect(html).not.toContain(">Decline<");
  });

  it("filters to one bucket from the query string", async () => {
    h.refundFindMany.mockResolvedValue([
      refund({ id: "a", status: "requested" }),
      refund({ id: "b", status: "settled", gatewayRefundId: "rfnd_SETTLED1" }),
    ]);
    const settled = await render({ bucket: "settled" });
    expect(settled).toContain("rfnd_SETTLED1");
    expect(settled).toContain("Showing: Settled");

    const waiting = await render({ bucket: "requested" });
    expect(waiting).not.toContain("rfnd_SETTLED1");
  });

  it("explains a missing migration instead of throwing", async () => {
    h.refundFindMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    const html = await render();
    expect(html).toContain("Phase 5 money tables");
  });

  it("explains itself when nothing has been refunded yet", async () => {
    h.refundFindMany.mockResolvedValue([]);
    const html = await render();
    expect(html).toContain("No refunds yet");
  });
});
