// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every access change in staff.ts passes the hierarchy first (`assertMayManage`
 * and the rules in access-rules.ts). The database is a small in-memory staff
 * table; `mutate` records what would have been written instead of writing it.
 */

type Person = {
  id: string;
  level: string;
  reportsToId: string | null;
  status: string;
  roleId?: string | null;
  dataReach?: string;
};

const h = vi.hoisted(() => ({
  staff: [] as Person[],
  /** Current memberships of teams, by the team's lead. */
  ledTeams: [] as Array<{ leadId: string; staffId: string }>,
  roles: new Map<string, { id: string; name: string; capabilities: string[]; archivedAt: Date | null }>(),
  grants: new Map<string, { effect: string; expiresAt?: Date | null }>(),
  mutate: vi.fn(async (_input: { action: string; after?: unknown }) => ({ count: 1 })),
}));

vi.mock("../audit", () => ({ mutate: h.mutate }));
vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: {
      findMany: async () => h.staff.map(({ id, level, reportsToId, status }) => ({ id, level, reportsToId, status })),
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = h.staff.find((person) => person.id === where.id);
        if (!row) return null;
        const role = row.roleId ? h.roles.get(row.roleId) : null;
        const grants = [...h.grants]
          .filter(([key]) => key.startsWith(`${row.id}:`))
          .map(([key, grant]) => ({ capability: key.slice(row.id.length + 1), ...grant }));
        return {
          ...row,
          userId: `u-${row.id}`,
          jobTitle: null,
          roleId: row.roleId ?? null,
          role: role ? { id: role.id, name: role.name, capabilities: role.capabilities, archivedAt: role.archivedAt } : null,
          grants,
          user: { firstName: "Old", lastName: null },
        };
      },
    },
    teamMember: {
      findMany: async ({ where }: { where: { team: { leadId: string } } }) =>
        h.ledTeams.filter((m) => m.leadId === where.team.leadId).map((m) => ({ staffId: m.staffId })),
    },
    accessRole: {
      findUnique: async ({ where }: { where: { id: string } }) => h.roles.get(where.id) ?? null,
      count: async () => h.roles.size,
    },
    staffGrant: {
      findUnique: async ({ where }: { where: { staffId_capability: { staffId: string; capability: string } } }) =>
        h.grants.get(`${where.staffId_capability.staffId}:${where.staffId_capability.capability}`) ?? null,
    },
  },
}));

const { CAPABILITIES, DEFAULT_ROLES, defaultRoleCapabilities } = await import("../capabilities");
const { FINANCE_REFUSAL, SELF_EDIT_REFUSAL } = await import("../access-rules");
const staff = await import("../staff");
type Actor = Parameters<typeof staff.assertMayManage>[0];

const actor = (staffId: string, level: Actor["level"], capabilities: readonly string[], reach?: "all" | "team" | "own"): Actor => ({
  staffId,
  level,
  capabilities: new Set(capabilities) as Actor["capabilities"],
  ...(reach ? { reach: { mode: reach } } : {}),
});

const OWNER = actor("s-owner", "owner", CAPABILITIES);
/** The cutover owner: signed in from the environment, with no StaffMember row. */
const ENV_OWNER = actor("env:owner", "owner", CAPABILITIES);
const LEAD = actor("s-lead", "lead", [...defaultRoleCapabilities("role_senior_admin"), "access.manage"]);
const MANAGER = actor("s-mgr", "manager", [...defaultRoleCapabilities("role_manager"), "access.manage"], "team");
const OPERATOR = actor("s-op", "operator", [...defaultRoleCapabilities("role_executive"), "people.edit"], "own");

const REASON = "Agreed with their manager today";
const person = (id: string, level: string, reportsToId: string | null, extra: Partial<Person> = {}): Person => ({
  id,
  level,
  reportsToId,
  status: "active",
  ...extra,
});
const actions = () => h.mutate.mock.calls.map(([input]) => input.action);

