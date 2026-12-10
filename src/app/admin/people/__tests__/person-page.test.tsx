import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAPABILITIES } from "@/app/admin/_lib/capabilities";

/**
 * The person page offers each viewer only what the hierarchy rules let them
 * change, says why when it offers nothing, and shows what the person can do.
 */

const h = vi.hoisted(() => ({
  viewer: {} as Record<string, unknown>,
  person: {} as Record<string, unknown>,
  /** Everyone else listStaff returns. */
  others: [] as Array<Record<string, unknown>>,
  team: new Set<string>(),
}));

function summary(staffId: string, overrides: Record<string, unknown> = {}) {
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

/** An L3 on the Admissions role, with one block, one grant above her level and finance given by name. */
function asha(overrides: Record<string, unknown> = {}) {
  return summary("s-asha", {
    firstName: "Asha",
    lastName: "Rao",
    reportsToId: "s-meera",
    photoUrl: "/uploads/staff/asha.jpg",
    roleId: "role_admissions",
    roleName: "Admissions Executive",
    capabilities: ["people.view", "leads.view", "leads.manage", "convos.view", "money.view", "money.rates"],
    sources: {
      "people.view": "role",
      "leads.view": "role",
      "leads.manage": "role",
      "convos.view": "role",
      "money.view": "grant",
      "money.rates": "grant",
    },
    denied: ["convos.send"],
    clipped: ["broadcast.send"],
    grants: [
      { capability: "convos.send", effect: "deny", reason: "Complaints under review", expiresAt: null, grantedBy: "root" },
      { capability: "broadcast.send", effect: "allow", reason: "Term newsletter", expiresAt: null, grantedBy: "root" },
      { capability: "money.view", effect: "allow", reason: "Month-end close", expiresAt: null, grantedBy: "root" },
    ],
    ...overrides,
  });
}

function viewer(staffId: string, level: string, capabilities: readonly string[], reach = "all") {
  return {
    staffId,
    userId: `u-${staffId}`,
    username: staffId,
    email: null,
    level,
    capabilities: new Set(capabilities),
    scopes: [],
    roleId: null,
    roleName: null,
    reach: { mode: reach, staffIds: [], teamIds: [] },
    impersonating: null,
    ip: null,
    userAgent: null,
  };
}

const LEAD_CAPS = ["people.view", "people.edit", "access.manage", "leads.view", "leads.manage", "convos.view", "convos.send"];

function role(id: string, name: string, capabilities: string[]) {
  return {
    id,
    name,
    description: `${name} description.`,
    capabilities,
    isSystem: true,
    archivedAt: null,
    updatedAt: new Date(0),
    memberCount: 1,
    containsFinance: capabilities.some((c) => c.startsWith("money.")),
  };
}

// Nothing here may reach a database: the local .env one is live.
vi.mock("@/lib/db", () => ({
  prisma: { notificationPreference: { findMany: vi.fn(async () => [{ eventType: "alert-email:lead.created" }]) } },
}));
vi.mock("@/app/admin/_lib/audit", () => ({ recordActivity: vi.fn(async () => {}) }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => h.viewer),
}));
vi.mock("@/app/admin/_lib/staff", () => ({
  getStaff: vi.fn(async () => h.person),
  listStaff: vi.fn(async () => [h.person, ...h.others]),
  managedTeam: vi.fn(async () => h.team),
}));
vi.mock("@/app/admin/_lib/roles", () => ({
  listRoles: vi.fn(async () => ({
    ready: true,
    roles: [
      role("role_admissions", "Admissions Executive", ["people.view", "leads.view", "leads.manage", "convos.view", "convos.send"]),
      role("role_finance", "Finance & Accounts", ["people.view", "money.view", "payments.record"]),
      role("role_read_only", "Read only", ["people.view", "leads.view", "convos.view"]),
      // The L3 standard role, as a row an L0 may edit.
      role("role_executive", "Executive", ["people.view", "leads.view", "leads.manage"]),
      role("role_coordinator", "Academic Coordinator", ["people.view", "classroom.watch"]),
    ],
  })),
}));
vi.mock("@/app/admin/_lib/staff-actions", () => ({
  addScopeAction: vi.fn(),
  endScopeAction: vi.fn(),
  grantCapabilityAction: vi.fn(),
  offboardAction: vi.fn(),
  revokeCapabilityAction: vi.fn(),
  revokeSessionsAction: vi.fn(),
  setLevelAction: vi.fn(),
  setReachAction: vi.fn(),
  setRoleAction: vi.fn(),
  updateNameAction: vi.fn(),
}));
vi.mock("@/app/admin/people/[staffId]/profile-actions", () => ({
  updateProfileAction: vi.fn(),
  setPausedAction: vi.fn(),
  sendSignInLinkAction: vi.fn(),
  saveAlertEmailsAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("nf");
  },
}));

