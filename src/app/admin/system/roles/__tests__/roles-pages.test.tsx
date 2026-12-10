import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAPABILITIES, CAPABILITY_LABELS } from "@/app/admin/_lib/capabilities";

/**
 * The roles screens: who gets the editor, who gets a read-only page, and what
 * everyone sees before the phase17 migration has run.
 */

const DAY = 86_400_000;

const h = vi.hoisted(() => ({
  level: "owner",
  ready: true,
  roles: [] as unknown[],
  members: [] as unknown[],
  staff: [] as unknown[],
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "s-me", level: h.level, capabilities: new Set(["access.manage"]) })),
}));
vi.mock("@/app/admin/_lib/roles", () => ({
  listRoles: vi.fn(async () => (h.ready ? { ready: true, roles: h.roles } : { ready: false, roles: [] })),
  roleMembers: vi.fn(async () => h.members),
}));
vi.mock("@/app/admin/_lib/staff", () => ({ listStaff: vi.fn(async () => h.staff) }));
vi.mock("@/app/admin/_lib/staff-actions", () => ({
  createRoleAction: vi.fn(),
  updateRoleAction: vi.fn(),
  archiveRoleAction: vi.fn(),
  restoreRoleAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const ListPage = (await import("../page")).default;
const RolePage = (await import("../[roleId]/page")).default;
const NewRolePage = (await import("../new/page")).default;

function role(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    description: null,
    capabilities: ["people.view"],
    isSystem: false,
    archivedAt: null,
    updatedAt: new Date(0),
    memberCount: 0,
    containsFinance: false,
    ...overrides,
  };
}

function person(staffId: string, overrides: Record<string, unknown> = {}) {
  return {
    staffId,
    userId: `u-${staffId}`,
    username: staffId,
    email: `${staffId}@ibgram.com`,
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
    sources: {},
    denied: [],
    clipped: [],
    ...overrides,
  };
}

function grant(capability: string, overrides: Record<string, unknown> = {}) {
  return { capability, effect: "allow", reason: "Covering the Dubai desk", expiresAt: null, grantedBy: "meera", ...overrides };
}

const clean = (html: string) => html.replace(/<!-- -->/g, "");
const listHtml = async () => clean(renderToString(await ListPage()));
const roleHtml = async (roleId: string) => clean(renderToString(await RolePage({ params: Promise.resolve({ roleId }) })));
const newHtml = async (from?: string) =>
  clean(renderToString(await NewRolePage({ searchParams: Promise.resolve(from ? { from } : {}) })));
const inputFor = (html: string, value: string) => html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0];

beforeEach(() => {
  h.level = "owner";
  h.ready = true;
  h.roles = [
    role("role_support", {
      name: "Support Executive",
      capabilities: ["people.view", "leads.view", "convos.view", "convos.send", "macros.manage"],
      isSystem: true,
      memberCount: 2,
    }),
    role("role_finance", { name: "Finance desk", capabilities: ["people.view", "money.view"], containsFinance: true }),
    role("role_old", { name: "Old desk", archivedAt: new Date("2026-01-01") }),
  ];
  h.members = [
    { staffId: "s-asha", level: "operator", status: "active", jobTitle: null, name: "Asha Rao" },
    { staffId: "s-ravi", level: "manager", status: "paused", jobTitle: null, name: "Ravi Kumar" },
  ];
  h.staff = [];
});

describe("the roles list", () => {
  it("gives an L0 the New role link, and shows the four levels with what each leaves out", async () => {
    const html = await listHtml();

    expect(html).toContain("Roles &amp; levels");
    expect(html).toContain('href="/admin/system/roles/new"');
    for (const text of ["Super Admin", "Senior Admin", "Manager", "Executive", "L0", "L1", "L2", "L3"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(
      "Can never hold: Manage integrations, Change settings, Make changes while viewing as another user.",
    );
    expect(html).toContain("Nothing is out of reach at this level.");
  });

  it("gives an L1 no New role link, and says who can make one", async () => {
    h.level = "lead";
    const html = await listHtml();

    expect(html).not.toContain("/admin/system/roles/new");
    expect(html).toContain("Only a Super Admin (L0) can create or change roles.");
  });

  it("lists every role linked to its page, with Finance, System and Archived marked", async () => {
    const html = await listHtml();

    for (const id of ["role_support", "role_finance", "role_old"]) {
      expect(html).toContain(`href="/admin/system/roles/${id}"`);
    }
    expect(html).toContain(">Finance</span>");
    expect(html).toContain(">System</span>");
    expect(html).toContain("Archived");
  });

  it("reviews extras, blocks, lapsing grants and access above a level, each linked to the person", async () => {
    const now = Date.now();
    h.staff = [
      person("s-asha", {
        firstName: "Asha",
        lastName: "Rao",
        roleName: "Executive",
        grants: [
          grant("data.export"),
          grant("convos.send", { effect: "deny", expiresAt: new Date(now + 10 * DAY) }),
          // Lapsed: confers nothing, so it is not drift.
          grant("macros.manage", { expiresAt: new Date(now - DAY) }),
        ],
        clipped: ["data.export"],
      }),
      person("s-ravi", { level: "manager", grants: [grant("analytics.view", { expiresAt: new Date(now + 90 * DAY) })] }),
      // An L0 holds everything; a grant on one changes nothing.
      person("s-meera", { level: "owner", grants: [grant("reviews.moderate")] }),
    ];
    const html = await listHtml();

    expect(html).toContain('href="/admin/people/s-asha"');
    expect(html).toContain('href="/admin/people/s-ravi"');
    expect(html).not.toContain('href="/admin/people/s-meera"');
    expect(html).toContain("Extra: Export data");
    expect(html).toContain("<strong>no expiry</strong>");
    expect(html).toContain("Blocked: Send messages");
    expect(html).toMatch(/Block on Send messages ends \d{4}-\d{2}-\d{2}\./);
    // Ravi's extra runs 90 days: listed, but not lapsing.
    expect(html).toContain("Extra: See analytics");
    expect(html).not.toContain("See analytics ends");
    expect(html).not.toContain("Extra: Manage macros");
    expect(html).toContain("Their role or extras include Export data, which L3 · Executive can never hold");
  });

  it("keeps finance grants, blocks and clipped finance out of the review for anyone but an L0", async () => {
    const seeMoney = CAPABILITY_LABELS["money.view"];
    const approveMoney = CAPABILITY_LABELS["money.approve"];
    h.staff = [
      person("s-asha", {
        grants: [grant("money.view"), grant("money.rates", { effect: "deny", expiresAt: new Date(Date.now() + 5 * DAY) })],
        clipped: ["money.approve"],
      }),
    ];

    h.level = "lead";
    const lead = await listHtml();
    expect(lead).not.toContain(`Extra: ${seeMoney}`);
    expect(lead).not.toContain(`Blocked: ${CAPABILITY_LABELS["money.rates"]}`);
    expect(lead).not.toContain(`Block on ${CAPABILITY_LABELS["money.rates"]}`);
    expect(lead).not.toContain("Their role or extras include");
    expect(lead).not.toContain('href="/admin/people/s-asha"');

    h.level = "owner";
    const owner = await listHtml();
    expect(owner).toContain(`Extra: ${seeMoney}`);
    expect(owner).toContain(`Their role or extras include ${approveMoney}`);
  });

  it("says roles arrive with the phase17 migration instead of failing", async () => {
    h.ready = false;
    const html = await listHtml();

    expect(html).toContain("Roles arrive with the phase17 migration");
    expect(html).toContain("node scripts/migrate-all.mjs --write");
    expect(html).not.toContain("/admin/system/roles/new");
    expect(html).toContain("Senior Admin");
  });
});

describe("a role's page", () => {
  it("gives an L0 the editor, says who a save affects, and links each holder", async () => {
    const html = await roleHtml("role_support");

    expect(html.match(/type="checkbox"/g)).toHaveLength(CAPABILITIES.length);
    expect(inputFor(html, "convos.send")).toContain("checked");
    expect(inputFor(html, "money.view")).not.toContain("checked");
    expect(html).toContain("2 people hold this role; their access changes on their next click.");
    expect(html).toContain('href="/admin/people/s-asha"');
    expect(html).toContain("L3 · Executive");
    expect(html).toContain("L2 · Manager · paused");
    expect(html).toContain('href="/admin/system/roles/new?from=role_support"');
    // Held by two people: archiving would be refused, so it is not offered.
    expect(html).not.toContain(">Archive role<");
    expect(html).toContain("first give the 2 people holding it another role");
  });

  it("shows anyone below L0 the permissions read-only, with the reason", async () => {
    h.level = "lead";
    const html = await roleHtml("role_support");

    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Save role");
    expect(html).not.toContain("/admin/system/roles/new");
    expect(html).toContain("Only a Super Admin (L0) can create or change roles.");
    expect(html).toContain("Messages");
    expect(html).toContain("Send messages");
    expect(html).not.toContain("Moderate reviews");
  });

  it("offers Archive for a role nobody holds, and Restore for an archived one", async () => {
    expect(await roleHtml("role_finance")).toContain(">Archive role<");
    expect(await roleHtml("role_old")).toContain(">Restore role<");
  });

  it("is a 404 for a role that does not exist", async () => {
    await expect(roleHtml("role_missing")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says roles arrive with the phase17 migration instead of failing", async () => {
    h.ready = false;
    expect(await roleHtml("role_support")).toContain("Roles arrive with the phase17 migration");
  });
});

describe("the new role page", () => {
  it.each(["lead", "manager", "operator"])("does not exist for an %s", async (level) => {
    h.level = level;
    await expect(newHtml()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("starts an L0 blank", async () => {
    const html = await newHtml();

    expect(html).toContain("Create role");
    expect(html.match(/type="checkbox"/g)).toHaveLength(CAPABILITIES.length);
    expect(html).not.toMatch(/<input[^>]*checked/);
  });

  it("starts from another role's permissions with ?from", async () => {
    const html = await newHtml("role_support");

    expect(html).toContain("Starting from the permissions of Support Executive.");
    expect(inputFor(html, "convos.send")).toContain("checked");
    expect(inputFor(html, "money.view")).not.toContain("checked");
  });
});