beforeEach(() => {
  h.mutate.mockClear();
  /**
   *   s-owner (L0)
   *   ├─ s-lead (L1)   s-lead2 (L1)
   *   │  ├─ s-mgr (L2)
   *   │  │  └─ s-op (L3)
   *   │  │     └─ s-deep (L3)      indirect report of s-mgr
   *   │  └─ s-mgr2 (L2)
   *   │     ├─ s-op2 (L3)         on a team s-mgr leads
   *   │     └─ s-op3 (L3)         nobody s-mgr manages
   */
  h.staff = [
    person("s-owner", "owner", null),
    person("s-lead", "lead", "s-owner", { roleId: "role_senior_admin" }),
    person("s-lead2", "lead", "s-owner", { roleId: "role_senior_admin" }),
    person("s-mgr", "manager", "s-lead", { roleId: "role_manager", dataReach: "team" }),
    person("s-mgr2", "manager", "s-lead", { roleId: "role_manager", dataReach: "team" }),
    person("s-op", "operator", "s-mgr", { roleId: "role_executive", dataReach: "own" }),
    person("s-deep", "operator", "s-op", { roleId: "role_executive", dataReach: "own" }),
    person("s-op2", "operator", "s-mgr2", { roleId: "role_executive", dataReach: "own" }),
    person("s-op3", "operator", "s-mgr2", { roleId: "role_executive", dataReach: "own" }),
  ];
  h.ledTeams = [{ leadId: "s-mgr", staffId: "s-op2" }];
  h.roles = new Map(
    DEFAULT_ROLES.map((role) => [role.id, { ...role, capabilities: [...role.capabilities], archivedAt: null }] as const),
  );
  h.roles.set("role_old", { id: "role_old", name: "Old desk", capabilities: ["leads.view"], archivedAt: new Date("2026-11-01") });
  h.grants = new Map();
});

describe("assertMayManage", () => {
  const may = async (who: Actor, staffId: string) =>
    staff.assertMayManage(who, staffId).then(
      () => null,
      (error: Error) => error.message,
    );

  it("lets an L0 manage anyone but themselves", async () => {
    for (const id of ["s-lead", "s-mgr2", "s-op3"]) expect(await may(OWNER, id), id).toBeNull();
    expect(await may(OWNER, "s-owner")).toBe(SELF_EDIT_REFUSAL);
  });

  it("lets an L1 manage anyone below, and no peer or senior", async () => {
    for (const id of ["s-mgr", "s-op", "s-op3"]) expect(await may(LEAD, id), id).toBeNull();
    expect(await may(LEAD, "s-lead2")).toMatch(/below your own level \(L1\)/);
    expect(await may(LEAD, "s-owner")).toMatch(/below your own level/);
  });

  it("lets an L2 manage their reporting line, however deep, and the team they lead", async () => {
    for (const id of ["s-op", "s-deep", "s-op2"]) expect(await may(MANAGER, id), id).toBeNull();
    expect(await may(MANAGER, "s-op3")).toMatch(/own team/);
    expect(await may(MANAGER, "s-mgr2")).toMatch(/below your own level \(L2\)/);
    expect([...(await staff.manageableIds(MANAGER))].sort()).toEqual(["s-deep", "s-op", "s-op2"]);
  });

  it("leaves an L3 nobody, even the person who reports to them", async () => {
    expect(await may(OPERATOR, "s-deep")).toMatch(/below your own level \(L3\)/);
    expect((await staff.manageableIds(OPERATOR)).size).toBe(0);
  });

  it("refuses someone who is not there", async () => {
    expect(await may(OWNER, "s-nobody")).toBe("That person no longer exists.");
  });
});

