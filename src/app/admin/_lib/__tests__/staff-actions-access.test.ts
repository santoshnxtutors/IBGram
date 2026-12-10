// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Adding a person is where the hierarchy is easiest to walk around: whoever
 * adds someone picks their level, role, record reach and manager in one go.
 * The real addPersonAction, staff.ts and roles.ts run; the gate, the database
 * and the audit spine are stand-ins, and `h.created` is the StaffMember row
 * that would have been written.
 */

type Ctx = {
  staffId: string;
  username: string;
  level: string;
  capabilities: Set<string>;
  reach: { mode: string; staffIds: string[]; teamIds: string[] };
  scopes: Array<{ kind: string; refId: string; endedAt?: Date | null }>;
};
type RoleRow = { id: string; name: string; description: string | null; capabilities: string[]; isSystem: boolean; archivedAt: Date | null; updatedAt: Date };

const h = vi.hoisted(() => ({
  ctx: null as unknown as Ctx,
  roles: [] as RoleRow[],
  rolesMissing: false,
  staff: [] as Array<{ id: string; level: string; reportsToId: string | null; status: string }>,
  user: null as null | { username: string; email: string; firstName: string | null; lastName: string | null },
  created: null as null | Record<string, unknown>,
  scopes: null as null | unknown[],
  audits: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../access", () => {
  class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  }
  return {
    AccessDeniedError,
    requireConfirmed: async (capability: string, reason: string) => {
      if ((reason ?? "").trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
      return h.ctx;
    },
    requireCapability: async () => h.ctx,
  };
});
vi.mock("../audit", () => ({
  mutate: async (input: { action: string; run: (tx: unknown) => Promise<unknown> }) => {
    h.audits.push(input.action);
    return input.run({
      user: {
        findFirst: async () => null,
        create: async ({ data }: { data: NonNullable<typeof h.user> }) => {
          h.user = data;
          return { id: "u-new" };
        },
      },
      staffMember: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          h.created = data;
          const role = h.roles.find((r) => r.id === data.roleId) ?? null;
          return {
            id: "s-new",
            jobTitle: null,
            photoUrl: null,
            lastSeenAt: null,
            ...data,
            role,
            user: h.user,
            grants: [],
            scopes: [],
            memberships: [],
          };
        },
      },
      staffScope: {
        createMany: async ({ data }: { data: unknown[] }) => {
          h.scopes = data;
          return { count: data.length };
        },
      },
    });
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    accessRole: {
      findMany: async ({ where }: { where: { archivedAt?: null } }) => {
        if (h.rolesMissing) throw Object.assign(new Error('relation "AccessRole" does not exist'), { code: "P2021" });
        return h.roles.filter((r) => !("archivedAt" in where) || r.archivedAt === null);
      },
    },
    staffMember: {
      groupBy: async () => [],
      findMany: async () => h.staff,
    },
  },
}));

const { CAPABILITIES, DEFAULT_ROLES, defaultRoleCapabilities } = await import("../capabilities");
const { FINANCE_REFUSAL } = await import("../access-rules");
const { addPersonAction } = await import("../staff-actions");

const ctx = (staffId: string, level: string, capabilities: readonly string[], reach = "all"): Ctx => ({
  staffId,
  username: staffId,
  level,
  capabilities: new Set(capabilities),
  reach: { mode: reach, staffIds: [staffId], teamIds: [] },
  scopes: [],
});
const OWNER = ctx("s-owner", "owner", CAPABILITIES);
const LEAD = ctx("s-lead", "lead", [...defaultRoleCapabilities("role_senior_admin"), "access.manage", "people.add"]);
const MANAGER = ctx("s-mgr", "manager", [...defaultRoleCapabilities("role_manager"), "access.manage", "people.add"], "team");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  const all = {
    reason: "New hire for the Gurgaon desk",
    email: "asha@ibgram.com",
    username: "asha",
    firstName: "Asha",
    password: "a long enough password",
    ...fields,
  };
  for (const [key, value] of Object.entries(all)) data.set(key, value);
  return data;
}

const refused = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) });

beforeEach(() => {
  h.roles = [
    ...DEFAULT_ROLES.map((role) => ({
      ...role,
      capabilities: [...role.capabilities],
      isSystem: true,
      archivedAt: null,
      updatedAt: new Date("2026-12-01"),
    })),
    {
      id: "role_old",
      name: "Old desk",
      description: null,
      capabilities: ["leads.view"],
      isSystem: false,
      archivedAt: new Date("2026-11-01"),
      updatedAt: new Date("2026-11-01"),
    },
  ];
  h.rolesMissing = false;
  h.staff = [
    { id: "s-owner", level: "owner", reportsToId: null, status: "active" },
    { id: "s-lead", level: "lead", reportsToId: "s-owner", status: "active" },
    { id: "s-mgr", level: "manager", reportsToId: "s-lead", status: "active" },
    { id: "s-mgr2", level: "manager", reportsToId: "s-lead", status: "active" },
    { id: "s-gone", level: "lead", reportsToId: "s-owner", status: "offboarded" },
  ];
  h.user = null;
  h.created = null;
  h.scopes = null;
  h.audits = [];
});

