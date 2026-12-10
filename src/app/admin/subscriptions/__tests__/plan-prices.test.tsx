import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * What a tutor pays for Teacher Pro is a price, so finance (`money.rates`),
 * not plan admin (`tutors.plan`). Without it the column is not read and the
 * "Charged" column is not drawn at all. The fake answers like Prisma: a column
 * the select left out is not on the row.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  subscriptions: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutorSubscription: {
      findMany: h.subscriptions,
      count: vi.fn(async () => 1),
      groupBy: vi.fn(async () => [{ source: "paid", _count: { _all: 1 } }]),
    },
    tutor: { findMany: vi.fn(async () => [{ id: "t-1", displayName: "Asha Rao" }]) },
    staffMember: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ capabilities: h.held })),
  isMissingTableError: () => false,
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/app/admin/subscriptions/SubscriptionsDesk", () => ({ GrantPanel: () => null, PlanActions: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/subscriptions",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: SubscriptionsPage } = await import("../page");

async function render(): Promise<string> {
  const element = await SubscriptionsPage({ searchParams: Promise.resolve({}) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  h.held = new Set(["tutors.plan"]);
  h.subscriptions.mockReset().mockImplementation(async (args: { select: Record<string, unknown> }) => [
    {
      tutorId: "t-1",
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date("2027-05-01T00:00:00Z"),
      cancelAtPeriodEnd: false,
      cancelReason: null,
      ...(args.select.priceAmount ? { priceAmount: "7654", currency: "INR" } : {}),
      interval: "half",
      earnedForMonth: null,
      grantedById: null,
      grantNote: null,
      externalRef: null,
      updatedAt: new Date("2026-11-01T00:00:00Z"),
      tutor: { displayName: "Asha Rao" },
    },
  ]);
});

describe("Teacher Pro prices", () => {
  it("are not read or drawn without money.rates", async () => {
    const html = await render();

    expect(h.subscriptions.mock.calls[0]![0].select).toMatchObject({ priceAmount: false, currency: false });
    expect(html).toContain("Asha Rao");
    expect(html).not.toContain("Charged");
    expect(html).not.toContain("7,654");
  });

  it("are read and drawn with money.rates", async () => {
    h.held.add("money.rates");

    const html = await render();

    expect(h.subscriptions.mock.calls[0]![0].select).toMatchObject({ priceAmount: true, currency: true });
    expect(html).toContain("Charged");
    expect(html).toContain("7,654");
  });
});
