import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The payments ledger, RENDERED.
 *
 * A typecheck proves the page compiles; it proves nothing about whether it
 * draws. Four properties no other test reaches:
 *
 *   1. **A linked person is a link; an unlinked one SAYS SO.** `Payment` kept
 *      only a name and an email string until Phase 5, so historic rows have no
 *      `studentId`. A blank cell there reads as a rendering bug, and a silent
 *      fallback to the checkout text hides the fact that "what has this
 *      student paid?" cannot be answered for that row.
 *   2. **The gateway reference is on the page**, because that is the only
 *      thing that ties our row to Razorpay's.
 *   3. **Totals are summed as Decimals.** Asserted against a figure computed
 *      by hand.
 *   4. **A missing table degrades to a sentence**, not a 500 — the Phase 5
 *      migration has not run everywhere.
 */

const h = vi.hoisted(() => ({
  paymentFindMany: vi.fn(),
  tutorFindMany: vi.fn(),
  can: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    payment: { findMany: h.paymentFindMany },
    tutor: { findMany: h.tutorFindMany },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1" })),
  getStaffContext: vi.fn(async () => ({ staffId: "staff-1" })),
  can: h.can,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/**
 * `renderToString` mounts no app router, so every client component calling
 * `useRouter` throws "invariant expected app router to be mounted" — the row
 * actions, the record panel and the ledger's own controls. Mocked at the
 * router rather than component by component, so the parts under test are not
 * themselves stubbed out.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/payments",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

// An async server component; renderToString cannot await one. Covered in _ui/__tests__/surface-view-tabs.
vi.mock("@/app/admin/_ui/SurfaceViewTabs", () => ({
  SurfaceViewTabs: ({ filters }: { filters: string | null }) => <div id="viewtabs" data-filters={filters ?? ""} />,
}));

const Page = (await import("../page")).default;
const { Prisma } = await import("@prisma/client");

/** A Decimal column reads back as a Decimal; mirror that, never a float. */
const money = (value: string) => new Prisma.Decimal(value);

async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    orderId: "order_LINKED1",
    status: "paid",
    amount: money("12000.00"),
    currency: "INR",
    customerName: "Priya Menon",
    customerEmail: "priya@example.com",
    customerPhone: "+919876543210",
    tutorId: "tutor-1",
    tutorName: "Asha R",
    note: "10 IB Physics HL sessions",
    gatewayPaymentId: "pay_RZPTEST",
    paymentMethod: "upi",
    bankReference: "NEFT N9981",
    paidAt: new Date("2026-05-01T10:00:00Z"),
    ipAddress: null,
    createdAt: new Date("2026-05-01T09:00:00Z"),
    updatedAt: new Date("2026-05-01T10:00:00Z"),
    studentId: "user-7",
    student: { id: "user-7", firstName: "Priya", lastName: "Menon", email: "priya@example.com" },
    tutorRef: { id: "tutor-1", displayName: "Asha R", slug: "asha-r" },
    refunds: [],
    // What it bought (phase14): the package fulfilment wrote, and a single class.
    packages: [],
    sessionId: null,
    session: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.can.mockResolvedValue(true);
  h.tutorFindMany.mockResolvedValue([{ id: "tutor-1", displayName: "Asha R" }]);
  h.paymentFindMany.mockResolvedValue([payment()]);
});

describe("the payments ledger renders", () => {
  it("draws the table with its heading, person, amount and gateway reference", async () => {
    const html = await render();
    expect(html).toContain("Payments");
    expect(html).toContain("Priya Menon");
    expect(html).toContain("Asha R");
    expect(html).toContain("pay_RZPTEST");
    expect(html).toContain("order_LINKED1");
    expect(html).toContain("10 IB Physics HL sessions");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("says when a historic row was never linked to an account", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({ studentId: null, student: null, tutorRef: null, orderId: "order_HISTORIC" }),
    ]);
    const html = await render();
    // The point: the checkout strings still show, and the row admits it cannot
    // answer "what has this student paid?".
    expect(html).toContain("Priya Menon");
    expect(html).toContain("Not linked to an account");
    expect(html).toContain("Name only, no tutor record");
  });

  it("does not say unlinked for a row that is linked", async () => {
    const html = await render();
    expect(html).not.toContain("Not linked to an account");
  });

  it("totals the paid rows as Decimals", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({ id: "p1", orderId: "order_1", amount: money("1000.10") }),
      payment({ id: "p2", orderId: "order_2", amount: money("2000.20") }),
      // Not paid, so it is not in the total.
      payment({ id: "p3", orderId: "order_3", amount: money("500.00"), status: "pending" }),
    ]);
    const html = await render();
    // 1,000.10 + 2,000.20 = 3,000.30 — and the pending 500.00 is excluded.
    expect(html).toMatch(/3,000\.30/);
    expect(html).not.toMatch(/3,500\.30/);
  });

  it("links the package and the class a payment bought", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({
        packages: [{ id: "pkg-1", subject: "IB Physics HL", sessionsTotal: 10 }],
        sessionId: "ses-1",
        session: { id: "ses-1", subject: "IB Maths AA", scheduledAt: new Date("2026-05-02T10:00:00Z") },
      }),
    ]);
    const html = await render();
    expect(html).toContain("focus=pkg-1");
    expect(html).toContain("Package: IB Physics HL");
    expect(html).toContain("/admin/sessions/ses-1");
  });

  it("shows how much of a payment has already been refunded", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({
        refunds: [
          { id: "r1", amount: money("4500.00"), status: "settled", createdAt: new Date("2026-06-01T00:00:00Z") },
          { id: "r2", amount: money("500.00"), status: "declined", createdAt: new Date("2026-06-02T00:00:00Z") },
        ],
      }),
    ]);
    const html = await render();
    // Only the settled one holds: 4,500.00 refunded, 7,500.00 still available.
    expect(html).toMatch(/4,500\.00 refunded/);
    expect(html).toMatch(/7,500\.00/);
  });

  it("offers the off-platform recording panel to somebody who may record", async () => {
    const html = await render();
    expect(html).toContain("Record an off-platform payment");
    expect(html).toContain("Bank transfer / NEFT");
  });

  it("hides the recording panel from somebody who may only look", async () => {
    h.can.mockResolvedValue(false);
    const html = await render();
    expect(html).not.toContain("Record an off-platform payment");
    expect(h.tutorFindMany).not.toHaveBeenCalled();
  });

  it("offers Mark paid on an unpaid row and a refund on a paid one", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({ id: "p1", orderId: "order_1", status: "pending" }),
      payment({ id: "p2", orderId: "order_2", status: "paid" }),
    ]);
    // `status=all`, because the bare path now shows paid rows only and the
    // pending row carrying "Mark paid" would not be on screen.
    const html = await render({ status: "all" });
    expect(html).toContain("Mark paid");
    expect(html).toContain("Request refund");
  });

  it("shows only paid payments by default", async () => {
    /**
     * This desk answers "what has the business collected?". An unfiltered list
     * buried the real payments among failed and pending rows that moved no
     * money, and reading revenue off it meant visually skipping two thirds of
     * the screen — which is how a failed row gets counted as income by eye.
     *
     * Failed and pending are not hidden: each has its own card with a count,
     * and `?status=all` still shows everything.
     */
    h.paymentFindMany.mockResolvedValue([
      payment({ id: "p1", orderId: "order_PENDING", status: "pending" }),
      payment({ id: "p2", orderId: "order_FAILED", status: "failed" }),
      payment({ id: "p3", orderId: "order_PAID", status: "paid" }),
    ]);

    const html = await render();

    expect(html).toContain("order_PAID");
    expect(html).not.toContain("order_PENDING");
    expect(html).not.toContain("order_FAILED");
    expect(html).toContain("Showing paid payments only");
  });

  it("still reaches every status through its card", async () => {
    // The default must be a starting point, not a restriction.
    h.paymentFindMany.mockResolvedValue([
      payment({ id: "p1", orderId: "order_PENDING", status: "pending" }),
      payment({ id: "p3", orderId: "order_PAID", status: "paid" }),
    ]);

    const pending = await render({ status: "pending" });
    expect(pending).toContain("order_PENDING");
    expect(pending).not.toContain("order_PAID");

    const all = await render({ status: "all" });
    expect(all).toContain("order_PENDING");
    expect(all).toContain("order_PAID");
  });

  it("explains a missing migration instead of throwing", async () => {
    h.paymentFindMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    const html = await render();
    expect(html).toContain("Phase 5 money tables");
    expect(html).not.toContain("NaN");
  });

  it("filters to one status from the query string", async () => {
    h.paymentFindMany.mockResolvedValue([
      payment({ id: "p1", orderId: "order_PAID", status: "paid" }),
      payment({ id: "p2", orderId: "order_FAILED", status: "failed" }),
    ]);
    const html = await render({ status: "failed" });
    expect(html).toContain("order_FAILED");
    expect(html).not.toContain("order_PAID");
  });

  it("applies a saved view's filter in the query, past the paid-only default", async () => {
    h.paymentFindMany.mockResolvedValue([payment({ id: "p2", orderId: "order_FAILED", status: "failed" })]);
    const html = await render({ f: "status:is:failed", view: "view-1" });

    expect(h.paymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [{ status: "failed" }] } }),
    );
    expect(html).toContain("order_FAILED");
    expect(html).toContain('id="viewtabs"');
  });

  it("saves the status card in use with the view, so it reopens on that card", async () => {
    expect(await render({ status: "failed" })).toContain('data-filters="status:is:failed"');
    expect(await render({ status: "all", f: "currency:is:USD" })).toContain(
      'data-filters="currency:is:USD~status:in:paid|pending|failed"',
    );
    // A view that already names a status is saved as it stands.
    expect(await render({ f: "status:is:pending" })).toContain('data-filters="status:is:pending"');
  });

  it("ignores a filter on a column the payments surface never published", async () => {
    await render({ f: "customerPhone:contains:98" });
    expect(h.paymentFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: undefined }));
  });
  it("narrows to a month in India time, by paid date or created date for unpaid rows", async () => {
    const html = await render({ month: "2026-12", status: "pending" });
    const range = { gte: new Date("2026-11-30T18:30:00.000Z"), lt: new Date("2026-12-31T18:30:00.000Z") };
    expect(h.paymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] } }),
    );
    expect(html).toContain("December 2026");
    // The cards keep the month; the form keeps the status.
    expect(html).toContain("/admin/payments?status=paid&amp;month=2026-12");
    expect(html).toMatch(/type="hidden" name="status" value="pending"/);
  });

  it("takes an inclusive from/to range and ANDs it with a saved filter", async () => {
    await render({ from: "2026-12-01", to: "2026-12-09", f: "status:is:failed" });
    const range = { gte: new Date("2026-11-30T18:30:00.000Z"), lt: new Date("2026-12-09T18:30:00.000Z") };
    expect(h.paymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ AND: [{ status: "failed" }] }, { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] }] },
      }),
    );
  });

  it("ignores a malformed month or date", async () => {
    await render({ month: "2026-13", from: "yesterday" });
    expect(h.paymentFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: undefined }));
  });
});
