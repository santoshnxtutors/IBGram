import { Prisma } from "@prisma/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The packages screen, RENDERED.
 *
 * A typecheck proves the page compiles and proves nothing about whether it
 * draws. Two pages shipped broken earlier in this rebuild — one throwing on
 * every open, one fetching a backend that no longer existed — and both were
 * found by a human looking at a screen rather than by a test.
 *
 * Four properties no other test reaches:
 *
 *   1. **The low-balance alert is visible without reading a number.** The spec
 *      asks for an alert at two sessions; a count buried in a cell is not one.
 *   2. **Money is printed through the Decimal formatter.** 2,500.10 x 7 is
 *      17,500.70, and a float would print 17,500.699999999997.
 *   3. **A viewer without `payments.record` gets no write controls at all** —
 *      absent, not disabled. A disabled button still posts if the markup is
 *      replayed.
 *   4. **A missing table degrades to a sentence** naming the Phase 5
 *      migration, not a 500.
 */

const db = vi.hoisted(() => ({
  tuitionPackage: { findMany: vi.fn(), count: vi.fn() },
  user: { findMany: vi.fn() },
  tutor: { findMany: vi.fn() },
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

/**
 * `renderToString` mounts no app router, so every client component that calls
 * `useRouter` throws. Mocked at the router rather than component by component,
 * so a control added to the toolbar later does not fail here for a reason that
 * is not a bug.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/packages",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../page")).default;

/** React writes `<!-- -->` between adjacent text children. */
async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function pkg(overrides: Record<string, unknown> = {}) {
  return {
    id: "pkg-1",
    subject: "Physics HL",
    curriculum: "IB",
    sessionsTotal: 10,
    sessionsUsed: 3,
    ratePerSession: new Prisma.Decimal("2500.10"),
    currency: "INR",
    status: "active",
    startsAt: new Date("2026-09-01T00:00:00Z"),
    expiresAt: new Date("2027-06-30T00:00:00Z"),
    transferredToId: null,
    student: { id: "student-1", firstName: "Priya", lastName: "Shah", username: "priya" },
    tutor: { id: "tutor-1", displayName: "Ajay Vatsyayan" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me" });
  h.can.mockResolvedValue(true);
  db.tuitionPackage.findMany.mockResolvedValue([pkg()]);
  db.tuitionPackage.count.mockResolvedValue(1);
  db.user.findMany.mockResolvedValue([
    { id: "student-1", firstName: "Priya", lastName: "Shah", username: "priya" },
  ]);
  db.tutor.findMany.mockResolvedValue([{ id: "tutor-1", displayName: "Ajay Vatsyayan" }]);
});

describe("the packages screen", () => {
  it("gates on money.view before it queries anything", async () => {
    await render();
    expect(h.requireCapability).toHaveBeenCalledWith("money.view");
  });

  it("prints the balance and the untaught value as Decimals", async () => {
    const html = await render();
    expect(html).toContain("Priya Shah");
    expect(html).toContain("3 / 10");
    expect(html).toContain("7 left");
    // 2,500.10 x 7 = 17,500.70 by hand. A float product is
    // 17500.699999999997, which prints a paisa light at this scale and worse
    // at others.
    expect(html).toContain("17,500.70");
    expect(html).toContain("2,500.10");
    expect(html).toContain('data-label="Rate"');
  });

  it("flags a low balance on the row, not just in a count", async () => {
    // 8 of 10 used: two left, which is the spec's threshold.
    db.tuitionPackage.findMany.mockResolvedValue([pkg({ sessionsUsed: 8 })]);
    const html = await render();
    expect(html).toContain("2 left");
    expect(html).toContain("· low");
    // The row paints amber through the spine, so it is visible without
    // reading the number.
    expect(html).toContain("attention");
  });

  it("does not call an exhausted package low", async () => {
    db.tuitionPackage.findMany.mockResolvedValue([pkg({ sessionsUsed: 10, status: "exhausted" })]);
    const html = await render();
    expect(html).toContain("none left");
    expect(html).not.toContain("· low");
  });

  it("marks a package that is past its date and still active", async () => {
    db.tuitionPackage.findMany.mockResolvedValue([
      pkg({ expiresAt: new Date("2020-01-01T00:00:00Z") }),
    ]);
    const html = await render();
    expect(html).toContain("past its date");
  });

  it("gives a read-only viewer no write controls at all", async () => {
    h.can.mockResolvedValue(false);
    const html = await render();
    // Absent, not disabled: a disabled button still posts when the markup is
    // replayed, and the action would then refuse with a 404 the viewer cannot
    // interpret.
    expect(html).not.toContain("Record session");
    expect(html).not.toContain("Sell a package");
    expect(html).not.toContain("Run the expiry sweep");
    // And no pickers were queried for a screen that cannot write.
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("leaves the package price out for a money.view holder whose rates are blocked", async () => {
    h.can.mockImplementation(async (capability: string) => capability !== "money.rates");
    const { ratePerSession: _rate, ...unpriced } = pkg();
    db.tuitionPackage.findMany.mockResolvedValue([unpriced]);

    const html = await render({ sort: "ratePerSession" });
    const listing = db.tuitionPackage.findMany.mock.calls.at(-1)![0];

    expect(listing.select.ratePerSession).toBe(false);
    expect(JSON.stringify(listing.orderBy)).not.toContain("ratePerSession");
    expect(html).not.toContain("Not yet taught");
    expect(html).not.toContain('data-label="Rate"');
    // Selling a package sets its rate, so the form goes too.
    expect(html).not.toContain("Sell a package");
    expect(html).toContain("3 / 10");
  });

  it("offers the sweep with the number of rows it would touch", async () => {
    db.tuitionPackage.count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      where.expiresAt ? 4 : 1,
    );
    const html = await render();
    expect(html).toContain("4 packages past their expiry date");
  });

  it("degrades to a sentence naming the migration when the table is missing", async () => {
    db.tuitionPackage.findMany.mockRejectedValue(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );
    const html = await render();
    expect(html).toContain("Apply the Phase 5 migration");
    expect(html).toContain("Packages unavailable");
  });

  it("ignores a sort key the URL invented rather than ordering by it", async () => {
    await render({ sort: "passwordHash" });
    const orderBy = db.tuitionPackage.findMany.mock.calls.at(-1)![0].orderBy;
    expect(JSON.stringify(orderBy)).not.toContain("passwordHash");
  });

  it("filters to the low-balance rows by id when asked", async () => {
    db.tuitionPackage.findMany.mockResolvedValueOnce([
      { id: "pkg-low", sessionsTotal: 10, sessionsUsed: 9 },
      { id: "pkg-fine", sessionsTotal: 10, sessionsUsed: 1 },
    ]);
    await render({ low: "1" });
    const listing = db.tuitionPackage.findMany.mock.calls.at(-1)![0];
    expect(listing.where).toEqual({ id: { in: ["pkg-low"] } });
  });

  it("lands on the one package a low-balance alert names, and offers the way back", async () => {
    // The notification's href is `/admin/packages?focus=<id>`. Ignoring it put
    // the operator on the whole active book with the row to find by eye.
    const html = await render({ focus: "pkg-1" });
    expect(db.tuitionPackage.findMany.mock.calls.at(-1)![0].where).toEqual({ id: "pkg-1" });
    // "All" clears the focus rather than keeping them on a one-row list. The
    // sort and pager links keep it on purpose — sorting a focused view should
    // not throw the focus away.
    expect(html).toContain('href="/admin/packages">All</a>');
  });
});
