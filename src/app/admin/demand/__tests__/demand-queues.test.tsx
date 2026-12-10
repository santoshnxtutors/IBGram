import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Queues: saved views worked in work-order mode.
 *
 * The desk already had a "Next item" button. What it did not have was a queue
 * to press it inside: `nextLeadId()` looked at every open lead, so an operator
 * who had deliberately opened "Breached, Gurgaon" was handed something that
 * view does not contain. That is browsing a table with extra steps.
 *
 * Three properties, and the first is the one that matters:
 *
 *   1. **"Next" is scoped to the applied filter.** Asserted on the argument
 *      `nextLeadId` receives, because the alternative — asserting on which id
 *      comes back — would only be testing the mock.
 *   2. **The link keeps you in the queue.** It carries `view` and `f`, and
 *      drops `page`: the next item is picked from the whole queue, not from
 *      the slice on screen.
 *   3. **The count is the queue's, not the desk's.** "137 waiting" above four
 *      rows is the confusion work-order mode exists to remove.
 */

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  contactLeadFindMany: vi.fn(),
  staffFindMany: vi.fn(),
  savedViewFindMany: vi.fn(),
  teamMemberFindMany: vi.fn(),
  nextLeadId: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    lead: { findMany: h.findMany, count: h.count },
    contactLead: { findMany: h.contactLeadFindMany },
    tutor: { findMany: vi.fn(async () => []) },
    jobApplication: { findMany: vi.fn(async () => []) },
    demoRequest: { findMany: vi.fn(async () => []) },
    staffMember: { findMany: h.staffFindMany },
    savedView: { findMany: h.savedViewFindMany },
    teamMember: { findMany: h.teamMemberFindMany },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  // `scopes: []` is an unscoped viewer: the desk narrows by territory now.
  requireCapability: vi.fn(async () => ({ staffId: "viewer-1", scopes: [], capabilities: new Set(["leads.view"]) })),
  getStaffContext: vi.fn(async () => ({ staffId: "viewer-1" })),
  canSeeContactDetails: vi.fn(async () => false),
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/demand",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

/** Only the lookup is stubbed; the compiled filter it receives is the subject. */
vi.mock("@/app/admin/_lib/lead-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/admin/_lib/lead-actions")>()),
  nextLeadId: h.nextLeadId,
}));

const Page = (await import("../page")).default;

async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

/** A stored view row, in the shape `listViews` selects. */
function view(overrides: Record<string, unknown> = {}) {
  return {
    id: "view-1",
    staffId: "viewer-1",
    surface: "demand",
    name: "Breached today",
    filters: [{ key: "slaBreachedAt", op: "notEmpty" }],
    columns: [],
    sort: null,
    density: "cozy",
    shared: false,
    pinned: false,
    workOrder: true,
    position: 0,
    createdAt: new Date("2026-11-01T00:00:00"),
    updatedAt: new Date("2026-11-01T00:00:00"),
    staff: { memberships: [], user: { username: "asha", firstName: "Asha", lastName: "R" } },
    ...overrides,
  };
}

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: "lead-1",
    sourceType: "ContactLead",
    sourceId: "cl-1",
    stage: "new",
    source: "/contact/",
    subject: "Physics",
    curriculum: "IB",
    city: "Gurgaon",
    value: null,
    currency: "INR",
    slaDueAt: null,
    firstResponseAt: null,
    slaBreachedAt: null,
    closedAt: null,
    createdAt: new Date("2026-11-10T09:00:00"),
    owner: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.findMany.mockResolvedValue([lead()]);
  h.count.mockResolvedValue(0);
  h.contactLeadFindMany.mockResolvedValue([{ id: "cl-1", name: "Priya Menon", email: null, phone: null }]);
  h.staffFindMany.mockResolvedValue([]);
  h.savedViewFindMany.mockResolvedValue([]);
  h.teamMemberFindMany.mockResolvedValue([]);
  h.nextLeadId.mockResolvedValue("lead-9");
});

describe("next item is scoped to the queue on screen", () => {
  it("asks for the next lead anywhere when nothing is filtered", async () => {
    await render();
    // `{}` is what `toPrismaWhere` returns for no clauses, and what
    // `nextLeadId` treats as "no scope" — today's behaviour, unchanged.
    expect(h.nextLeadId).toHaveBeenCalledWith({});
  });

  it("hands the applied filter to the lookup, compiled the same way the table is", async () => {
    await render({ f: "stage:is:new" });
    expect(h.nextLeadId).toHaveBeenCalledWith({ AND: [{ stage: "new" }] });
    // The same object the ledger query used: one filter, two readings of it,
    // is how "next" drifts out of the view it belongs to.
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ stage: "new" }] });
  });

  it("cannot be widened by a filter naming a column the surface never published", async () => {
    await render({ f: "passwordHash:contains:x~stage:is:new" });
    expect(h.nextLeadId).toHaveBeenCalledWith({ AND: [{ stage: "new" }] });
  });

  it("keeps you inside the queue, and off the page you happened to be on", async () => {
    const html = await render({ f: "stage:is:new", view: "view-1", page: "3" });
    // buildHref sorts the params: f, focus, view. `page` is dropped because
    // the next item is picked from the whole queue, not from page 3 of it.
    expect(html).toContain("/admin/demand?f=stage%3Ais%3Anew&amp;focus=lead-9&amp;view=view-1");
  });

  it("says nothing is waiting rather than linking nowhere", async () => {
    h.nextLeadId.mockResolvedValue(null);
    const html = await render();
    expect(html).toContain("Nothing waiting on you.");
    expect(html).not.toContain("focus=");
  });

  it("still draws the desk when the work-order lookup is unavailable", async () => {
    h.nextLeadId.mockRejectedValue(new Error("nope"));
    const html = await render();
    expect(html).toContain("Demand desk");
    expect(html).toContain("Nothing waiting on you.");
  });
});

