import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The funnel, broken down BY OWNER.
 *
 * The other four breakdowns group by a plain column on `Lead`. `ownerId` is a
 * relation, so `groupBy` can only return ids and the names have to be resolved
 * in a second query — which is the whole reason this breakdown is worth a test
 * of its own. Three things can go wrong and only one of them is cosmetic:
 *
 *   1. **Ids reach the page.** A funnel report full of cuids is unreadable.
 *   2. **Unowned leads get dropped.** "Hide the nulls" is the obvious way to
 *      write this, and it silently breaks the reconciliation that the phase's
 *      completion criterion rests on.
 *   3. **Two owners merge.** Keying rows by name rather than by id collapses
 *      two colleagues who share a display name, and under-reports both.
 *
 * Lives under demand/__tests__ rather than funnel/__tests__ because the funnel
 * page and the demand desk were handed over as one stream; move it if a
 * funnel-owned test directory appears.
 */

const h = vi.hoisted(() => ({
  groupBy: vi.fn(),
  count: vi.fn(),
  staffFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    lead: { groupBy: h.groupBy, count: h.count },
    staffMember: { findMany: h.staffFindMany },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "viewer-1", scopes: [] })),
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/** The Ledger's sort headers are client components that call `useRouter`. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/funnel",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../../funnel/page")).default;

async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

/**
 * Ten leads: four Asha's (three won, one new), two of vik's (both lost), four
 * nobody's (all new). Every number asserted below was worked out from this
 * fixture by hand, not recomputed.
 */
const BY_STAGE = [
  { stage: "new", _count: { _all: 5 }, _sum: { value: null } },
  { stage: "won", _count: { _all: 3 }, _sum: { value: null } },
  { stage: "lost", _count: { _all: 2 }, _sum: { value: null } },
];

const BY_OWNER = [
  { ownerId: "staff-1", stage: "won", _count: { _all: 3 } },
  { ownerId: "staff-1", stage: "new", _count: { _all: 1 } },
  { ownerId: "staff-2", stage: "lost", _count: { _all: 2 } },
  { ownerId: null, stage: "new", _count: { _all: 4 } },
];

const STAFF = [
  { id: "staff-1", user: { username: "asha", firstName: "Asha", lastName: "R" } },
  { id: "staff-2", user: { username: "vik", firstName: null, lastName: null } },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.groupBy.mockImplementation(async (args: { by: string[] }) =>
    args.by.length === 1 ? BY_STAGE : BY_OWNER,
  );
  h.count.mockResolvedValue(10);
  h.staffFindMany.mockResolvedValue(STAFF);
});

