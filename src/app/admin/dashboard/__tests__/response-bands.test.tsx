import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The home page's response bands count only the leads the viewer can see. An
 * "own" executive's bands are their own enquiries, not the whole floor's, so
 * every one of the five counts carries the same reach as the desk it links to.
 */

const h = vi.hoisted(() => ({
  count: vi.fn(),
  viewer: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/db", () => ({ prisma: { lead: { count: h.count } } }));
vi.mock("@/app/admin/_lib/access", () => ({
  getStaffContext: vi.fn(async () => h.viewer),
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const { ResponseBands } = await import("../ResponseBands");

const NOW = new Date("2026-12-09T10:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  h.count.mockResolvedValue(3);
  h.viewer = { staffId: "me", scopes: [], capabilities: new Set(["leads.view"]) };
});

describe("response bands", () => {
  it("count only an 'own' viewer's leads, in every band", async () => {
    h.viewer = { ...h.viewer, reach: { mode: "own", staffIds: ["me"], teamIds: [] } };

    const element = await ResponseBands({ now: NOW });

    expect(renderToString(element!)).toContain("How fast demand is answered");
    expect(h.count).toHaveBeenCalledTimes(5);
    for (const [args] of h.count.mock.calls) expect(args.where.AND[1]).toEqual({ ownerId: { in: ["me"] } });
  });

  it("count every lead for someone who sees all records", async () => {
    await ResponseBands({ now: NOW });
    expect(h.count.mock.calls[0]![0].where).toEqual({
      firstResponseAt: { not: null },
      slaBreachedAt: null,
      slaDueAt: { not: null },
    });
  });

  it("draw nothing and ask nothing without leads.view", async () => {
    h.viewer = { ...h.viewer, capabilities: new Set() };
    expect(await ResponseBands({ now: NOW })).toBeNull();
    expect(h.count).not.toHaveBeenCalled();
  });
});
