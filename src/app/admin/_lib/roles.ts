import "server-only";

import { prisma } from "@/lib/db";
import { mutate } from "./audit";
import { type Capability, CAPABILITIES, containsFinance, isCapability } from "./capabilities";
import { type AccessActor, roleEditRefusal } from "./access-rules";
import { StaffError } from "./staff";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";

/**
 * Access roles: named bundles of capabilities a person holds one of.
 *
 * Only a Super Admin (L0) creates, renames, re-shapes or archives a role —
 * changing a role changes the access of everyone who holds it, on their next
 * click. Every change is an audit row with the before and after.
 */

export type RoleSummary = {
  id: string;
  name: string;
  description: string | null;
  capabilities: Capability[];
  isSystem: boolean;
  archivedAt: Date | null;
  updatedAt: Date;
  /** People (not offboarded) who hold it. */
  memberCount: number;
  containsFinance: boolean;
};

export type RoleList = { ready: true; roles: RoleSummary[] } | { ready: false; roles: [] };

const ROLE_FIELDS = {
  id: true,
  name: true,
  description: true,
  capabilities: true,
  isSystem: true,
  archivedAt: true,
  updatedAt: true,
} as const;

function summarise(
  row: {
    id: string;
    name: string;
    description: string | null;
    capabilities: string[];
    isSystem: boolean;
    archivedAt: Date | null;
    updatedAt: Date;
  },
  memberCount: number,
): RoleSummary {
  const capabilities = row.capabilities.filter(isCapability);
  return { ...row, capabilities, memberCount, containsFinance: containsFinance(capabilities) };
}

/**
 * Every role, live ones first then by name. `ready: false` before the phase17
 * migration, so a screen can say so instead of failing.
 */
export async function listRoles(options: { includeArchived?: boolean } = {}): Promise<RoleList> {
  try {
    const [rows, counts] = await Promise.all([
      prisma.accessRole.findMany({
        where: options.includeArchived ? {} : { archivedAt: null },
        select: ROLE_FIELDS,
        orderBy: [{ name: "asc" }],
      }),
      prisma.staffMember.groupBy({
        by: ["roleId"],
        where: { roleId: { not: null }, status: { not: "offboarded" } },
        _count: { _all: true },
      }),
    ]);
    // No roles at all: the phase17 data step has not run (a pushed schema).
    // With or without archived ones: the roles screens ask with, and must not
    // offer "New role" there (one role makes rolesSeeded true for everyone).
    if (rows.length === 0) {
      const any = await prisma.accessRole.count();
      if (any === 0) return { ready: false, roles: [] };
    }
    const byRole = new Map(counts.map((c) => [c.roleId, c._count._all]));
    const roles = rows
      .map((row) => summarise(row, byRole.get(row.id) ?? 0))
      .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.name.localeCompare(b.name));
    return { ready: true, roles };
  } catch (error) {
    if (isMissingTableError(error) || isMissingColumnError(error)) return { ready: false, roles: [] };
    throw error;
  }
}

export async function getRole(roleId: string): Promise<RoleSummary | null> {
  const row = await prisma.accessRole.findUnique({ where: { id: roleId }, select: ROLE_FIELDS });
  if (!row) return null;
  const memberCount = await prisma.staffMember.count({ where: { roleId, status: { not: "offboarded" } } });
  return summarise(row, memberCount);
}