describe("the queue count belongs to the queue", () => {
  it("counts the whole desk when nothing is filtered, and asks no extra question", async () => {
    // matching, unassigned, breached, due soon, open.
    h.count
      .mockResolvedValueOnce(137)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(137);

    const html = await render();

    expect(h.count).toHaveBeenCalledTimes(5);
    expect(html).toContain("137 waiting");
    expect(html).not.toContain("waiting in");
  });

  it("counts only the open rows in the view, and names it", async () => {
    h.savedViewFindMany.mockResolvedValue([view()]);
    // matching, unassigned, breached, due soon, open, then the queue's own.
    h.count
      .mockResolvedValueOnce(6)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(137)
      .mockResolvedValueOnce(4);

    const html = await render({ f: "slaBreachedAt:notEmpty", view: "view-1" });

    expect(h.count).toHaveBeenCalledTimes(6);
    expect(h.count.mock.calls[5]![0].where).toEqual({
      AND: [{ AND: [{ slaBreachedAt: { not: null } }] }, { closedAt: null }],
    });
    expect(html).toContain("4 waiting in Breached today");
    // The desk-wide number is still on the metric rail; it must not be the
    // one the work-order bar reports.
    expect(html).not.toContain("137 waiting");
  });

  it("will not caption the whole desk with a view's name", async () => {
    // `?view=` with no `f=` is a hand-typed URL: every row is on screen, so
    // attributing the desk's count to the view's name is a lie about which
    // work the number describes.
    h.savedViewFindMany.mockResolvedValue([view()]);
    h.count.mockResolvedValue(137);

    const html = await render({ view: "view-1" });

    expect(h.count).toHaveBeenCalledTimes(5);
    expect(html).toContain("137 waiting");
    expect(html).not.toContain("waiting in Breached today");
  });

  it("describes an unnamed filter rather than passing the desk's count off as the queue's", async () => {
    h.count
      .mockResolvedValueOnce(6)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(137)
      .mockResolvedValueOnce(0);

    const html = await render({ f: "stage:is:new" });

    expect(html).toContain("this filter is clear");
  });
});

describe("saved views are the queues", () => {
  it("offers the whole desk alongside each saved view", async () => {
    h.savedViewFindMany.mockResolvedValue([view()]);
    const html = await render();
    expect(html).toContain("Whole desk");
    expect(html).toContain("Breached today");
    expect(html).toContain('aria-label="Saved views for demand"');
  });

  it("gives the active work-order view a next-item link of its own", async () => {
    h.savedViewFindMany.mockResolvedValue([view()]);
    const html = await render({ f: "slaBreachedAt:notEmpty", view: "view-1" });
    expect(html).toContain("Work next");
    // Resolved against this view's filter, so the link is the lead the server
    // picked, not the view's own href.
    expect(html).toContain("focus=lead-9");
  });

  it("names the lead the hand-over control will actually move", async () => {
    // The bar sits above the whole table, so an unnamed "Hand over to…" is an
    // assignment the operator cannot check. Arriving on ?focus= is the one
    // case where the desk knows which lead is being worked.
    h.staffFindMany.mockResolvedValue([{ id: "staff-2", user: { username: "vik", firstName: null, lastName: null } }]);
    h.findMany.mockResolvedValue([lead({ id: "lead-1" }), lead({ id: "lead-2", sourceId: "cl-2" })]);
    h.contactLeadFindMany.mockResolvedValue([
      { id: "cl-1", name: "Priya Menon", email: null, phone: null },
      { id: "cl-2", name: "Rahul Shah", email: null, phone: null },
    ]);

    const html = await render({ focus: "lead-2" });

    expect(html).toContain("Hand Rahul Shah over to…");
    expect(html).not.toContain("Hand Priya Menon over to…");
  });

  it("offers no next-item link for a view nobody has opened", async () => {
    h.savedViewFindMany.mockResolvedValue([view()]);
    const html = await render();
    // "Work next" only appears on the ACTIVE tab, and `nextId` was resolved
    // against the unfiltered desk — handing it to an unopened view would point
    // at a lead that view does not contain.
    expect(html).not.toContain("Work next");
  });

  it("draws the desk anyway when the views table is not there", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    h.savedViewFindMany.mockRejectedValue(missing);
    const html = await render();
    expect(html).toContain("Whole desk");
    expect(html).toContain("Priya Menon");
    expect(html).not.toContain("undefined");
  });

  it("asks only for this surface's views", async () => {
    await render();
    expect(h.savedViewFindMany.mock.calls[0]![0].where.surface).toBe("demand");
  });
});