describe("setStaffRole", () => {
  const give = (who: Actor, staffId: string, roleId: string | null) =>
    staff.setStaffRole({ staffId, roleId, actor: who, reason: REASON });

  it("refuses an L1 the finance role, and lets an L0 give it", async () => {
    await expect(give(LEAD, "s-op", "role_finance")).rejects.toThrow(FINANCE_REFUSAL);
    expect(h.mutate).not.toHaveBeenCalled();

    await expect(give(OWNER, "s-op", "role_finance")).resolves.toEqual({ roleName: "Finance & Accounts" });
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({
      action: "staff.role",
      after: { roleId: "role_finance", role: "Finance & Accounts" },
    });
  });

  it("refuses a role beyond the giver, an archived or missing role, and the role they already have", async () => {
    await expect(give(MANAGER, "s-op", "role_tutor_success")).rejects.toThrow(/hold yourself/);
    await expect(give(OWNER, "s-op", "role_old")).rejects.toThrow("That role is archived. Pick a live one.");
    await expect(give(OWNER, "s-op", "role_gone")).rejects.toThrow("That role no longer exists. Pick another.");
    await expect(give(OWNER, "s-op", "role_executive")).rejects.toThrow("They already have that role.");
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("lets an L2 give a role inside their own access to their own team only, and take one away", async () => {
    await expect(give(MANAGER, "s-op3", "role_admissions")).rejects.toThrow(/own team/);
    await expect(give(MANAGER, "s-op", "role_admissions")).resolves.toEqual({ roleName: "Admissions Executive" });
    h.staff.find((p) => p.id === "s-deep")!.roleId = "role_support";
    await expect(give(MANAGER, "s-deep", null)).resolves.toEqual({ roleName: "Executive" });
    expect(actions()).toEqual(["staff.role", "staff.role"]);
  });

  it("puts them on their level's standard role row, checked like giving that role", async () => {
    // A legacy row with no role: "standard" now names the seeded row, so they follow edits to it.
    h.staff.find((p) => p.id === "s-op")!.roleId = null;
    // An L2 on the Admissions role does not hold all of Executive, the L3 standard role.
    const narrow = actor("s-mgr", "manager", [...defaultRoleCapabilities("role_admissions"), "access.manage"], "team");
    await expect(give(narrow, "s-op", null)).rejects.toThrow(/^You can only give access you hold yourself\. This role also includes/);
    expect(h.mutate).not.toHaveBeenCalled();

    await expect(give(MANAGER, "s-op", null)).resolves.toEqual({ roleName: "Executive" });
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ action: "staff.role", after: { roleId: "role_executive" } });
    h.staff.find((p) => p.id === "s-op")!.roleId = "role_executive";
    await expect(give(OWNER, "s-op", null)).rejects.toThrow("They are already on the standard role for their level.");
  });

  it("falls back to no role when the standard row is archived", async () => {
    h.roles.get("role_executive")!.archivedAt = new Date("2026-11-01");
    await expect(give(OWNER, "s-op", null)).resolves.toEqual({ roleName: null });
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ after: { roleId: null } });
  });
});

