// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Roles are created, re-shaped and archived by a Super Admin only, under a
 * name no other role has in any case. The role table is in memory; `mutate`
 * runs the write against it so the returned summary is what a screen shows.
 */

type Role = {
  id: string;
  name: string;
  description: string | null;
  capabilities: string[];
  isSystem: boolean;
  archivedAt: Date | null;
  updatedAt: Date;
};
type NameWhere = { name: { equals: string; mode?: string }; id?: { not: string } };

const h = vi.hoisted(() => ({
  roles: [] as Role[],
  holders: new Map<string, number>(),
  failure: null as unknown,
  audits: [] as Array<{ action: string; metadata?: unknown }>,
}));

const sameName = (a: string, where: NameWhere["name"]) =>
  where.mode === "insensitive" ? a.toLowerCase() === where.equals.toLowerCase() : a === where.equals;

vi.mock("../audit", () => ({
  mutate: async (input: { action: string; metadata?: unknown; run: (tx: unknown) => Promise<unknown> }) => {
    h.audits.push({ action: input.action, metadata: input.metadata });
    return input.run({
      accessRole: {
        create: async ({ data }: { data: Partial<Role> }) => {
          const row = { id: "role_new", isSystem: false, archivedAt: null, updatedAt: new Date(), ...data } as Role;
          h.roles.push(row);
          return row;
        },
        update: async ({ where, data }: { where: { id: string }; data: Partial<Role> }) => {
          const row = h.roles.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      },
    });
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    accessRole: {
      findMany: async ({ where }: { where: { archivedAt?: null } }) => {
        if (h.failure) throw h.failure;
        return h.roles.filter((r) => !("archivedAt" in where) || r.archivedAt === null);
      },
      findUnique: async ({ where }: { where: { id: string } }) => h.roles.find((r) => r.id === where.id) ?? null,
      findFirst: async ({ where }: { where: NameWhere }) =>
        h.roles.find((r) => sameName(r.name, where.name) && r.id !== where.id?.not) ?? null,
      count: async () => h.roles.length,
    },
    staffMember: {
      groupBy: async () => [...h.holders].map(([roleId, all]) => ({ roleId, _count: { _all: all } })),
      count: async ({ where }: { where: { roleId: string } }) => h.holders.get(where.roleId) ?? 0,
    },
  },
}));

const { CAPABILITIES } = await import("../capabilities");
const { archiveRole, createRole, listRoles, restoreRole, updateRole } = await import("../roles");

type Actor = Parameters<typeof createRole>[0]["actor"];
const OWNER: Actor = { staffId: "s-owner", level: "owner", capabilities: new Set(CAPABILITIES) };
const LEAD: Actor = { staffId: "s-lead", level: "lead", capabilities: new Set(CAPABILITIES) };
const REASON = "Splitting the admissions desk";
const L0_ONLY = "Only a Super Admin (L0) can create or change roles.";

const role = (id: string, name: string, capabilities: string[], archivedAt: Date | null = null): Role => ({
  id,
  name,
  description: null,
  capabilities,
  isSystem: true,
  archivedAt,
  updatedAt: new Date("2026-12-01"),
});

beforeEach(() => {
  h.roles = [
    role("role_manager", "Manager", ["people.view", "leads.view"]),
    role("role_finance", "Finance & Accounts", ["people.view", "money.view"]),
    role("role_old", "Old desk", ["leads.view"], new Date("2026-11-01")),
  ];
  h.holders = new Map([["role_manager", 2]]);
  h.failure = null;
  h.audits = [];
});

describe("who may change roles", () => {
  it("refuses everyone below L0, before touching anything", async () => {
    const input = { name: "Desk", description: "", capabilities: ["leads.view"], actor: LEAD, reason: REASON };
    await expect(createRole(input)).rejects.toThrow(L0_ONLY);
    await expect(updateRole({ ...input, roleId: "role_manager" })).rejects.toThrow(L0_ONLY);
    await expect(archiveRole({ roleId: "role_old", actor: LEAD, reason: REASON })).rejects.toThrow(L0_ONLY);
    await expect(restoreRole({ roleId: "role_old", actor: LEAD, reason: REASON })).rejects.toThrow(L0_ONLY);
    expect(h.audits).toEqual([]);
  });
});

describe("createRole", () => {
  const create = (name: string, capabilities: string[], description = "") =>
    createRole({ name, description, capabilities, actor: OWNER, reason: REASON });

  it("refuses a name another role has, in any case and spacing", async () => {
    await expect(create("  manager ", ["leads.view"])).rejects.toThrow("Another role already has that name.");
    await expect(create("FINANCE  &  accounts", ["leads.view"])).rejects.toThrow("Another role already has that name.");
    // An archived role still holds its name.
    await expect(create("old desk", ["leads.view"])).rejects.toThrow("Another role already has that name.");
    expect(h.audits).toEqual([]);
  });

  it("refuses an unknown capability, and a role with none", async () => {
    await expect(create("Desk", ["leads.view", "money.everything"])).rejects.toThrow("Not a known permission: money.everything.");
    await expect(create("Desk", [])).rejects.toThrow("Tick at least one permission.");
  });

  it("stores the capabilities once each, in the catalogue's order", async () => {
    const created = await create("Front  desk", ["convos.view", "leads.view", "convos.view", "money.view"]);
    expect(created).toMatchObject({
      name: "Front desk",
      capabilities: ["leads.view", "money.view", "convos.view"],
      memberCount: 0,
      containsFinance: true,
    });
    expect(h.audits.map((a) => a.action)).toEqual(["role.create"]);
  });
});

describe("updateRole", () => {
  const update = (roleId: string, name: string, capabilities: string[], description = "") =>
    updateRole({ roleId, name, description, capabilities, actor: OWNER, reason: REASON });

  it("refuses another role's name, but lets a role change the case of its own", async () => {
    await expect(update("role_manager", "finance & ACCOUNTS", ["leads.view"])).rejects.toThrow("Another role already has that name.");
    const renamed = await update("role_manager", "MANAGER", ["people.view", "leads.view"]);
    expect(renamed.changed).toEqual(["name"]);
  });

  it("names what changed, and who it applies to", async () => {
    const { role: saved, changed } = await update("role_manager", "Manager", ["leads.view", "convos.send"], "Runs a team.");
    expect(changed).toEqual(["description", "permissions"]);
    expect(saved).toMatchObject({ capabilities: ["leads.view", "convos.send"], memberCount: 2 });
    expect(h.audits[0]!.metadata).toEqual({
      changed: ["description", "permissions"],
      added: ["convos.send"],
      removed: ["people.view"],
    });
  });

  it("refuses no change, no permissions, and a role that is gone", async () => {
    await expect(update("role_manager", "Manager", ["leads.view", "people.view"])).rejects.toThrow("Nothing changed.");
    await expect(update("role_manager", "Manager", [])).rejects.toThrow(/To retire a role, archive it/);
    await expect(update("role_gone", "Gone", ["leads.view"])).rejects.toThrow("That role no longer exists.");
    expect(h.audits).toEqual([]);
  });
});

describe("archiveRole and restoreRole", () => {
  it("refuses to archive a role people still hold", async () => {
    await expect(archiveRole({ roleId: "role_manager", actor: OWNER, reason: REASON })).rejects.toThrow(
      "2 people hold this role. Give them another role first.",
    );
    h.holders.set("role_manager", 1);
    await expect(archiveRole({ roleId: "role_manager", actor: OWNER, reason: REASON })).rejects.toThrow(/^1 person holds/);
    expect(h.audits).toEqual([]);
  });

  it("archives a role nobody holds, once, and restores it", async () => {
    await archiveRole({ roleId: "role_finance", actor: OWNER, reason: REASON });
    expect(h.roles.find((r) => r.id === "role_finance")!.archivedAt).toBeInstanceOf(Date);
    await expect(archiveRole({ roleId: "role_finance", actor: OWNER, reason: REASON })).rejects.toThrow("already archived");
    await restoreRole({ roleId: "role_finance", actor: OWNER, reason: REASON });
    expect(h.roles.find((r) => r.id === "role_finance")!.archivedAt).toBeNull();
    await expect(restoreRole({ roleId: "role_finance", actor: OWNER, reason: REASON })).rejects.toThrow("not archived");
    expect(h.audits.map((a) => a.action)).toEqual(["role.archive", "role.restore"]);
  });
});

describe("listRoles", () => {
  it("lists live roles by name with their holders, archived last when asked for", async () => {
    const live = await listRoles();
    expect(live.ready).toBe(true);
    expect(live.roles.map((r) => [r.name, r.memberCount, r.containsFinance])).toEqual([
      ["Finance & Accounts", 0, true],
      ["Manager", 2, false],
    ]);
    expect((await listRoles({ includeArchived: true })).roles.map((r) => r.id)).toEqual([
      "role_finance",
      "role_manager",
      "role_old",
    ]);
  });

  it("drops a capability string this build does not know", async () => {
    h.roles[0]!.capabilities.push("leads.export_all");
    expect((await listRoles()).roles.find((r) => r.id === "role_manager")!.capabilities).toEqual(["people.view", "leads.view"]);
  });

  it("answers ready: false before the migration, instead of failing the page", async () => {
    h.failure = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    expect(await listRoles()).toEqual({ ready: false, roles: [] });
    h.failure = Object.assign(new Error("column does not exist"), { code: "P2022" });
    expect(await listRoles()).toEqual({ ready: false, roles: [] });
  });

  it("answers ready: false for a schema pushed without the seeded roles, but not when every role is archived", async () => {
    h.roles = h.roles.map((r) => ({ ...r, archivedAt: new Date("2026-11-01") }));
    expect(await listRoles()).toEqual({ ready: true, roles: [] });
    h.roles = [];
    expect(await listRoles()).toEqual({ ready: false, roles: [] });
    // The roles screens ask for archived roles too. Reading "ready" there offered
    // "New role" on an unseeded database, before the seeded roles existed.
    expect(await listRoles({ includeArchived: true })).toEqual({ ready: false, roles: [] });
  });

  it("does not hide any other failure behind that", async () => {
    h.failure = Object.assign(new Error("connection refused"), { code: "P1001" });
    await expect(listRoles()).rejects.toThrow("connection refused");
  });
});