/** Who holds a role, for the role page. */
export async function roleMembers(roleId: string) {
  const rows = await prisma.staffMember.findMany({
    where: { roleId, status: { not: "offboarded" } },
    select: {
      id: true,
      level: true,
      status: true,
      jobTitle: true,
      user: { select: { username: true, firstName: true, lastName: true } },
    },
    orderBy: [{ level: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => ({
    staffId: row.id,
    level: row.level,
    status: row.status,
    jobTitle: row.jobTitle,
    name: [row.user.firstName, row.user.lastName].filter(Boolean).join(" ") || row.user.username,
  }));
}

type RoleInput = { name: string; description: string; capabilities: readonly string[] };

/** Validated, de-duplicated and in the canonical order, or a readable refusal. */
function clean(input: RoleInput): { name: string; description: string | null; capabilities: Capability[] } {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2) throw new StaffError("Give the role a name of at least 2 characters.");
  if (name.length > 60) throw new StaffError("Keep the role name to 60 characters.");
  const description = input.description.trim();
  if (description.length > 300) throw new StaffError("Keep the description to 300 characters.");
  const unknown = input.capabilities.filter((c) => !isCapability(c));
  if (unknown.length > 0) throw new StaffError(`Not a known permission: ${unknown.join(", ")}.`);
  const wanted = new Set(input.capabilities);
  return {
    name,
    description: description || null,
    capabilities: CAPABILITIES.filter((c) => wanted.has(c)),
  };
}

async function assertNameFree(name: string, exceptId?: string): Promise<void> {
  const clash = await prisma.accessRole.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw new StaffError("Another role already has that name.");
}

function assertMayEdit(actor: AccessActor): void {
  const refusal = roleEditRefusal(actor);
  if (refusal) throw new StaffError(refusal);
}

export async function createRole(input: RoleInput & { actor: AccessActor; reason: string }): Promise<RoleSummary> {
  assertMayEdit(input.actor);
  const data = clean(input);
  if (data.capabilities.length === 0) throw new StaffError("Tick at least one permission.");
  await assertNameFree(data.name);

  const row = await mutate({
    action: "role.create",
    entityType: "AccessRole",
    reason: input.reason,
    after: data,
    run: (tx) =>
      tx.accessRole.create({
        data: { ...data, createdById: input.actor.staffId, updatedById: input.actor.staffId },
        select: ROLE_FIELDS,
      }),
  });
  return summarise(row, 0);
}

/** Rename, re-describe or re-shape a role. Everyone holding it changes with it. */
export async function updateRole(
  input: RoleInput & { roleId: string; actor: AccessActor; reason: string },
): Promise<{ role: RoleSummary; changed: string[] }> {
  assertMayEdit(input.actor);
  const before = await prisma.accessRole.findUnique({ where: { id: input.roleId }, select: ROLE_FIELDS });
  if (!before) throw new StaffError("That role no longer exists.");
  const data = clean(input);
  if (data.capabilities.length === 0) throw new StaffError("Tick at least one permission. To retire a role, archive it.");
  if (data.name.toLowerCase() !== before.name.toLowerCase()) await assertNameFree(data.name, input.roleId);

  const changed: string[] = [];
  if (data.name !== before.name) changed.push("name");
  if (data.description !== before.description) changed.push("description");
  const oldCaps = before.capabilities.filter(isCapability);
  if (oldCaps.join() !== data.capabilities.join()) changed.push("permissions");
  if (changed.length === 0) throw new StaffError("Nothing changed.");

  const row = await mutate({
    action: "role.update",
    entityType: "AccessRole",
    entityId: input.roleId,
    reason: input.reason,
    before: { name: before.name, description: before.description, capabilities: oldCaps },
    after: data,
    metadata: {
      changed,
      added: data.capabilities.filter((c) => !oldCaps.includes(c)),
      removed: oldCaps.filter((c) => !data.capabilities.includes(c)),
    },
    run: (tx) =>
      tx.accessRole.update({
        where: { id: input.roleId },
        data: { ...data, updatedById: input.actor.staffId },
        select: ROLE_FIELDS,
      }),
  });
  const memberCount = await prisma.staffMember.count({ where: { roleId: input.roleId, status: { not: "offboarded" } } });
  return { role: summarise(row, memberCount), changed };
}

/**
 * Archive a role nobody holds any more. Refused while people hold it: moving
 * them to another role first is a decision about each of them, not a side
 * effect of tidying the list.
 */
export async function archiveRole(input: { roleId: string; actor: AccessActor; reason: string }): Promise<void> {
  assertMayEdit(input.actor);
  const role = await prisma.accessRole.findUnique({ where: { id: input.roleId }, select: { name: true, archivedAt: true } });
  if (!role) throw new StaffError("That role no longer exists.");
  if (role.archivedAt) throw new StaffError("That role is already archived.");
  const holders = await prisma.staffMember.count({ where: { roleId: input.roleId, status: { not: "offboarded" } } });
  if (holders > 0) {
    throw new StaffError(`${holders} ${holders === 1 ? "person holds" : "people hold"} this role. Give them another role first.`);
  }
  await mutate({
    action: "role.archive",
    entityType: "AccessRole",
    entityId: input.roleId,
    reason: input.reason,
    before: { archivedAt: null },
    after: { archivedAt: "now" },
    run: (tx) =>
      tx.accessRole.update({
        where: { id: input.roleId },
        data: { archivedAt: new Date(), updatedById: input.actor.staffId },
      }),
  });
}

export async function restoreRole(input: { roleId: string; actor: AccessActor; reason: string }): Promise<void> {
  assertMayEdit(input.actor);
  const role = await prisma.accessRole.findUnique({ where: { id: input.roleId }, select: { archivedAt: true } });
  if (!role) throw new StaffError("That role no longer exists.");
  if (!role.archivedAt) throw new StaffError("That role is not archived.");
  await mutate({
    action: "role.restore",
    entityType: "AccessRole",
    entityId: input.roleId,
    reason: input.reason,
    before: { archivedAt: role.archivedAt },
    after: { archivedAt: null },
    run: (tx) =>
      tx.accessRole.update({ where: { id: input.roleId }, data: { archivedAt: null, updatedById: input.actor.staffId } }),
  });
}