describe("setStaffLevel", () => {
  const set = (who: Actor, staffId: string, level: Actor["level"]) =>
    staff.setStaffLevel({ staffId, level, actor: who, reason: REASON });

  const reportTo = (id: string, managerId: string) => {
    h.staff.find((p) => p.id === id)!.reportsToId = managerId;
  };

  it("will not demote the last active L0", async () => {
    await expect(set(ENV_OWNER, "s-owner", "lead")).rejects.toThrow("This is the last Super Admin. Make someone else L0 first.");
    h.staff.push(person("s-owner2", "owner", null));
    reportTo("s-lead", "s-owner2");
    reportTo("s-lead2", "s-owner2");
    await expect(set(ENV_OWNER, "s-owner", "lead")).resolves.toBeUndefined();
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ action: "staff.level", after: { level: "lead" } });
  });

  it("lets an L0 demote a paused L0: the active Super Admins stay as they are", async () => {
    h.staff.push(person("s-owner2", "owner", null, { status: "paused" }));
    await expect(set(OWNER, "s-owner2", "lead")).resolves.toBeUndefined();
  });

  it("lets nobody else set a level at or above their own, and refuses no change", async () => {
    await expect(set(LEAD, "s-op", "lead")).rejects.toThrow("You can only set a level below your own (L1).");
    await expect(set(MANAGER, "s-op", "manager")).rejects.toThrow(/below your own \(L2\)/);
    await expect(set(MANAGER, "s-op", "operator")).rejects.toThrow("They are already at that level.");
    reportTo("s-op", "s-lead");
    await expect(set(LEAD, "s-op", "manager")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.level"]);
  });

  it("keeps the reporting line the right way up", async () => {
    await expect(set(LEAD, "s-op", "manager")).rejects.toThrow("Their manager is not above L2. Give them a more senior manager first.");
    await expect(set(LEAD, "s-mgr", "operator")).rejects.toThrow(
      "1 person who reports to them is not below L3. Move them to another manager first.",
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("refuses a promotion that switches on finance the old level clipped, unless an L0 makes it", async () => {
    reportTo("s-op3", "s-lead");
    h.staff.find((p) => p.id === "s-op3")!.roleId = "role_finance";
    await expect(set(LEAD, "s-op3", "manager")).rejects.toThrow(FINANCE_REFUSAL);
    expect(h.mutate).not.toHaveBeenCalled();
    await expect(set(OWNER, "s-op3", "manager")).resolves.toBeUndefined();
  });

  it("refuses a promotion into a bigger standard role the actor does not hold", async () => {
    reportTo("s-op3", "s-lead");
    h.staff.find((p) => p.id === "s-op3")!.roleId = null;
    const narrow = actor("s-lead", "lead", ["people.view", "leads.view", "leads.manage", "access.manage"]);
    await expect(set(narrow, "s-op3", "manager")).rejects.toThrow(
      "You can only give access you hold yourself. At that level they would also get: Edit tutors, Edit students, Manage media, See analytics.",
    );
    expect(h.mutate).not.toHaveBeenCalled();
    await expect(set(LEAD, "s-op3", "manager")).resolves.toBeUndefined();
  });
});

describe("grantCapability", () => {
  const grant = (who: Actor, staffId: string, capability: string, effect: "allow" | "deny", expiresAt: Date | null = null) =>
    staff.grantCapability({ staffId, capability, effect, reason: REASON, expiresAt, grantedBy: who.staffId, actor: who });

  it("lets an L2 block anything on their own team, finance included, but not outside it", async () => {
    await expect(grant(MANAGER, "s-op", "money.view", "deny")).resolves.toBeUndefined();
    await expect(grant(MANAGER, "s-deep", "settings.manage", "deny")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.deny", "staff.deny"]);
    await expect(grant(MANAGER, "s-op3", "leads.manage", "deny")).rejects.toThrow(/own team/);
  });

  it("refuses finance from an L1, and lets an L0 give it", async () => {
    await expect(grant(LEAD, "s-op", "money.view", "allow")).rejects.toThrow(FINANCE_REFUSAL);
    await expect(grant(LEAD, "s-op", "pii.reveal", "allow")).rejects.toThrow("You can only give access you hold yourself.");
    await expect(grant(OWNER, "s-op", "money.view", "allow")).resolves.toBeUndefined();
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ action: "staff.grant", after: { capability: "money.view", effect: "allow" } });
  });

  it("refuses a capability that does not exist", async () => {
    await expect(grant(OWNER, "s-op", "money.everything", "allow")).rejects.toThrow("That is not a known capability.");
  });

  it("treats re-blocking with a sooner end as lifting the block", async () => {
    const soon = new Date(Date.now() + 60_000);
    const later = new Date(Date.now() + 86_400_000);
    h.grants.set("s-op:money.approve", { effect: "deny", expiresAt: null });
    h.grants.set("s-op:pii.reveal", { effect: "deny", expiresAt: later });
    await expect(grant(LEAD, "s-op", "money.approve", "deny", soon)).rejects.toThrow(FINANCE_REFUSAL);
    await expect(grant(MANAGER, "s-op", "pii.reveal", "deny", soon)).rejects.toThrow("You can only give access you hold yourself.");
    expect(h.mutate).not.toHaveBeenCalled();

    // Keeping it, making it longer, or re-blocking one that has lapsed only takes access away.
    await expect(grant(LEAD, "s-op", "money.approve", "deny")).resolves.toBeUndefined();
    await expect(grant(MANAGER, "s-op", "pii.reveal", "deny", new Date(later.getTime() + 1))).resolves.toBeUndefined();
    h.grants.set("s-op:money.approve", { effect: "deny", expiresAt: new Date("2026-01-01") });
    await expect(grant(LEAD, "s-op", "money.approve", "deny", soon)).resolves.toBeUndefined();
    // An L0 may lift anything, so may shorten anything.
    h.grants.set("s-op:money.approve", { effect: "deny", expiresAt: null });
    await expect(grant(OWNER, "s-op", "money.approve", "deny", soon)).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.deny", "staff.deny", "staff.deny", "staff.deny"]);
  });
});

describe("addScope", () => {
  const add = (who: Actor, staffId: string, kind: "city" | "country", refId: string) =>
    staff.addScope({ staffId, kind, refId, actor: who, reason: REASON });

  it("keeps a territory-bound actor's additions inside their own territory", async () => {
    const mumbaiManager = { ...MANAGER, scopes: [{ kind: "city", refId: "mumbai" }] };
    await expect(add(mumbaiManager, "s-op", "country", "IN")).rejects.toThrow("You can only give access to places inside your own territory.");
    await expect(add(mumbaiManager, "s-op", "city", "delhi")).rejects.toThrow(/inside your own territory/);
    expect(h.mutate).not.toHaveBeenCalled();
    await expect(add(mumbaiManager, "s-op", "city", "mumbai")).resolves.toBeUndefined();
    await expect(add(MANAGER, "s-op", "city", "delhi")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.scope.add", "staff.scope.add"]);
  });
});

describe("revokeCapability", () => {
  const revoke = (who: Actor, staffId: string, capability: string) =>
    staff.revokeCapability({ staffId, capability, actor: who, reason: REASON });

  it("treats lifting a block as giving the access back", async () => {
    h.grants.set("s-op:pii.reveal", { effect: "deny" });
    h.grants.set("s-op:money.view", { effect: "deny" });
    h.grants.set("s-op:leads.manage", { effect: "deny" });
    await expect(revoke(MANAGER, "s-op", "pii.reveal")).rejects.toThrow("You can only give access you hold yourself.");
    await expect(revoke(LEAD, "s-op", "money.view")).rejects.toThrow(FINANCE_REFUSAL);
    await expect(revoke(MANAGER, "s-op", "leads.manage")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.deny.lift"]);
  });

  it("lets anyone who may manage the person take a grant away", async () => {
    h.grants.set("s-op:classroom.watch", { effect: "allow" });
    await expect(revoke(MANAGER, "s-op", "classroom.watch")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.revoke"]);
    await expect(revoke(MANAGER, "s-op", "tutors.verify")).rejects.toThrow("They have no grant or block for that permission.");
  });
});

describe("setStaffReach", () => {
  const reach = (who: Actor, staffId: string, value: string) => staff.setStaffReach({ staffId, reach: value, actor: who, reason: REASON });

  it("never lets someone give reach wider than their own", async () => {
    await expect(reach(MANAGER, "s-op", "all")).rejects.toThrow(/as wide as your own \(their team's records\)/);
    await expect(reach(MANAGER, "s-op", "team")).resolves.toBeUndefined();
    await expect(reach(LEAD, "s-op", "all")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.reach", "staff.reach"]);
  });

  it("refuses an unknown reach, no change, and an L0 target", async () => {
    await expect(reach(LEAD, "s-op", "everyone")).rejects.toThrow("Pick all records, their team's, or only their own.");
    await expect(reach(LEAD, "s-op", "own")).rejects.toThrow("That is already their record access.");
    h.staff.push(person("s-owner2", "owner", null));
    await expect(reach(OWNER, "s-owner2", "own")).rejects.toThrow("A Super Admin always sees every record.");
    expect(h.mutate).not.toHaveBeenCalled();
  });
});

describe("offboardStaff", () => {
  it("will not offboard the last active L0", async () => {
    await expect(staff.offboardStaff({ staffId: "s-owner", actor: ENV_OWNER, reason: REASON })).rejects.toThrow(
      "This is the last Super Admin. Make someone else L0 first.",
    );
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("offboards someone the actor may manage", async () => {
    await expect(staff.offboardStaff({ staffId: "s-op", actor: MANAGER, reason: REASON })).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.offboard"]);
    await expect(staff.offboardStaff({ staffId: "s-op3", actor: MANAGER, reason: REASON })).rejects.toThrow(/own team/);
  });
});

describe("updateStaffName", () => {
  const rename = (who: Actor, staffId: string) =>
    staff.updateStaffName({ staffId, firstName: "Asha", lastName: "Rao", jobTitle: "Counsellor", actor: who, reason: REASON });

  it("lets anyone fix their own name, and nobody else's without the hierarchy", async () => {
    await expect(rename(OPERATOR, "s-op")).resolves.toBeUndefined();
    expect(actions()).toEqual(["staff.name"]);
    await expect(rename(OPERATOR, "s-deep")).rejects.toThrow(/below your own level/);
    await expect(rename(MANAGER, "s-deep")).resolves.toBeUndefined();
  });
});
