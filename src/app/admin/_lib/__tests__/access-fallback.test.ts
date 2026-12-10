// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What getStaffContext makes of a person's role, and of a database the phase17
 * migration has not reached yet.
 *
 * Sign-in and every gate read the role. Before the migration the role columns
 * do not exist, and failing that read would lock every member of staff out, so
 * the read is retried without them and the person gets their level's default
 * role: what they had before roles existed, minus finance. Only "missing
 * column/table" may do that; anything else must still fail loudly.
 */

type Query = { select: { staffMember: { select: Record<string, unknown> } } };

const h = vi.hoisted(() => ({
  staffRow: null as Record<string, unknown> | null,
  /** Thrown by the first read when it selects the role, as an unmigrated database does. */
  roleReadFails: null as unknown,
  /** AccessRole rows: 0 is a schema pushed without the phase17 data step. */
  roleCount: 10,
  reads: [] as Query[],
  nodes: [] as Array<{ id: string; reportsToId: string | null; status?: string }>,
  memberships: [] as Array<{ staffId: string; teamId: string }>,
  led: [] as Array<{ id: string; leadId: string }>,
}));

vi.mock("../admin-auth", () => ({
  getAdminSession: async () => ({ username: "asha", role: "editor", permissions: [], issuedAt: 1, expiresAt: 9_999_999_999_999 }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findFirst: async (query: Query) => {
        h.reads.push(query);
        if (h.roleReadFails && "role" in query.select.staffMember.select) throw h.roleReadFails;
        return { id: "u-asha", username: "asha", email: "asha@ibgram.com", staffMember: h.staffRow };
      },
    },
    session: { findUnique: async () => null },
    staffMember: {
      // Honours a status filter, so a reach that dropped leavers would show here.
      findMany: async ({ where }: { where?: { status?: { not?: string } } } = {}) =>
        h.nodes.filter((n) => !where?.status?.not || (n.status ?? "active") !== where.status.not),
      updateMany: async () => ({ count: 1 }),
    },
    teamMember: {
      findMany: async ({ where }: { where: { staffId?: string; teamId?: { in: string[] } } }) =>
        where.staffId
          ? h.memberships.filter((m) => m.staffId === where.staffId).map((m) => ({ teamId: m.teamId }))
          : h.memberships.filter((m) => where.teamId!.in.includes(m.teamId)).map((m) => ({ staffId: m.staffId })),
    },
    team: { findMany: async ({ where }: { where: { leadId: string } }) => h.led.filter((t) => t.leadId === where.leadId) },
    accessRole: { count: async () => h.roleCount },
    accessLog: { create: async () => ({}) },
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined }),
}));

const { getStaffContext } = await import("../access");
const { DEFAULT_ROLES, defaultRoleCapabilities } = await import("../capabilities");
const { resetRolesSeededForTests } = await import("../role-columns");

const SUPPORT = DEFAULT_ROLES.find((role) => role.id === "role_support")!;
const MISSING_COLUMN = Object.assign(new Error("The column `StaffMember.roleId` does not exist"), { code: "P2022" });
const MISSING_TABLE = Object.assign(new Error('The table "AccessRole" does not exist'), { code: "P2021" });

function staff(level: string, extra: Record<string, unknown> = {}) {
  return { id: "s-asha", level, status: "active", grants: [], scopes: [], ...extra };
}
const sorted = (values: Iterable<string>) => [...values].sort();

beforeEach(() => {
  resetRolesSeededForTests();
  h.staffRow = null;
  h.roleReadFails = null;
  h.roleCount = 10;
  h.reads = [];
  h.nodes = [];
  h.memberships = [];
  h.led = [];
});

