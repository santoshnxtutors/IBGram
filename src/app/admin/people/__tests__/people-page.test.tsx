import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The people ledger: who each person is in the hierarchy (level, role, record
 * reach, manager, status), the plain level and role filters, and a row link
 * that opens the inspector WITHOUT dropping the filter or saved view.
 */

const h = vi.hoisted(() => ({ caps: new Set<string>(["people.view"]) }));

function summary(staffId: string, overrides: Record<string, unknown> = {}) {
  return {
    staffId,
    userId: `u-${staffId}`,
    username: staffId,
    email: `${staffId}@example.com`,
    firstName: null,
    lastName: null,
    level: "operator",
    jobTitle: null,
    status: "active",
    reportsToId: null,
    photoUrl: null,
    lastSeenAt: null,
    roleId: null,
    roleName: null,
    dataReach: "own",
    rolesReady: true,
    grants: [],
    scopes: [],
    teams: [],
    capabilities: [],
    ...overrides,
  };
}

const STAFF = [
  summary("staff-1", { firstName: "Omar", level: "owner", dataReach: "all" }),
  summary("staff-2", {
    firstName: "Meera",
    level: "manager",
    reportsToId: "staff-1",
    roleId: "role_manager",
    roleName: "Manager",
    dataReach: "team",
  }),
  summary("staff-7", {
    firstName: "Asha",
    lastName: "Rao",
    jobTitle: "Counsellor",
    reportsToId: "staff-2",
    roleId: "role_admissions",
    roleName: "Admissions Executive",
  }),
  summary("staff-8", { firstName: "Dev", reportsToId: "staff-9", status: "paused" }),
  summary("staff-9", { firstName: "Gita", level: "manager", status: "offboarded" }),
];

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: [], capabilities: h.caps })),
  getStaffContext: vi.fn(async () => null),
  isMissingTableError: () => false,
}));
vi.mock("@/app/admin/_lib/audit", () => ({ mutate: vi.fn() }));
vi.mock("@/app/admin/_lib/inspector", () => ({ loadInspectorRecord: vi.fn(async () => null) }));
vi.mock("@/app/admin/_lib/staff", () => ({
  // Every call answers with everyone; a saved-view filter is the database's job, not this test's.
  listStaff: vi.fn(async (options: { includeOffboarded?: boolean } = {}) =>
    options.includeOffboarded ? STAFF : STAFF.filter((s) => s.status !== "offboarded"),
  ),
}));
// An async server component renderToString cannot draw; its behaviour is not this page's.
vi.mock("@/app/admin/_ui/SurfaceViewTabs", () => ({ SurfaceViewTabs: () => <div id="surface-viewtabs" /> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/people",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: AdminPeoplePage } = await import("@/app/admin/people/page");

async function render(params: Record<string, string> = {}): Promise<Document> {
  const element = await AdminPeoplePage({ searchParams: Promise.resolve(params) });
  return new DOMParser().parseFromString(renderToString(element as React.ReactElement), "text/html");
}

/** The ledger row for a person, by the inspector link it carries. */
function rowOf(doc: Document, staffId: string): string | null {
  const link = [...doc.querySelectorAll("a")].find((a) => new URL(a.getAttribute("href")!, "http://x").searchParams.get("inspect") === staffId);
  return link?.closest("tr")?.textContent ?? null;
}

beforeEach(() => {
  h.caps = new Set(["people.view"]);
});

describe("people ledger", () => {
  it("opens the inspector from a row and keeps the filter and view in the link", async () => {
    const element = await AdminPeoplePage({
      searchParams: Promise.resolve({ f: "level:is:operator", view: "view-1" }),
    });
    const html = renderToString(element as React.ReactElement).replaceAll("&amp;", "&");
    const href = html.match(/href="(\/admin\/people\?[^"]*inspect=staff-7[^"]*)"/)?.[1];
    expect(href).toBeDefined();
    const params = new URL(href!, "http://x").searchParams;
    expect(params.get("inspect")).toBe("staff-7");
    expect(params.get("f")).toBe("level:is:operator");
    expect(params.get("view")).toBe("view-1");
  });

  it("shows each person's level, role, record reach, manager and status", async () => {
    const doc = await render();
    const asha = rowOf(doc, "staff-7")!;
    expect(asha).toContain("L3 · Executive");
    expect(asha).toContain("Admissions Executive");
    expect(asha).toContain("Only records assigned to them");
    expect(asha).toContain("Meera");
    expect(asha).toContain("active");

    expect(rowOf(doc, "staff-1")).toContain("L0 · Super Admin");
    expect(rowOf(doc, "staff-1")).toContain("All access");
    // A manager who has left is still named, and marked.
    expect(rowOf(doc, "staff-8")).toContain("Gita (left)");
    expect(rowOf(doc, "staff-8")).toContain("Built-in standard for L3");
    expect(rowOf(doc, "staff-8")).toContain("paused");
    // Offboarded people are not listed unless a filter asks for them.
    expect(rowOf(doc, "staff-9")).toBeNull();
  });

  it("filters by level, and by role", async () => {
    const managers = await render({ level: "manager" });
    expect(rowOf(managers, "staff-2")).not.toBeNull();
    expect(rowOf(managers, "staff-7")).toBeNull();

    const admissions = await render({ role: "role_admissions" });
    expect(rowOf(admissions, "staff-7")).not.toBeNull();
    expect(rowOf(admissions, "staff-2")).toBeNull();

    // "Built-in standard" is someone with no role of their own: a Super Admin needs none.
    const roleless = await render({ role: "none" });
    expect(rowOf(roleless, "staff-8")).not.toBeNull();
    expect(rowOf(roleless, "staff-1")).toBeNull();
    expect(rowOf(roleless, "staff-7")).toBeNull();
  });

  it("offers the roles people hold in a GET form that carries the other params", async () => {
    const doc = await render({ f: "status:is:active", role: "role_manager" });
    const form = doc.querySelector('form[aria-label="Filter by level and role"]')!;
    expect(form.getAttribute("method")).toBe("get");
    expect([...form.querySelectorAll('select[name="role"] option')].map((o) => o.textContent)).toEqual([
      "All roles",
      "Built-in standard",
      "Admissions Executive",
      "Manager",
    ]);
    expect(form.querySelector<HTMLInputElement>('input[type="hidden"][name="f"]')?.value).toBe("status:is:active");
    expect(form.querySelector('input[type="hidden"][name="role"]')).toBeNull();
  });

  it("links to the org chart, and to roles and adding people only for someone who manages access", async () => {
    const reader = await render();
    const hrefs = (doc: Document) => [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs(reader)).toContain("/admin/people/hierarchy");
    expect(hrefs(reader)).not.toContain("/admin/system/roles");
    expect(hrefs(reader)).not.toContain("/admin/people/add");

    h.caps = new Set(["people.view", "access.manage", "people.add"]);
    const manager = await render();
    expect(hrefs(manager)).toContain("/admin/system/roles");
    expect(hrefs(manager)).toContain("/admin/people/add");
    expect([...manager.querySelectorAll("a")].find((a) => a.getAttribute("href") === "/admin/system/roles")?.textContent).toBe(
      "Roles & levels",
    );
  });

  it("says so, and offers no role filter, before roles exist", async () => {
    const { listStaff } = await import("@/app/admin/_lib/staff");
    vi.mocked(listStaff).mockResolvedValueOnce(STAFF.map((s) => ({ ...s, rolesReady: false, roleId: null, roleName: null })) as never);
    const doc = await render();
    expect(doc.body.textContent).toContain("Roles are not set up on this database yet");
    expect(doc.querySelector('select[name="role"]')).toBeNull();
    expect(rowOf(doc, "staff-7")).toContain("Built-in standard for L3");
  });

  it("says who has live extras or blocks in words, and counts them as Roles & levels does", async () => {
    const { listStaff } = await import("@/app/admin/_lib/staff");
    const day = 86_400_000;
    const grant = (capability: string, effect: string, expiresAt: Date | null) => ({
      capability,
      effect,
      expiresAt,
      reason: "Cover",
      grantedBy: "root",
    });
    const staff = [
      // A grant on an L0 changes nothing, and an expired one confers nothing.
      { ...STAFF[0], grants: [grant("leads.manage", "allow", null)] },
      { ...STAFF[1], grants: [grant("leads.view", "allow", new Date(Date.now() - 30 * day))] },
      {
        ...STAFF[2],
        grants: [grant("leads.manage", "allow", new Date(Date.now() + 2 * day)), grant("convos.send", "deny", null)],
      },
      { ...STAFF[3], grants: [grant("money.view", "allow", null)] },
      STAFF[4],
    ];
    vi.mocked(listStaff).mockResolvedValueOnce(staff as never);
    const doc = await render();

    // In words, not only the row's colour.
    expect(rowOf(doc, "staff-7")).toContain("1 extra, 1 blocked");
    expect(rowElement(doc, "staff-7")?.getAttribute("data-state")).toBe("attention");
    expect(rowOf(doc, "staff-1")).not.toContain("extra");
    expect(rowOf(doc, "staff-2")).not.toContain("extra");
    expect(rowElement(doc, "staff-2")?.getAttribute("data-state")).toBe("idle");
    // Finance access is not hinted at to someone who may not see money.
    expect(rowOf(doc, "staff-8")).not.toContain("extra");
    expect(metric(doc, "Grants & blocks")).toBe("1");
    expect(metric(doc, "Expiring in 7d")).toBe("1");

    h.caps = new Set(["people.view", "money.view"]);
    vi.mocked(listStaff).mockResolvedValueOnce(staff as never);
    const money = await render();
    expect(rowOf(money, "staff-8")).toContain("1 extra");
    expect(metric(money, "Grants & blocks")).toBe("2");
  });
});

function rowElement(doc: Document, staffId: string): Element | null {
  const link = [...doc.querySelectorAll("a")].find((a) => new URL(a.getAttribute("href")!, "http://x").searchParams.get("inspect") === staffId);
  return link?.closest("tr") ?? null;
}

/** A metric rail tile's value, by its label. */
function metric(doc: Document, label: string): string | null {
  const tile = [...doc.querySelectorAll("p.ac-section")].find((p) => p.textContent === label);
  return tile?.nextElementSibling?.textContent ?? null;
}