describe("addPersonAction", () => {
  it("puts someone an L2 adds in the L2's own team, whatever manager the form names", async () => {
    h.ctx = MANAGER;
    const result = await addPersonAction(
      form({ level: "operator", roleId: "role_executive", dataReach: "own", reportsToId: "s-mgr2" }),
    );
    expect(result).toEqual({ ok: true, message: "asha can now sign in as L3 · Executive, Executive." });
    expect(h.created).toMatchObject({ level: "operator", roleId: "role_executive", dataReach: "own", reportsToId: "s-mgr" });
  });

  it("never gives record reach wider than the adder's own", async () => {
    h.ctx = MANAGER;
    expect(await addPersonAction(form({ level: "operator", roleId: "role_executive", dataReach: "all" }))).toEqual(
      refused(/as wide as your own \(their team's records\)/),
    );
    expect(await addPersonAction(form({ level: "operator", roleId: "role_executive", dataReach: "everyone" }))).toEqual(
      refused("Pick whose records they see."),
    );
    expect(h.audits).toEqual([]);
  });

  it("never gives a role beyond the adder, and never finance below L0", async () => {
    h.ctx = MANAGER;
    expect(await addPersonAction(form({ level: "operator", roleId: "role_tutor_success", dataReach: "own" }))).toEqual(
      refused(/^You can only give access you hold yourself/),
    );
    h.ctx = LEAD;
    expect(await addPersonAction(form({ level: "operator", roleId: "role_finance", dataReach: "own" }))).toEqual(
      refused(FINANCE_REFUSAL),
    );
    expect(h.audits).toEqual([]);
  });

  it("wants a live role for everyone below L0", async () => {
    h.ctx = LEAD;
    expect(await addPersonAction(form({ level: "operator", roleId: "" }))).toEqual(
      refused("Pick a role: it decides what they can do."),
    );
    expect(await addPersonAction(form({ level: "operator", roleId: "role_old" }))).toEqual(
      refused("That role no longer exists. Pick another."),
    );
  });

  it("lets an L0 add an L0, who holds no role and sees every record", async () => {
    h.ctx = OWNER;
    const result = await addPersonAction(form({ level: "owner", roleId: "role_executive", dataReach: "own" }));
    expect(result).toEqual({ ok: true, message: "asha can now sign in as L0 · Super Admin." });
    expect(h.created).toMatchObject({ level: "owner", roleId: null, dataReach: "all" });
  });

  it("refuses the legacy viewer level, and any level at or above the adder's", async () => {
    h.ctx = OWNER;
    expect(await addPersonAction(form({ level: "viewer", roleId: "role_read_only" }))).toEqual(
      refused("Pick a level from the list: L0, L1, L2 or L3."),
    );
    h.ctx = LEAD;
    expect(await addPersonAction(form({ level: "lead", roleId: "role_support" }))).toEqual(
      refused("You can only add someone below your own level."),
    );
    h.ctx = MANAGER;
    expect(await addPersonAction(form({ level: "manager", roleId: "role_executive" }))).toEqual(
      refused("You can only add someone below your own level."),
    );
  });

  it("starts them on their level's reach when none is picked", async () => {
    h.ctx = LEAD;
    expect((await addPersonAction(form({ level: "manager", roleId: "role_manager" }))).ok).toBe(true);
    expect(h.created).toMatchObject({ dataReach: "team", reportsToId: null });
  });

  it("wants a manager who is still here and more senior than the level given", async () => {
    h.ctx = LEAD;
    expect(await addPersonAction(form({ level: "manager", roleId: "role_manager", reportsToId: "s-mgr2" }))).toEqual(
      refused("Their manager must be more senior than the level you are giving them."),
    );
    expect(await addPersonAction(form({ level: "manager", roleId: "role_manager", reportsToId: "s-gone" }))).toEqual(
      refused("Pick a manager from the list."),
    );
    expect((await addPersonAction(form({ level: "operator", roleId: "role_support", reportsToId: "s-mgr2" }))).ok).toBe(true);
    expect(h.created).toMatchObject({ reportsToId: "s-mgr2" });
  });

  it("before the migration asks for no role and writes none", async () => {
    h.rolesMissing = true;
    h.ctx = LEAD;
    expect(await addPersonAction(form({ level: "operator" }))).toEqual({
      ok: true,
      message: "asha can now sign in as L3 · Executive.",
    });
    expect(h.created).not.toHaveProperty("roleId");
    expect(h.created).not.toHaveProperty("dataReach");
  });

  it("wants Add a person as well as Change access", async () => {
    h.ctx = { ...LEAD, capabilities: new Set([...LEAD.capabilities].filter((c) => c !== "people.add")) };
    expect(await addPersonAction(form({ level: "operator", roleId: "role_support" }))).toEqual(
      refused("You need the Add a person permission to add someone. Ask a Super Admin."),
    );
    expect(h.audits).toEqual([]);
  });

  it("starts someone a territory-bound adder adds on the adder's own territory", async () => {
    h.ctx = { ...MANAGER, scopes: [{ kind: "city", refId: "mumbai" }, { kind: "city", refId: "pune", endedAt: new Date("2026-01-01") }] };
    expect((await addPersonAction(form({ level: "operator", roleId: "role_executive", dataReach: "own" }))).ok).toBe(true);
    expect(h.scopes).toEqual([{ staffId: "s-new", kind: "city", refId: "mumbai" }]);

    // Scoped, but nothing in force: no territory to pass on, and none would mean everywhere.
    h.scopes = null;
    h.ctx = { ...MANAGER, scopes: [{ kind: "city", refId: "pune", endedAt: new Date("2026-01-01") }] };
    expect(await addPersonAction(form({ level: "operator", roleId: "role_executive", dataReach: "own" }))).toEqual(
      refused("Your territory has ended, so you cannot add people. Ask a Super Admin."),
    );
    expect(h.scopes).toBeNull();
  });

  it("wants a real reason", async () => {
    h.ctx = OWNER;
    expect(await addPersonAction(form({ level: "operator", roleId: "role_executive", reason: "hire" }))).toEqual(
      refused("Write a reason of at least 8 characters before confirming."),
    );
  });
});
