import { Prisma } from "@prisma/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The invoice screens, RENDERED.
 *
 * A typecheck proves they compile and proves nothing about whether they draw.
 * Four properties no other test reaches:
 *
 *   1. **The total is net plus tax, exactly.** 2,500.10 + 450.02 is 2,950.12;
 *      a float gives 2950.1200000000003, and a customer disputing a paisa is a
 *      support ticket that costs more than the paisa.
 *   2. **The printable view is printable.** The console chrome has to
 *      disappear, or "Save as PDF" produces a screenshot of an admin panel.
 *   3. **A read-only viewer gets no issue or void control** — absent, not
 *      disabled.
 *   4. **A missing table degrades to a sentence** naming the Phase 5
 *      migration, not a 500.
 */

const db = vi.hoisted(() => ({
  invoice: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  tutor: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  // Mark paid (offline): the family, then its recorded payments.
  familyMember: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
}));

const h = vi.hoisted(() => ({ requireCapability: vi.fn(), can: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  can: h.can,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/invoices",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const ListPage = (await import("../page")).default;
const DetailPage = (await import("../[id]/page")).default;

async function renderList(query: Record<string, string> = {}): Promise<string> {
  const element = await ListPage({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

async function renderDetail(id = "inv-1"): Promise<string> {
  const element = await DetailPage({ params: Promise.resolve({ id }) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    number: "INV-2026-000123",
    kind: "package",
    status: "issued",
    amount: new Prisma.Decimal("2500.10"),
    tax: new Prisma.Decimal("450.02"),
    currency: "INR",
    issuedAt: new Date("2026-11-01T06:00:00Z"),
    dueAt: new Date("2026-11-15T06:00:00Z"),
    paidAt: null,
    notes: "November block",
    student: { id: "student-1", firstName: "Priya", lastName: "Shah", username: "priya" },
    tutor: { id: "tutor-1", displayName: "Ajay Vatsyayan" },
    package: { id: "pkg-1", subject: "Physics HL", sessionsTotal: 10 },
    payment: { id: "pay-1", orderId: "order_abc123" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me" });
  h.can.mockResolvedValue(true);
  db.invoice.findMany.mockResolvedValue([invoice()]);
  db.invoice.count.mockResolvedValue(1);
  db.invoice.findUnique.mockResolvedValue(invoice());
  db.user.findMany.mockResolvedValue([
    { id: "student-1", firstName: "Priya", lastName: "Shah", username: "priya" },
  ]);
  db.tutor.findMany.mockResolvedValue([{ id: "tutor-1", displayName: "Ajay Vatsyayan" }]);
  db.tuitionPackage.findMany.mockResolvedValue([
    {
      id: "pkg-1",
      subject: "Physics HL",
      sessionsTotal: 10,
      student: { firstName: "Priya", lastName: "Shah", username: "priya" },
    },
  ]);
  db.familyMember.findMany.mockResolvedValue([]);
  db.payment.findMany.mockResolvedValue([]);
});

describe("the invoice list", () => {
  it("gates on money.view", async () => {
    await renderList();
    expect(h.requireCapability).toHaveBeenCalledWith("money.view");
  });

  it("shows the number, the net, the tax and an exact total", async () => {
    const html = await renderList();
    expect(html).toContain("INV-2026-000123");
    expect(html).toContain("2,500.10");
    expect(html).toContain("450.02");
    // 2,500.10 + 450.02 = 2,950.12 by hand.
    expect(html).toContain("2,950.12");
  });

  it("marks an issued invoice past its due date as overdue", async () => {
    db.invoice.findMany.mockResolvedValue([invoice({ dueAt: new Date("2020-01-01T00:00:00Z") })]);
    const html = await renderList();
    expect(html).toContain("overdue");
  });

  it("filters by status, and ignores a status the URL invented", async () => {
    await renderList({ status: "draft" });
    expect(db.invoice.findMany.mock.calls.at(-1)![0].where).toEqual({ status: "draft" });

    vi.clearAllMocks();
    h.requireCapability.mockResolvedValue({ staffId: "me" });
    h.can.mockResolvedValue(false);
    db.invoice.findMany.mockResolvedValue([invoice()]);
    db.invoice.count.mockResolvedValue(1);
    await renderList({ status: "deleted" });
    expect(db.invoice.findMany.mock.calls.at(-1)![0].where).toEqual({});
  });

  it("gives a read-only viewer no issue or void control", async () => {
    h.can.mockResolvedValue(false);
    const html = await renderList();
    // The whole Actions column is gone — absent, not disabled. A disabled
    // button still posts when the markup is replayed, and the action would
    // then refuse with a 404 the viewer cannot interpret.
    expect(html).not.toContain('data-label="Actions"');
    expect(html).not.toContain(">Actions<");
    expect(html).not.toContain("Raise an invoice");
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("degrades to a sentence naming the migration when the table is missing", async () => {
    db.invoice.findMany.mockRejectedValue(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );
    const html = await renderList();
    expect(html).toContain("Apply the Phase 5 migration");
  });
});

describe("the printable invoice", () => {
  it("prints the sheet and hides the console chrome", async () => {
    const html = await renderDetail();
    expect(html).toContain("invoice-sheet");
    // Without these rules "Save as PDF" produces a screenshot of an admin
    // panel rather than an invoice.
    expect(html).toContain("@media print");
    expect(html).toContain("invoice-noprint");
    expect(html).toContain("Print / Save as PDF");
  });

  it("reads as an invoice: who, what, when and how much", async () => {
    const html = await renderDetail();
    expect(html).toContain("INV-2026-000123");
    expect(html).toContain("Priya Shah");
    expect(html).toContain("10 sessions");
    expect(html).toContain("Physics HL");
    expect(html).toContain("2,950.12");
    // An absolute date, not "3 days ago": this is a document somebody files.
    expect(html).toContain("1 Nov 2026");
    expect(html).toContain("order_abc123");
  });

  it("says a voided invoice is void and keeps its number", async () => {
    db.invoice.findUnique.mockResolvedValue(invoice({ status: "void" }));
    const html = await renderDetail();
    expect(html).toContain("VOID");
    expect(html).toContain("the sequence has no gaps");
  });

  it("404s on an id that does not exist", async () => {
    db.invoice.findUnique.mockResolvedValue(null);
    await expect(renderDetail("nope")).rejects.toThrow("notFound");
  });

  it("degrades rather than 500s when the table is missing", async () => {
    db.invoice.findUnique.mockRejectedValue(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );
    const html = await renderDetail();
    expect(html).toContain("Apply the Phase 5 migration");
  });
});

describe("marking an invoice paid offline", () => {
  // A tuition invoice: a package one is settled by its package sale instead.
  const tuition = (overrides: Record<string, unknown> = {}) => invoice({ kind: "tuition", package: null, ...overrides });
  beforeEach(() => {
    db.invoice.findUnique.mockResolvedValue(tuition());
  });

  it("offers the family's recorded payments for exactly the total", async () => {
    db.payment.findMany.mockResolvedValue([
      {
        id: "pay-9",
        orderId: "manual-abc",
        customerName: "Priya Shah",
        paymentMethod: "bank_transfer",
        bankReference: "UTR123",
        paidAt: new Date("2026-11-03T06:00:00Z"),
      },
    ]);
    const html = await renderDetail();

    expect(html).toContain("Mark paid (offline)");
    expect(html).toContain("Priya Shah · Bank Transfer · UTR123 · 3 Nov 2026");
    const where = db.payment.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ status: "paid", currency: "INR", amount: "2950.12" });
  });

  it("says to record the payment first when none fits", async () => {
    const html = await renderDetail();
    expect(html).toContain("Record it on Payments first");
    expect(html).not.toContain("Mark paid (offline)");
  });

  it("gives a read-only viewer no way to mark it paid", async () => {
    h.can.mockResolvedValue(false);
    const html = await renderDetail();
    expect(html).not.toContain("Mark paid (offline)");
    expect(html).not.toContain("Record it on Payments first");
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("offers nothing on an invoice that is not issued", async () => {
    db.invoice.findUnique.mockResolvedValue(tuition({ status: "paid", paidAt: new Date("2026-11-03T06:00:00Z") }));
    const html = await renderDetail();
    expect(html).not.toContain("Mark paid (offline)");
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("settles a package invoice by its package sale, never by a recorded payment", async () => {
    // A recorded payment booked the cash and the tutor's share again on top of the sale.
    db.invoice.findUnique.mockResolvedValue(invoice({ tax: new Prisma.Decimal("0") }));
    const html = await renderDetail();

    expect(html).toContain("Mark paid: settled by the package sale");
    expect(html).not.toContain("Mark paid (offline)");
    expect(html).not.toContain("Record it on Payments first");
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("says what to do with a package invoice that names no package", async () => {
    db.invoice.findUnique.mockResolvedValue(invoice({ package: null }));
    const html = await renderDetail();

    expect(html).toContain("this one names no package. Void it and raise it again with its package chosen.");
    expect(html).not.toContain("Mark paid: settled by the package sale");
    expect(html).not.toContain("Record it on Payments first");
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });
});
