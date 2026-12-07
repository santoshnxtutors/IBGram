import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The reconciliation desk, RENDERED.
 *
 * A typecheck proves the page compiles; it proves nothing about whether it
 * draws. Two pages shipped broken earlier in this rebuild and both were found
 * by a human looking at a screen, so the page is rendered here and asserted on
 * its markup.
 *
 * Four properties no other test reaches:
 *
 *   1. **Both sides of a mismatch are on screen.** `SettlementRecord` stores
 *      one amount — the gateway's — so a queue row that shows only that number
 *      cannot be acted on. Our figure is read back and printed beside it.
 *   2. **Every column declares a width.** The Ledger emits a `<colgroup>` only
 *      when all of them do; a partial budget crushes columns to zero width and
 *      wraps button text one letter per line. That shipped once.
 *   3. **Resolving is absent, not disabled,** for somebody without
 *      `money.approve`. A disabled control would pass a visual check.
 *   4. **A missing table degrades to a sentence,** not a 500 — the Phase 5
 *      migration has not run everywhere.
 */

const h = vi.hoisted(() => ({
  groupBy: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  paymentFindMany: vi.fn(),
  can: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    settlementRecord: {
      groupBy: h.groupBy,
      count: h.count,
      findFirst: h.findFirst,
      findMany: h.findMany,
    },
    payment: { findMany: h.paymentFindMany },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1" })),
  can: h.can,
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

/** `renderToString` mounts no app router, so any client island that reads one throws. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/reconciliation",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
}));

const Page = (await import("../page")).default;

async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  // React writes `<!-- -->` between adjacent text children.
  return renderToString(element).replace(/<!-- -->/g, "");
}

const MISMATCH = {
  id: "rec-1",
  settlementRef: "setl_PA1",
  gatewayPaymentId: "pay_A1",
  orderId: "order_A1",
  amount: "12000.00",
  currency: "INR",
  settledAt: new Date("2026-11-09T06:00:00Z"),
  matchStatus: "amount_mismatch",
  resolvedAt: null,
  resolution: null,
  importedAt: new Date("2026-11-10T06:00:00Z"),
  resolvedBy: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.can.mockResolvedValue(true);
  h.groupBy.mockResolvedValue([
    { matchStatus: "amount_mismatch", _count: { _all: 1 } },
    { matchStatus: "missing_locally", _count: { _all: 2 } },
  ]);
  h.count.mockResolvedValue(1);
  h.findFirst.mockResolvedValue({ importedAt: new Date("2026-11-10T06:00:00Z") });
  h.findMany.mockResolvedValue([MISMATCH]);
  h.paymentFindMany.mockResolvedValue([
    {
      orderId: "order_A1",
      gatewayPaymentId: "pay_A1",
      amount: "11000.00",
      currency: "INR",
      customerEmail: "priya@example.com",
    },
  ]);
});

describe("the mismatch queue", () => {
  it("shows what the gateway settled beside what we recorded", async () => {
    const html = await render();
    expect(html).toContain("12,000.00");
    expect(html).toContain("11,000.00");
    expect(html).toContain("Amounts disagree");
    expect(html).toContain("pay_A1");
  });

  it("counts the open queue by direction", async () => {
    const html = await render();
    expect(html).toContain("Open mismatches");
    // 1 amount_mismatch + 2 missing_locally = 3 open.
    expect(html).toMatch(/Open mismatches<\/p>[\s\S]{0,120}>3</);
  });

  it("budgets every column, so the table can lay itself out", async () => {
    const html = await render();
    expect(html).toContain("<colgroup");
  });

  it("offers a resolution with money.approve", async () => {
    const html = await render();
    expect(html).toContain("Resolve as…");
  });

  it("offers nothing to resolve with without it", async () => {
    h.can.mockResolvedValue(false);
    const html = await render();
    expect(html).not.toContain("Resolve as…");
    expect(html).toContain("Needs approval rights");
  });

  it("prints a resolution, its reason and who wrote it", async () => {
    h.findMany.mockResolvedValue([
      {
        ...MISMATCH,
        resolvedAt: new Date("2026-11-10T07:00:00Z"),
        resolution: "gateway_deduction: Razorpay held 50p, ticket FIN-221.",
        resolvedBy: { user: { username: "asha" } },
      },
    ]);
    const html = await render({ show: "resolved" });
    expect(html).toContain("A gateway deduction, not a shortfall");
    expect(html).toContain("ticket FIN-221.");
    expect(html).toContain("asha");
  });

  it("says so plainly when the queue is empty", async () => {
    h.findMany.mockResolvedValue([]);
    h.count.mockResolvedValue(0);
    h.groupBy.mockResolvedValue([]);
    const html = await render();
    expect(html).toContain("The mismatch queue is empty");
  });

  it("degrades to a sentence when the Phase 5 tables are missing", async () => {
    h.groupBy.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render();
    expect(html).toContain("Phase 5 migration");
    // And the import box is not offered against tables that do not exist.
    expect(html).not.toContain("Reconcile</button>");
  });
});