describe("with roles", () => {
  it("takes what a person can do from their role, and names it", async () => {
    h.staffRow = staff("lead", { roleId: SUPPORT.id, dataReach: "own", role: { id: SUPPORT.id, name: SUPPORT.name, capabilities: [...SUPPORT.capabilities] } });
    const ctx = await getStaffContext();
    expect(sorted(ctx!.capabilities)).toEqual(sorted(SUPPORT.capabilities));
    expect(ctx).toMatchObject({ roleId: "role_support", roleName: "Support Executive" });
    expect(ctx!.reach).toEqual({ mode: "own", staffIds: ["s-asha"], teamIds: [] });
    // The level is a ceiling, not a grant: an L1 with this role is not a Senior Admin.
    expect(ctx!.capabilities.has("tutors.edit")).toBe(false);
  });

  it("gives someone with no role their level's standard role plus named grants, and lets a block beat the role", async () => {
    h.staffRow = staff("manager", { role: null, grants: [{ capability: "classroom.watch", expiresAt: null, effect: "allow" }] });
    expect(sorted((await getStaffContext())!.capabilities)).toEqual(
      sorted([...defaultRoleCapabilities("role_manager"), "classroom.watch"]),
    );

    h.staffRow = staff("operator", {
      role: { id: SUPPORT.id, name: SUPPORT.name, capabilities: [...SUPPORT.capabilities] },
      grants: [{ capability: "convos.send", expiresAt: null, effect: "deny" }],
    });
    const ctx = await getStaffContext();
    expect(ctx!.capabilities.has("convos.send")).toBe(false);
    expect(ctx!.capabilities.has("convos.view")).toBe(true);
  });

  it("shows an L0 every record whatever their stored reach, and an unknown reach reads as all", async () => {
    h.staffRow = staff("owner", { role: null, dataReach: "own" });
    expect((await getStaffContext())!.reach.mode).toBe("all");
    h.staffRow = staff("operator", { role: null, dataReach: "everything" });
    expect((await getStaffContext())!.reach.mode).toBe("all");
  });

  it("expands a team reach into their reporting line, their teams and their teammates", async () => {
    h.staffRow = staff("manager", { role: null, dataReach: "team" });
    h.nodes = [
      { id: "s-boss", reportsToId: null },
      { id: "s-asha", reportsToId: "s-boss" },
      { id: "s-report", reportsToId: "s-asha" },
      { id: "s-deep", reportsToId: "s-report" },
      { id: "s-peer", reportsToId: "s-boss" },
    ];
    h.memberships = [
      { staffId: "s-asha", teamId: "t-on" },
      { staffId: "s-mate", teamId: "t-on" },
      { staffId: "s-led-member", teamId: "t-led" },
      { staffId: "s-stranger", teamId: "t-other" },
    ];
    h.led = [{ id: "t-led", leadId: "s-asha" }];

    const { reach } = (await getStaffContext())!;
    expect(reach.mode).toBe("team");
    expect(sorted(reach.teamIds)).toEqual(["t-led", "t-on"]);
    expect(sorted(reach.staffIds)).toEqual(["s-asha", "s-deep", "s-led-member", "s-mate", "s-report"]);
  });

  it("keeps a leaver and the people under them in the reporting line, so their open work stays visible", async () => {
    // Offboarding hands none of their leads or work on; the manager is who has to see it.
    h.staffRow = staff("manager", { role: null, dataReach: "team" });
    h.nodes = [
      { id: "s-asha", reportsToId: null },
      { id: "s-left", reportsToId: "s-asha", status: "offboarded" },
      { id: "s-under-left", reportsToId: "s-left" },
    ];

    const { reach } = (await getStaffContext())!;
    expect(sorted(reach.staffIds)).toEqual(["s-asha", "s-left", "s-under-left"]);
  });
});

describe("before the phase17 migration", () => {
  it.each([
    ["a missing column", MISSING_COLUMN],
    ["a missing table", MISSING_TABLE],
  ])("retries without the role on %s, and gives the level's default role", async (_name, failure) => {
    h.roleReadFails = failure;
    h.staffRow = staff("manager", { dataReach: "own" });
    const ctx = await getStaffContext();

    expect(h.reads).toHaveLength(2);
    const retry = h.reads[1]!.select.staffMember.select;
    expect(retry).not.toHaveProperty("role");
    expect(retry).not.toHaveProperty("dataReach");
    expect(retry.grants).toEqual({ select: { capability: true, expiresAt: true } });

    expect(sorted(ctx!.capabilities)).toEqual(sorted(defaultRoleCapabilities("role_manager")));
    expect(ctx).toMatchObject({ roleId: null, roleName: null, reach: { mode: "all" } });
  });

  it("gives an L1 the Senior Admin role, which carries no finance", async () => {
    h.roleReadFails = MISSING_COLUMN;
    h.staffRow = staff("lead", { grants: [] });
    const caps = (await getStaffContext())!.capabilities;
    expect(caps.has("people.edit")).toBe(true);
    for (const finance of ["money.view", "money.rates", "money.approve", "payments.record", "payouts.manage", "leads.refund"] as const) {
      expect(caps.has(finance), finance).toBe(false);
    }
  });

  it("still honours a named money grant an L0 gave before the migration", async () => {
    h.roleReadFails = MISSING_COLUMN;
    h.staffRow = staff("lead", { grants: [{ capability: "money.view", expiresAt: null }] });
    const caps = (await getStaffContext())!.capabilities;
    expect(caps.has("money.view")).toBe(true);
    expect(caps.has("money.rates")).toBe(true);
  });

  it("treats a schema pushed without the roles in it the same way, rather than as no access for anyone", async () => {
    h.roleCount = 0;
    h.staffRow = staff("operator", { role: null, dataReach: "own" });
    const ctx = await getStaffContext();
    expect(h.reads).toHaveLength(1);
    expect(sorted(ctx!.capabilities)).toEqual(sorted(defaultRoleCapabilities("role_executive")));
    expect(ctx).toMatchObject({ roleId: null, reach: { mode: "all" } });
  });

  it("gives a role-less L3 the Executive role whether roles are seeded or not, so seeding one changes nothing", async () => {
    const executive = sorted(defaultRoleCapabilities("role_executive"));
    h.staffRow = staff("operator", { role: null, dataReach: "own" });

    h.roleCount = 0;
    expect(sorted((await getStaffContext())!.capabilities)).toEqual(executive);
    // The first AccessRole row anywhere (a seed, a test, the migration).
    resetRolesSeededForTests();
    h.roleCount = 1;
    const ctx = (await getStaffContext())!;
    expect(sorted(ctx.capabilities)).toEqual(executive);
    expect(ctx).toMatchObject({ roleId: null, reach: { mode: "own" } });
  });

  it("does not fall back on any other failure: a dropped connection is not an unmigrated database", async () => {
    h.roleReadFails = Object.assign(new Error("Can't reach database server"), { code: "P1001" });
    h.staffRow = staff("lead");
    await expect(getStaffContext()).rejects.toThrow("Can't reach database server");
    expect(h.reads).toHaveLength(1);
  });
});
