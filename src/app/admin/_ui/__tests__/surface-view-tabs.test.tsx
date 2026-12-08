import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Gap 18: saved views above the people, sessions, payments and families
 * tables. `SurfaceViewTabs` builds every tab from stored filters on the server;
 * the list loaders have to apply a view's filter on top of their own defaults.
 * (Payments is asserted through its page in payments/__tests__/payments-page.)
 */

const mocks = vi.hoisted(() => ({
  listViews: vi.fn(),
  staffId: "staff-1",
  findMany: vi.fn<(args: { where: unknown }) => Promise<unknown[]>>(async () => []),
  familyFindMany: vi.fn(async () => [] as unknown[]),
  familyCount: vi.fn(async () => 0),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: { findMany: mocks.findMany },
    family: { findMany: mocks.familyFindMany, count: mocks.familyCount },
  },
  default: {},
}));
vi.mock("@/lib/mail", () => ({ emailLayout: (heading: string) => heading }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("../../_lib/access", () => ({
  getStaffContext: async () => ({ staffId: mocks.staffId }),
  requireCapability: async () => ({ staffId: mocks.staffId }),
  requireConfirmed: vi.fn(),
}));
vi.mock("../../_lib/saved-views", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../_lib/saved-views")>()),
  listViews: mocks.listViews,
}));
vi.mock("../../_lib/saved-view-actions", () => ({
  deleteViewAction: vi.fn(),
  duplicateViewAction: vi.fn(),
  renameViewAction: vi.fn(),
  saveViewAction: vi.fn(),
  setViewPinnedAction: vi.fn(),
  setViewSharedAction: vi.fn(),
  updateViewAction: vi.fn(),
}));

import { listFamilies } from "../../_lib/families";
import { listStaff } from "../../_lib/staff";
import { viewHref, type SavedView } from "../../_lib/saved-views";
import { getSurface } from "../../_lib/surfaces";
import { parseFilters, serialiseFilters, toPrismaWhere, validateFilters } from "../ledger-filters";
import { SurfaceViewTabs } from "../SurfaceViewTabs";

const OWNERS = [{ key: "level", op: "is" as const, value: "owner" }];

function view(overrides: Partial<SavedView>): SavedView {
  return {
    id: "view-1",
    staffId: "staff-1",
    surface: "people",
    name: "Owners",
    filters: OWNERS,
    columns: [],
    sort: null,
    density: "cozy",
    shared: false,
    pinned: false,
    workOrder: false,
    position: 0,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    mine: true,
    ownerLabel: null,
    ...overrides,
  };
}

async function renderTabs(activeViewId: string | null = null) {
  render(
    await SurfaceViewTabs({
      surface: "people",
      surfacePath: "/admin/people",
      allLabel: "Everyone",
      activeViewId,
      filters: serialiseFilters(OWNERS),
      sort: [],
    }),
  );
  return screen.getByRole("tablist", { name: "Saved views for people" });
}

beforeEach(() => {
  mocks.listViews.mockReset();
  mocks.findMany.mockClear();
  mocks.staffId = "staff-1";
});

describe("SurfaceViewTabs", () => {
  it("links each stored view to the table with its own filters", async () => {
    const owners = view({});
    const shared = view({ id: "view-2", name: "Paused", filters: [{ key: "status", op: "is", value: "paused" }], shared: true, mine: false, ownerLabel: "Asha" });
    mocks.listViews.mockResolvedValue([owners, shared]);

    const strip = await renderTabs("view-1");

    expect(mocks.listViews).toHaveBeenCalledWith({ surface: "people" });
    expect(within(strip).getByRole("tab", { name: "Everyone" }).getAttribute("href")).toBe("/admin/people");
    const ownersTab = within(strip).getByRole("tab", { name: /Owners/ });
    expect(ownersTab.getAttribute("href")).toBe(viewHref("/admin/people", owners));
    expect(ownersTab.getAttribute("aria-selected")).toBe("true");
    expect(within(strip).getByRole("tab", { name: /Paused/ }).getAttribute("href")).toBe(viewHref("/admin/people", shared));
    // Your own active view can be updated in place; anyone with a staff row can save.
    expect(screen.getByRole("button", { name: "Update this view" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save current view/ })).toBeTruthy();
  });

  // Payments: the bare path shows paid only, so "All" has to say otherwise.
  it("points the unfiltered tab at allHref when one is given", async () => {
    mocks.listViews.mockResolvedValue([]);

    render(
      await SurfaceViewTabs({
        surface: "payments",
        surfacePath: "/admin/payments",
        allLabel: "All payments",
        allHref: "/admin/payments/?status=all",
        activeViewId: null,
        filters: null,
        sort: [],
      }),
    );

    // The test's next/link may drop the slash before the query.
    expect(screen.getByRole("tab", { name: "All payments" }).getAttribute("href")).toMatch(/\/admin\/payments\/?\?status=all$/);
  });

  it("degrades to the unfiltered tab when views cannot load", async () => {
    mocks.listViews.mockRejectedValue(new Error("relation does not exist"));

    const strip = await renderTabs();

    expect(within(strip).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Everyone"]);
  });

  it("does not offer saving to the env cutover owner, who has no staff row", async () => {
    mocks.listViews.mockResolvedValue([]);
    mocks.staffId = "env:owner";

    await renderTabs();

    expect(screen.queryByRole("button", { name: /Save current view/ })).toBeNull();
  });
});

describe("listStaff with a people-surface filter", () => {
  const fields = getSurface("people")?.filterFields ?? [];

  it("keeps the offboarded exclusion underneath the view's filter", async () => {
    const where = toPrismaWhere(validateFilters(parseFilters(serialiseFilters(OWNERS)), fields), fields);
    await listStaff({ where });

    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [{ status: { not: "offboarded" } }, where] } }),
    );
  });

  it("drops the exclusion only when asked, and leaves the default alone", async () => {
    await listStaff({ includeOffboarded: true, where: { status: "offboarded" } });
    await listStaff();

    expect(mocks.findMany.mock.calls.map(([args]) => args.where)).toEqual([
      { AND: [{}, { status: "offboarded" }] },
      { status: { not: "offboarded" } },
    ]);
  });
});

describe("listFamilies with a families-surface filter", () => {
  const fields = getSurface("families")?.filterFields ?? [];

  it("ANDs the view's filter with the name search, on the rows and the count alike", async () => {
    const where = toPrismaWhere(parseFilters("primaryContactId:empty"), fields);
    await listFamilies({ search: "menon", where });

    const expected = { AND: [{ name: { contains: "menon", mode: "insensitive" } }, where] };
    expect(mocks.familyFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expected }));
    expect(mocks.familyCount).toHaveBeenCalledWith({ where: expected });
    expect(where).toEqual({ AND: [{ OR: [{ primaryContactId: "" }, { primaryContactId: null }] }] });
  });

  it("leaves the unfiltered query exactly as it was", async () => {
    await listFamilies({ search: "menon" });
    expect(mocks.familyCount).toHaveBeenLastCalledWith({ where: { name: { contains: "menon", mode: "insensitive" } } });
  });
});