const Page = (await import("../[staffId]/page")).default;

async function render(): Promise<string> {
  const element = await Page({ params: Promise.resolve({ staffId: "s-asha" }) });
  return renderToString(element)
    .replace(/<!-- -->/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** The state the "What they can do" table shows beside one permission. */
function previewState(html: string, label: string): string | null {
  const row = html.split("<tr").find((chunk) => chunk.includes(`>${label}</td>`));
  return row?.match(/>([^<>]+)<\/span><\/span><\/td>/)?.[1] ?? null;
}

const MEERA = summary("s-meera", { firstName: "Meera", lastName: "Iyer", jobTitle: "Head of support", level: "lead" });
const ROOT = summary("s-root", { level: "owner" });

beforeEach(() => {
  h.viewer = viewer("s-root", "owner", CAPABILITIES);
  h.person = asha();
  h.others = [MEERA, ROOT];
  h.team = new Set();
});

describe("the person page", () => {
  it("shows the photo and manager, and offers profile, sign-in link and pause to a Super Admin", async () => {
    const html = await render();

    expect(html).toContain('src="/uploads/staff/asha.jpg"');
    expect(html).toContain("Meera Iyer");
    expect(html).toContain("Save profile");
    expect(html).toContain("Meera Iyer · Head of support");
    expect(html).toContain("Email a sign-in link");
    expect(html).toContain(">Pause and sign out now<");
    expect(html).not.toMatch(/>Resume</);
    expect(html).toContain("L3 · Executive, Admissions Executive role · s-asha@ibgram.com");
  });

  it("offers Resume instead, and no link, for someone paused", async () => {
    h.person = asha({ status: "paused" });
    const html = await render();

    expect(html).toMatch(/>Resume</);
    expect(html).not.toContain("Email a sign-in link");
  });

  it("shows profile editing without access controls to someone holding only people.edit", async () => {
    h.viewer = viewer("s-lead", "lead", ["people.view", "people.edit"]);
    const html = await render();

    expect(html).toContain("Save profile");
    expect(html).not.toContain("Email a sign-in link");
    expect(html).toContain("That needs the Change access permission.");
  });

  it("shows the finance section to a Super Admin, and nothing about finance to an L1 without money", async () => {
    const owner = await render();
    expect(owner).toContain("Finance access");
    // Given by name, so Remove takes the grant back; rates come with See money, so Remove blocks them.
    expect(owner).toContain('aria-label="Remove See rates & prices"');
    expect(owner).toContain('aria-label="Give Record a payment"');
    // Above an L3's ceiling: nothing to give, and the row says why.
    expect(owner).not.toContain('aria-label="Give Approve money"');
    expect(owner).toContain("L3 can never hold this. Raise their level first.");
    expect(owner).toContain("Finance & Accounts");
    expect(owner).toContain('href="/admin/system/roles/role_admissions"');

    h.viewer = viewer("s-lead", "lead", LEAD_CAPS);
    const lead = await render();
    expect(lead).toContain("Change level");
    expect(lead).not.toContain("Finance access");
    expect(lead).not.toContain("Finance (Super Admin grants only)");
    expect(lead).not.toContain("See money");
    expect(lead).not.toContain("Payments");
    expect(lead).not.toContain("Finance & Accounts");
    expect(lead).not.toContain("Edit this role");
  });

  it("shows the email notification switches, ticked as saved, and greys out alerts their access does not show", async () => {
    const html = await render();
    expect(html).toContain("Email notifications");
    expect(html).toContain("Save email notifications");
    // Saved switch is ticked.
    expect(html).toMatch(/checked=""[^>]*\/><span><span class="font-semibold">New enquiry</);
    expect(html).toContain("New student signup");
    expect(html).toContain("New demo booking");

    // Someone without people.edit sees them but cannot change another person's.
    h.viewer = viewer("s-lead", "lead", ["people.view"]);
    const readOnly = await render();
    expect(readOnly).not.toContain("Save email notifications");
    expect(readOnly).toContain("Changing someone else's email notifications needs the Edit people permission.");
  });

  it("gives someone viewing themselves no access editor, but lets them fix their name", async () => {
    h.viewer = viewer("s-asha", "operator", ["people.view", "people.edit"]);
    const html = await render();

    expect(html).toContain("You can't change your own access. Ask your manager or a Super Admin.");
    expect(html).toContain("Save name");
    expect(html).toContain("Your name and job title, as everyone in the console sees them.");
    expect(html).not.toContain("Save profile");
    expect(html).not.toContain("Change level");
    expect(html).not.toContain("Pause and sign out now");
  });

  it("tells an L2 outside the person's team why, and lets one inside it set only lower levels and narrower reach", async () => {
    h.viewer = viewer("s-ravi", "manager", ["people.view", "people.edit", "access.manage", "leads.view"], "team");
    h.team = new Set(["s-someone-else"]);
    const outside = await render();
    expect(outside).toContain("You can only manage people in your own team — the people who report to you.");
    expect(outside).not.toContain("Change level");
    expect(outside).not.toContain("Save name");

    h.team = new Set(["s-asha"]);
    const inside = await render();
    expect(inside).toContain("Change level");
    expect(inside).not.toContain(">L2 · Manager<");
    expect(inside).toContain("You can only set a level below your own (L2).");
    expect(inside).toContain(">Their team's records<");
    expect(inside).not.toContain(">All records<");
  });

  it("marks blocked and above-level permissions in the preview, and lists the menu they see", async () => {
    const html = await render();

    expect(previewState(html, "Send messages")).toBe("Blocked");
    expect(previewState(html, "Send broadcasts")).toBe("Above their level (not applied)");
    expect(previewState(html, "Work leads")).toBe("From role");
    expect(previewState(html, "See money")).toBe("Extra grant");
    expect(previewState(html, "Moderate reviews")).toBe("Not held");
    expect(html).toContain("My work today");
    expect(html).toContain("Payments");
  });

  it("shows someone with no role on the built-in standard, and offers the level's standard role by its real name", async () => {
    h.person = asha({ roleId: null, roleName: null });
    const html = await render();

    expect(html).toContain("L3 · Executive, built-in standard role · s-asha@ibgram.com");
    expect(html).toMatch(/<option[^>]*value=""[^>]*>Built-in standard for L3<\/option>/);
    expect(html).toContain(">Executive (standard for L3)</option>");
    expect(html).not.toContain("Standard for their level");
    expect(html).not.toContain("No role");
    expect(html).toContain("Editing a role does not change it.");
  });

  it("offers no 'no role' choice to someone who holds a role: the standard role is the live row", async () => {
    const html = await render();

    expect(html).toContain(">Executive (standard for L3)</option>");
    expect(html).not.toContain("Built-in standard");
  });

  it("lets an L0 demote a paused L0 while another L0 is active, as the server does", async () => {
    h.person = summary("s-asha", { firstName: "Asha", level: "owner", status: "paused" });
    const html = await render();

    expect(html).not.toContain("This is the last Super Admin");
    expect(html).toContain(">L1 · Senior Admin</option>");
  });

  it("offers no level that would put them level with their manager, and says why", async () => {
    // Asha (L3) reports to Meera (L1).
    const html = await render();

    expect(html).toContain(">L2 · Manager</option>");
    expect(html).not.toContain(">L1 · Senior Admin</option>");
    expect(html).toContain("Their manager is not above L1. Give them a more senior manager first.");
  });

  it("offers no level whose promotion would switch on access the viewer could not give", async () => {
    h.viewer = viewer("s-lead", "lead", LEAD_CAPS);
    h.person = asha({ roleId: null, roleName: null });
    const html = await render();

    expect(html).not.toContain(">L2 · Manager</option>");
    expect(html).toContain("You can only give access you hold yourself. At that level they would also get:");
  });

  it("lists as possible managers only people the server would accept", async () => {
    h.person = asha({ level: "manager" });
    h.others = [
      MEERA,
      ROOT,
      summary("s-pat", { firstName: "Pat", level: "manager" }),
      summary("s-kid", { firstName: "Kid", level: "lead", reportsToId: "s-asha" }),
    ];
    const html = await render();

    expect(html).toContain('value="s-meera"');
    expect(html).toContain('value="s-root"');
    // A peer, and someone who reports to her (a loop), would both be refused.
    expect(html).not.toContain('value="s-pat"');
    expect(html).not.toContain('value="s-kid"');
    expect(html).toContain("Only people more senior than them, and never someone who reports to them.");
  });

  it("says why a role or a reach is not offered, naming no finance role to someone who may not see money", async () => {
    h.viewer = viewer("s-lead", "lead", LEAD_CAPS, "team");
    const html = await render();

    expect(html).toContain("Not listed: Academic Coordinator");
    expect(html).toContain(
      "Academic Coordinator: You can only give access you hold yourself. This role also includes: Watch a classroom.",
    );
    expect(html).not.toContain("Finance & Accounts");
    expect(html).toContain("You can only give record access as wide as your own (their team's records).");
  });

  it("explains, and hides roles, reach and blocks, before the phase17 migration", async () => {
    h.person = asha({ rolesReady: false, roleId: null, roleName: null, denied: [], grants: [] });
    const html = await render();

    expect(html).toContain("arrive with the phase17 migration");
    expect(html).toContain("Change level");
    expect(html).not.toContain("Change role");
    expect(html).not.toContain("Change reach");
    expect(html).not.toContain(">Block<");
  });
});
