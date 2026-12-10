// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * staff.ts on a database the phase17 migration has not reached. Any read or
 * write that names roleId, dataReach, role or effect fails there with P2022,
 * and so does an `include`, which reads every column of the row. The stand-in
 * database below fails exactly like that, so these tests pass only if the
 * fallback paths name the old columns and nothing else.
 */

const NEW_COLUMNS = new Set(["roleId", "dataReach", "role", "effect"]);

/**
 * Does this select/data name a phase17 column, on the row or its grants? Not
 * deeper: TeamMember has an old `role` column of its own.
 */
function namesNewColumn(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const grants = (value as { grants?: { select?: object } }).grants?.select ?? {};
  return [...Object.keys(value), ...Object.keys(grants)].some((key) => NEW_COLUMNS.has(key));
}

const h = vi.hoisted(() => ({
  migrated: false,
  reads: [] as Array<Record<string, unknown>>,
  writes: [] as Array<{ op: string; args: Record<string, unknown> }>,
  audits: [] as Array<{ action: string; before?: unknown; after?: unknown }>,
  grant: { id: "g-1" } as { id: string } | null,
}));

function guard(args: Record<string, unknown>): void {
  if (h.migrated) return;
  if ("include" in args || namesNewColumn(args.select) || namesNewColumn(args.data) || namesNewColumn(args.create) || namesNewColumn(args.update)) {
    throw Object.assign(new Error("The column `roleId` does not exist in the current database."), { code: "P2022" });
  }
}

function row(id: string, level: string) {
  return {
    id,
    userId: `u-${id}`,
    level,
    jobTitle: null,
    status: "active",
    reportsToId: null,
    photoUrl: null,
    lastSeenAt: null,
    user: { username: id, email: `${id}@ibgram.com`, firstName: null, lastName: null },
    grants: [],
    scopes: [],
    memberships: [],
  };
}
const ROWS = [row("s-owner", "owner"), row("s-op", "operator")];

vi.mock("../audit", () => ({
  mutate: async (input: { action: string; before?: unknown; after?: unknown; run: (tx: unknown) => Promise<unknown> }) => {
    h.audits.push({ action: input.action, before: input.before, after: input.after });
    return input.run({
      user: { findFirst: async () => null, create: async () => ({ id: "u-new" }) },
      staffMember: {
        create: async (args: Record<string, unknown>) => {
          h.writes.push({ op: "staffMember.create", args });
          guard(args);
          return { ...row("s-new", "operator"), ...(args.data as object), user: { username: "asha", email: "asha@ibgram.com", firstName: null, lastName: null } };
        },
      },
      staffGrant: {
        upsert: async (args: Record<string, unknown>) => {
          h.writes.push({ op: "staffGrant.upsert", args });
          guard(args);
          return { id: "g-1" };
        },
        deleteMany: async () => ({ count: 1 }),
      },
    });
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: {
      findMany: async (args: Record<string, unknown>) => {
        h.reads.push(args);
        guard(args);
        return ROWS;
      },
      findUnique: async (args: Record<string, unknown> & { where: { id: string } }) => {
        h.reads.push(args);
        guard(args);
        return ROWS.find((r) => r.id === args.where.id) ?? null;
      },
    },
    staffGrant: {
      findUnique: async (args: Record<string, unknown>) => {
        guard(args);
        return h.grant;
      },
    },
    accessRole: {
      count: async () => {
        if (h.migrated) return 10;
        throw Object.assign(new Error('The table "AccessRole" does not exist'), { code: "P2021" });
      },
    },
    teamMember: { findMany: async () => [] },
  },
}));

const { CAPABILITIES, defaultRoleCapabilities } = await import("../capabilities");
const { resetRolesSeededForTests } = await import("../role-columns");
const staff = await import("../staff");

type Actor = Parameters<typeof staff.assertMayManage>[0];
const OWNER: Actor = { staffId: "s-owner", level: "owner", capabilities: new Set(CAPABILITIES) };
const REASON = "Covering the Mumbai desk";
const EXECUTIVE = [...defaultRoleCapabilities("role_executive")].sort();

