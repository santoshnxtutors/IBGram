import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The parent home lists a child's invoices with the same status words as the
 * child's Payments page. A voided invoice was cancelled and nothing was paid
 * back, so it must not read "Refunded" there either.
 *
 * Every read is mocked; the page and the shared invoice row render for real.
 */
const h = vi.hoisted(() => ({ user: vi.fn(), portal: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/parent/",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.user }));
vi.mock("@/lib/parent/portal", () => ({ loadParentPortal: h.portal }));
vi.mock("@/app/(dashboard)/parent/_lib/parent-threads", () => ({ parentDesk: async () => ({ state: "not-shared" }) }));
vi.mock("@/app/(dashboard)/parent/_components/ParentThreads", () => ({ ParentThreads: () => null }));
vi.mock("@/app/(dashboard)/studio/parent-actions", () => ({ sitInAsParentAction: vi.fn() }));

const ParentPage = (await import("@/app/(dashboard)/parent/page")).default;

const CHILD = { studentId: "stu_1", name: "Aarav Mehta", email: "aarav@example.com", allowed: ["classes", "attendance", "money"] };

/** The parent home for one child whose money holds `invoice`, as `loadStudentMoney` shapes it. */
async function parentHome(invoice: Record<string, unknown>, outstanding = 0): Promise<string> {
  h.user.mockResolvedValue({ id: "par_1", email: "priya.parent@example.com", firstName: "Priya", lastName: "Mehta" });
  h.portal.mockResolvedValue({
    state: "ready",
    now: Date.UTC(2026, 2, 15, 9, 30),
    children: [CHILD],
    child: CHILD,
    allowed: CHILD.allowed,
    upcoming: null,
    notes: null,
    attendance: null,
    classesMigrated: true,
    threads: null,
    money: {
      migrated: true,
      packages: [],
      payments: [],
      invoices: [
        {
          id: "inv_1",
          number: "INV-2026-000041",
          kind: "tuition",
          packageId: null,
          amount: "1200.00",
          tax: "0.00",
          total: "1200.00",
          currency: "INR",
          status: "void",
          issuedAt: new Date("2026-03-01T06:00:00Z"),
          dueAt: null,
          paidAt: null,
          tutorName: "Priya R",
          ...invoice,
        },
      ],
      sessionsLeft: 0,
      outstanding,
    },
  });

  return renderToStaticMarkup(await ParentPage({ searchParams: Promise.resolve({}) }));
}

describe("the parent home's invoice list", () => {
  it("calls a voided invoice Cancelled, not Refunded", async () => {
    const html = await parentHome({});

    expect(html).toContain("INV-2026-000041");
    expect(html).toContain("Cancelled");
    expect(html).not.toContain("Refunded");
  });

  it("shows an invoice at its total with tax, the figure a parent transfers", async () => {
    // It sits right above "1 unpaid — pay from …", so the net figure here is
    // the one a parent would copy into a bank transfer and fall short by.
    const html = await parentHome({ status: "issued", amount: "1000.00", tax: "180.00", total: "1180.00" }, 1);

    expect(html).toContain("₹1,180.00");
    expect(html).not.toContain("₹1,000.00");
  });
});
