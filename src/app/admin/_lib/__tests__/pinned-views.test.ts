import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pinned views on the rail: a view on a list `countMatching` cannot query gets
 * no badge, not the "0" countMatching answers for such a list.
 */

const h = vi.hoisted(() => ({ findMany: vi.fn(), countMatching: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { savedView: { findMany: h.findMany } } }));
vi.mock("../access", () => ({ getStaffContext: vi.fn(), isMissingTableError: () => false }));
vi.mock("../audit", () => ({ mutate: vi.fn() }));
vi.mock("../surface-query", () => ({
  countMatching: h.countMatching,
  isQueryableSurface: (key: string) => key === "leads" || key === "tutors",
}));

const { pinnedRailViews } = await import("../pinned-views");
type Ctx = Parameters<typeof pinnedRailViews>[0];

const ctx = {
  staffId: "staff-1",
  capabilities: new Set(["leads.view", "people.view"]),
} as unknown as Ctx;

function view(id: string, surface: string) {
  return { id, surface, name: id, filters: [], columns: [], sort: null, density: "cozy" };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.countMatching.mockResolvedValue(12);
});

describe("pinnedRailViews", () => {
  it("counts a queryable list and leaves a non-queryable one without a count", async () => {
    h.findMany.mockResolvedValue([view("open-leads", "leads"), view("big-families", "families")]);
    const views = await pinnedRailViews(ctx);
    expect(views.map((v) => [v.id, v.count])).toEqual([
      ["open-leads", 12],
      ["big-families", null],
    ]);
    expect(h.countMatching).toHaveBeenCalledTimes(1);
    expect(h.countMatching).toHaveBeenCalledWith("leads", null, ctx);
  });

  it("drops the badge, not the view, when a count fails", async () => {
    h.findMany.mockResolvedValue([view("open-leads", "leads")]);
    h.countMatching.mockRejectedValue(new Error("timeout"));
    expect((await pinnedRailViews(ctx)).map((v) => v.count)).toEqual([null]);
  });
});