beforeEach(() => {
  resetRolesSeededForTests();
  h.migrated = false;
  h.reads = [];
  h.writes = [];
  h.audits = [];
  h.grant = { id: "g-1" };
});

describe("reading staff before the migration", () => {
  it("retries listStaff with the old columns by name, and gives everyone their level's standard role", async () => {
    const list = await staff.listStaff();

    expect(h.reads).toHaveLength(2);
    expect(h.reads.every((read) => !("include" in read))).toBe(true);
    expect(namesNewColumn(h.reads[1]!.select)).toBe(false);
    const op = list.find((s) => s.staffId === "s-op")!;
    expect(op).toMatchObject({ rolesReady: false, roleId: null, roleName: null, dataReach: "all" });
    expect([...op.capabilities].sort()).toEqual(EXECUTIVE);
  });

  it("does the same for getStaff", async () => {
    const op = await staff.getStaff("s-op");
    expect(h.reads).toHaveLength(2);
    expect(op).toMatchObject({ staffId: "s-op", rolesReady: false });
    expect([...op!.capabilities].sort()).toEqual(EXECUTIVE);
  });
});

describe("writing staff before the migration", () => {
  it("adds a person with no role or reach, reading back only the old columns", async () => {
    const created = await staff.addStaff({
      email: "asha@ibgram.com",
      username: "asha",
      level: "operator",
      password: "a long enough password",
      reason: REASON,
    });

    const create = h.writes.find((w) => w.op === "staffMember.create")!.args;
    expect(create).not.toHaveProperty("include");
    expect(namesNewColumn(create.data)).toBe(false);
    expect(namesNewColumn(create.select)).toBe(false);
    expect([...created.capabilities].sort()).toEqual(EXECUTIVE);
  });

  it("grants without the effect column, and still audits it as an allow", async () => {
    await expect(
      staff.grantCapability({ staffId: "s-op", capability: "classroom.watch", reason: REASON, grantedBy: "owner", actor: OWNER }),
    ).resolves.toBeUndefined();

    const upsert = h.writes[0]!.args as { create: object; update: object; select: object };
    expect(upsert.create).not.toHaveProperty("effect");
    expect(upsert.update).not.toHaveProperty("effect");
    expect(upsert.select).toEqual({ id: true });
    expect(h.audits[0]).toMatchObject({ action: "staff.grant", after: { capability: "classroom.watch", effect: "allow" } });
  });

  it("writes the effect once roles are set up, and always for a block", async () => {
    h.migrated = true;
    await staff.grantCapability({ staffId: "s-op", capability: "classroom.watch", reason: REASON, grantedBy: "owner", actor: OWNER });
    await staff.grantCapability({ staffId: "s-op", capability: "convos.send", effect: "deny", reason: REASON, grantedBy: "owner", actor: OWNER });

    const [allow, deny] = h.writes.map((w) => w.args as { create: { effect?: string }; update: { effect?: string } });
    expect(allow!.create.effect).toBe("allow");
    expect(deny!.create.effect).toBe("deny");
    expect(deny!.update.effect).toBe("deny");
  });

  it("removes a grant without reading the effect column, as an allow", async () => {
    await expect(staff.revokeCapability({ staffId: "s-op", capability: "classroom.watch", actor: OWNER, reason: REASON })).resolves.toBeUndefined();
    expect(h.audits[0]).toMatchObject({ action: "staff.revoke", before: { capability: "classroom.watch", effect: "allow" } });

    h.grant = null;
    await expect(staff.revokeCapability({ staffId: "s-op", capability: "classroom.watch", actor: OWNER, reason: REASON })).rejects.toThrow(
      "They have no grant or block for that permission.",
    );
  });

  it("fails loudly on anything but a missing column", async () => {
    h.migrated = true;
    const { prisma } = await import("@/lib/db");
    vi.spyOn(prisma.staffMember, "findMany").mockRejectedValueOnce(Object.assign(new Error("Can't reach database server"), { code: "P1001" }));
    await expect(staff.listStaff()).rejects.toThrow("Can't reach database server");
  });
});