describe("grouping the funnel by owner", () => {
  it("groups on the owner column when asked", async () => {
    await render({ by: "ownerId" });
    expect(h.groupBy.mock.calls[1]![0].by).toEqual(["ownerId", "stage"]);
  });

  it("shows names, never the ids groupBy actually returned", async () => {
    const html = await render({ by: "ownerId" });
    expect(html).toContain("Asha R");
    // No first or last name on the record: the username is the fallback the
    // demand desk uses, so the two pages name the same person the same way.
    expect(html).toContain("vik");
    expect(html).not.toContain("staff-1");
    expect(html).not.toContain("staff-2");
  });

  it("resolves only the ids that were grouped, and never a secret column", async () => {
    await render({ by: "ownerId" });
    expect(h.staffFindMany).toHaveBeenCalledTimes(1);
    expect(h.staffFindMany.mock.calls[0]![0].where.id.in).toEqual(["staff-1", "staff-2"]);
    const select = JSON.stringify(h.staffFindMany.mock.calls[0]![0].select);
    expect(select).not.toMatch(/passwordHash|secret|token/i);
  });

  it("counts unowned leads as a group, and still reconciles to the ledger", async () => {
    const html = await render({ by: "ownerId" });
    expect(html).toContain("Unassigned");
    // 4 + 2 + 4 = 10, which is what `lead.count()` returned. The warning is
    // the thing that would appear if the nulls had been dropped.
    expect(html).not.toContain("do not plan against these numbers");
  });

  it("reports each owner's conversion from its own total", async () => {
    const html = await render({ by: "ownerId" });
    // Asha: 3 paid of 4 -> 75%. vik: 0 of 2, and the funnel prints a rate
    // below 10% to one decimal place -> 0.0%.
    expect(html).toContain("75%");
    expect(html).toContain("0.0%");
  });

  it("keeps an id whose staff row has gone, rather than merging two of them", async () => {
    h.groupBy.mockImplementation(async (args: { by: string[] }) =>
      args.by.length === 1
        ? [
            { stage: "new", _count: { _all: 2 }, _sum: { value: null } },
            { stage: "won", _count: { _all: 1 }, _sum: { value: null } },
          ]
        : [
            { ownerId: "ghost-1", stage: "new", _count: { _all: 1 } },
            { ownerId: "ghost-2", stage: "new", _count: { _all: 1 } },
            { ownerId: "ghost-2", stage: "won", _count: { _all: 1 } },
          ],
    );
    h.count.mockResolvedValue(3);
    h.staffFindMany.mockResolvedValue([]);

    const html = await render({ by: "ownerId" });

    // Two unresolvable owners stay two rows. Collapsing them into one
    // "Unknown" bucket would show somebody else's leads under your name.
    expect(html).toContain("ghost-1");
    expect(html).toContain("ghost-2");
    expect(html).not.toContain("do not plan against these numbers");
  });

  it("still renders the breakdown when the staff table cannot be read", async () => {
    h.staffFindMany.mockRejectedValue(new Error("relation does not exist"));
    const html = await render({ by: "ownerId" });
    // Ids as labels is ugly. A 500, or a funnel that stops reconciling, is
    // worse — and reconciling is this page's completion criterion.
    expect(html).toContain("Unassigned");
    expect(html).not.toContain("do not plan against these numbers");
    expect(html).not.toContain("undefined");
  });

  it("asks for no names at all for the other breakdowns", async () => {
    h.groupBy.mockImplementation(async (args: { by: string[] }) =>
      args.by.length === 1
        ? BY_STAGE
        : [
            { city: "Gurgaon", stage: "won", _count: { _all: 3 } },
            { city: null, stage: "new", _count: { _all: 7 } },
          ],
    );
    const html = await render();
    expect(h.groupBy.mock.calls[1]![0].by).toEqual(["city", "stage"]);
    expect(h.staffFindMany).not.toHaveBeenCalled();
    // The null facet's wording differs by breakdown: a city nobody recorded is
    // not an "unassigned" city.
    expect(html).toContain("Not recorded");
  });

  it("falls back to city for a grouping key the page never published", async () => {
    await render({ by: "passwordHash" });
    expect(h.groupBy.mock.calls[1]![0].by).toEqual(["city", "stage"]);
  });
});

describe("the funnel follows the viewer's reach", () => {
  it("counts only the leads an 'own' viewer can see, and sums no money", async () => {
    const { requireCapability } = await import("@/app/admin/_lib/access");
    vi.mocked(requireCapability).mockResolvedValueOnce({
      staffId: "viewer-1",
      scopes: [],
      reach: { mode: "own", staffIds: ["viewer-1"], teamIds: [] },
    } as never);

    await render({ by: "ownerId" });

    const own = { ownerId: { in: ["viewer-1"] } };
    // No `_sum: { value }`: the page shows counts, never an amount.
    expect(h.groupBy.mock.calls[0]![0]).toEqual({ by: ["stage"], where: own, _count: { _all: true } });
    expect(h.groupBy.mock.calls[1]![0].where).toEqual(own);
    // The reconciliation total is the same reach's ledger, or it never agrees.
    expect(h.count.mock.calls[0]![0]).toEqual({ where: own });
  });
});
