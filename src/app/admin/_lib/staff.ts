import "server-only";

import { prisma } from "@/lib/db";
import { hashPassword, verifyPassword } from "./password";
import { mutate } from "./audit";
import {
  type Capability,
  type CapabilitySource,
  type DataReach,
  type GrantLike,
  type StaffLevelName,
  DEFAULT_ROLE_FOR_LEVEL,
  defaultReachForLevel,
  isCapability,
  isDataReach,
  isGrantActive,
  resolveAccess,
  standardRoleFor,
} from "./capabilities";
import {
  type AccessActor,
  type StaffNode,
  grantRefusal,
  levelGainRefusal,
  levelLineRefusal,
  levelRefusal,
  manageRefusal,
  reachRefusal,
  reportingLine,
  roleRefusal,
  scopeRefusal,
} from "./access-rules";
import { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, rolesSeeded, withRoleFallback } from "./role-columns";
import type { ScopeKind } from "./scope";

/**
 * The staff directory: one record per person who signs into any back-office
 * surface, replacing the ADMIN_USERNAME env var plus the local JSON file.
 *
 * Everything that changes access runs through `mutate()`, so the audit trail
 * answers "who gave this person money.approve, when, and why?" — which the old
 * store could not, because it had no concept of an actor.
 *
 * Every access change also passes the hierarchy rules in `access-rules.ts`
 * first (`assertMayManage`): nobody edits themselves, nobody acts on a peer or
 * a senior, an L2 acts only on their own team, and nobody gives access they do
 * not hold — finance only ever from an L0.
 */

// Re-exported so callers keep one import site, while a plain Node script can
// reach the hashing directly via ./password without tripping `server-only`.
export { hashPassword, verifyPassword };

export type StaffGrantSummary = {
  capability: string;
  effect: "allow" | "deny";
  reason: string;
  expiresAt: Date | null;
  grantedBy: string;
};

export type StaffSummary = {
  staffId: string;
  userId: string;
  username: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  level: StaffLevelName;
  jobTitle: string | null;
  status: string;
  reportsToId: string | null;
  photoUrl: string | null;
  lastSeenAt: Date | null;
  /**
   * Null when they hold no role, which means their level's standard role
   * (`standardRoleFor`), and before the phase17 migration.
   */
  roleId: string | null;
  roleName: string | null;
  dataReach: DataReach;
  /** False before the phase17 migration: roles, reach and blocks cannot be set yet. */
  rolesReady: boolean;
  grants: StaffGrantSummary[];
  scopes: Array<{ id: string; kind: string; refId: string; startedAt: Date; endedAt: Date | null }>;
  teams: Array<{ teamId: string; name: string; role: string }>;
  /** What they can do, after role, grants, blocks and their level's ceiling. */
  capabilities: Capability[];
  /** Where each of those came from. */
  sources: Partial<Record<Capability, CapabilitySource>>;
  /** Blocked on them by name. */
  denied: Capability[];
  /** Given by their role or a grant, but above what their level may hold. */
  clipped: Capability[];
};

type StaffRow = {
  id: string;
  userId: string;
  level: string;
  jobTitle: string | null;
  status: string;
  reportsToId: string | null;
  photoUrl: string | null;
  lastSeenAt: Date | null;
  roleId?: string | null;
  dataReach?: string | null;
  role?: { id: string; name: string; capabilities: string[] } | null;
  user: { username: string; email: string; firstName: string | null; lastName: string | null };
  grants: Array<{ capability: string; effect?: string | null; reason: string; expiresAt: Date | null; grantedBy: string }>;
  scopes: Array<{ id: string; kind: string; refId: string; startedAt: Date; endedAt: Date | null }>;
  memberships: Array<{ role: string; team: { id: string; name: string } }>;
};

function toSummary(row: StaffRow, rolesReady: boolean): StaffSummary {
  const level = row.level as StaffLevelName;
  const access = resolveAccess(level, row.grants, new Date(), roleOf(row, rolesReady));
  return {
    staffId: row.id,
    userId: row.userId,
    username: row.user.username,
    email: row.user.email,
    firstName: row.user.firstName,
    lastName: row.user.lastName,
    level,
    jobTitle: row.jobTitle,
    status: row.status,
    reportsToId: row.reportsToId,
    photoUrl: row.photoUrl,
    lastSeenAt: row.lastSeenAt,
    roleId: rolesReady ? (row.role?.id ?? null) : null,
    roleName: rolesReady ? (row.role?.name ?? null) : null,
    dataReach: level === "owner" ? "all" : isDataReach(row.dataReach) ? row.dataReach : "all",
    rolesReady,
    grants: row.grants.map((grant) => ({
      capability: grant.capability,
      effect: grant.effect === "deny" ? "deny" : "allow",
      reason: grant.reason,
      expiresAt: grant.expiresAt,
      grantedBy: grant.grantedBy,
    })),
    scopes: row.scopes,
    teams: row.memberships.map((m) => ({ teamId: m.team.id, name: m.team.name, role: m.role })),
    capabilities: [...access.capabilities],
    sources: Object.fromEntries(access.source),
    denied: [...access.denied],
    clipped: [...access.clipped],
  };
}

/**
 * Every column by name, never `include`: an include reads every scalar on the
 * row, the phase17 ones too, so the pre-migration retry in withRoleFallback
 * would fail the same way the first read did.
 */
function staffSelect(withRoles: boolean) {
  return {
    id: true,
    userId: true,
    level: true,
    jobTitle: true,
    status: true,
    reportsToId: true,
    photoUrl: true,
    lastSeenAt: true,
    ...(withRoles ? ROLE_SELECT : {}),
    user: { select: { username: true, email: true, firstName: true, lastName: true } },
    grants: {
      select: { ...(withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT), reason: true, grantedBy: true },
    },
    scopes: { select: { id: true, kind: true, refId: true, startedAt: true, endedAt: true } },
    // Current memberships only: a membership is a dated assignment, so a team
    // someone left must not keep showing on their profile.
    memberships: {
      where: { leftAt: null },
      select: { role: true, team: { select: { id: true, name: true } } },
    },
  };
}

export async function listStaff(
  // `where`: a validated saved-view filter from the people surface (toPrismaWhere).
  options: { includeOffboarded?: boolean; where?: Record<string, unknown> } = {},
): Promise<StaffSummary[]> {
  const base = options.includeOffboarded ? {} : { status: { not: "offboarded" as const } };
  const { result, rolesReady } = await withRoleFallback((withRoles) =>
    prisma.staffMember.findMany({
      where: options.where ? { AND: [base, options.where] } : base,
      select: staffSelect(withRoles),
      orderBy: [{ level: "asc" }, { createdAt: "asc" }],
    }),
  );
  return (result as unknown as StaffRow[]).map((row) => toSummary(row, rolesReady));
}

export async function getStaff(staffId: string): Promise<StaffSummary | null> {
  const { result, rolesReady } = await withRoleFallback((withRoles) =>
    prisma.staffMember.findUnique({ where: { id: staffId }, select: staffSelect(withRoles) }),
  );
  return result ? toSummary(result as unknown as StaffRow, rolesReady) : null;
}

export class StaffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaffError";
  }
}

/* -------------------------------------------------------------------------- */
/* The hierarchy                                                              */
/* -------------------------------------------------------------------------- */

/** Every staff record as a node of the reporting tree. A few dozen rows. */
export async function loadHierarchy(): Promise<StaffNode[]> {
  const rows = await prisma.staffMember.findMany({
    select: { id: true, level: true, reportsToId: true, status: true },
  });
  return rows.map((row) => ({
    staffId: row.id,
    level: row.level as StaffLevelName,
    reportsToId: row.reportsToId,
    status: row.status,
  }));
}

/**
 * The people an L2 manages: their reporting line, plus the current members of
 * every team they lead.
 */
export async function managedTeam(managerId: string, nodes: readonly StaffNode[]): Promise<Set<string>> {
  const led = await prisma.teamMember.findMany({
    where: { leftAt: null, team: { leadId: managerId } },
    select: { staffId: true },
  });
  return new Set([...reportingLine(nodes, managerId), ...led.map((m) => m.staffId)]);
}

/**
 * The single check in front of every access change to another person. Throws
 * a readable StaffError when the hierarchy says no.
 */
export async function assertMayManage(
  actor: AccessActor,
  staffId: string,
): Promise<{ target: StaffNode; nodes: StaffNode[] }> {
  const nodes = await loadHierarchy();
  const target = nodes.find((node) => node.staffId === staffId);
  if (!target) throw new StaffError("That person no longer exists.");
  const team = actor.level === "manager" ? await managedTeam(actor.staffId, nodes) : new Set<string>();
  const refusal = manageRefusal(actor, target, team);
  if (refusal) throw new StaffError(refusal);
  return { target, nodes };
}

/** Which of `staffIds` the actor may manage — for showing controls, not enforcing them. */
export async function manageableIds(actor: AccessActor): Promise<Set<string>> {
  const nodes = await loadHierarchy();
  const team = actor.level === "manager" ? await managedTeam(actor.staffId, nodes) : new Set<string>();
  return new Set(nodes.filter((node) => manageRefusal(actor, node, team) === null).map((node) => node.staffId));
}

function activeOwners(nodes: readonly StaffNode[]): number {
  return nodes.filter((node) => node.level === "owner" && node.status === "active").length;
}

const ROLE_FIELDS = { id: true, name: true, capabilities: true, archivedAt: true } as const;

/** A role by id, with the fields the rules need, or a readable refusal. */
async function liveRole(roleId: string): Promise<{ id: string; name: string; capabilities: string[]; archivedAt: Date | null }> {
  const role = await prisma.accessRole.findUnique({ where: { id: roleId }, select: ROLE_FIELDS });
  if (!role) throw new StaffError("That role no longer exists. Pick another.");
  return role;
}

/* -------------------------------------------------------------------------- */
/* Adding a person                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Add a person. Creates the User row too when the email is new, so there is
 * exactly one identity per human rather than a separate admin account.
 *
 * The level, role, reach and manager are checked against the hierarchy by the
 * caller (`addPersonAction`), which knows who is asking.
 */
export async function addStaff(input: {
  email: string;
  username: string;
  firstName?: string;
  lastName?: string;
  level: StaffLevelName;
  jobTitle?: string;
  password: string;
  reason: string;
  roleId?: string | null;
  dataReach?: DataReach;
  reportsToId?: string | null;
  /** Territory to start them on; none means everywhere. */
  scopes?: ReadonlyArray<{ kind: string; refId: string }>;
}): Promise<StaffSummary> {
  const email = input.email.trim().toLowerCase();
  const username = input.username.trim().toLowerCase();

  if (!email.includes("@")) throw new StaffError("A valid email address is required.");
  if (username.length < 3) throw new StaffError("Username must be at least 3 characters.");
  // The backend validator's rule. With an "@" allowed, a username could equal
  // another person's email address.
  if (!/^[a-z0-9._-]+$/.test(username)) {
    throw new StaffError("A username may only use letters, digits, dots, dashes and underscores.");
  }
  if (input.password.length < 12) throw new StaffError("Password must be at least 12 characters.");

  const withAccess = input.roleId !== undefined || input.dataReach !== undefined;
  const created = await mutate({
    action: "staff.add",
    entityType: "StaffMember",
    reason: input.reason,
    metadata: {
      email,
      username,
      level: input.level,
      ...(withAccess ? { roleId: input.roleId ?? null, dataReach: input.dataReach ?? null } : {}),
      reportsToId: input.reportsToId ?? null,
      ...(input.scopes?.length ? { scopes: input.scopes } : {}),
    },
    run: async (tx) => {
      const clash = await tx.user.findFirst({
        where: { OR: [{ email }, { username }] },
        select: { id: true, email: true, username: true },
      });
      if (clash) {
        throw new StaffError(
          clash.email === email ? "Someone already uses that email." : "Someone already uses that username.",
        );
      }

      const user = await tx.user.create({
        data: {
          email,
          username,
          passwordHash: hashPassword(input.password),
          firstName: input.firstName?.trim() || null,
          lastName: input.lastName?.trim() || null,
          status: "active",
        },
        select: { id: true },
      });

      const member = await tx.staffMember.create({
        data: {
          userId: user.id,
          level: input.level,
          jobTitle: input.jobTitle?.trim() || null,
          status: "active",
          reportsToId: input.reportsToId ?? null,
          ...(withAccess
            ? { roleId: input.roleId ?? null, dataReach: input.dataReach ?? defaultReachForLevel(input.level) }
            : {}),
        },
        select: staffSelect(withAccess),
      });
      if (input.scopes?.length) {
        await tx.staffScope.createMany({
          data: input.scopes.map(({ kind, refId }) => ({ staffId: member.id, kind, refId })),
        });
      }
      return member;
    },
  });

  return toSummary(created as unknown as StaffRow, withAccess);
}

/* -------------------------------------------------------------------------- */
/* Changing a person's access                                                 */
/* -------------------------------------------------------------------------- */

/** Change someone's level (L0–L3). The last active L0 cannot be demoted. */
export async function setStaffLevel(input: {
  staffId: string;
  level: StaffLevelName;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  const { target, nodes } = await assertMayManage(input.actor, input.staffId);
  // "The last Super Admin" means no OTHER active L0 would remain. Counting only
  // active rows left a paused target out, so demoting a paused L0 was refused
  // even with the actor, an active L0, still there.
  const otherOwners = activeOwners(nodes.filter((node) => node.staffId !== target.staffId));
  const refusal = levelRefusal(input.actor, target.level, input.level, otherOwners + 1);
  if (refusal) throw new StaffError(refusal);
  if (target.level === input.level) throw new StaffError("They are already at that level.");
  const line = levelLineRefusal(nodes, target.staffId, input.level);
  if (line) throw new StaffError(line);

  // A promotion can switch on access (a bigger standard role, or role/grant
  // capabilities the old ceiling clipped): below L0 that must be access the
  // actor could give directly.
  if (input.actor.level !== "owner") {
    const { result, rolesReady } = await withRoleFallback((withRoles) =>
      prisma.staffMember.findUnique({
        where: { id: input.staffId },
        select: { ...(withRoles ? ROLE_SELECT : {}), grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT } },
      }),
    );
    if (!result) throw new StaffError("That person no longer exists.");
    const row = result as unknown as { role?: { capabilities: string[] } | null; grants: GrantLike[] };
    const role = roleOf(row, rolesReady);
    const now = new Date();
    const gain = levelGainRefusal(
      input.actor,
      resolveAccess(target.level, row.grants, now, role).capabilities,
      resolveAccess(input.level, row.grants, now, role).capabilities,
    );
    if (gain) throw new StaffError(gain);
  }

  await mutate({
    action: "staff.level",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { level: target.level },
    after: { level: input.level },
    run: (tx) => tx.staffMember.update({ where: { id: input.staffId }, data: { level: input.level }, select: { id: true } }),
  });
}

/**
 * Give someone a role, or put them back on their level's standard role
 * (`roleId: null`). Going back is giving that role, so the same rule applies.
 * Once the seeded standard role row exists they get that row, so they follow
 * edits to it and count as its holder; null is left for code defaults only.
 */
export async function setStaffRole(input: {
  staffId: string;
  roleId: string | null;
  actor: AccessActor;
  reason: string;
}): Promise<{ roleName: string | null }> {
  const { target } = await assertMayManage(input.actor, input.staffId);
  const current = await prisma.staffMember.findUnique({
    where: { id: input.staffId },
    select: { roleId: true, role: { select: { name: true } } },
  });
  if (!current) throw new StaffError("That person no longer exists.");

  let next: { id: string; name: string } | null = null;
  const standard =
    input.roleId || target.level === "owner"
      ? null
      : await prisma.accessRole.findUnique({ where: { id: DEFAULT_ROLE_FOR_LEVEL[target.level] }, select: ROLE_FIELDS });
  const role = input.roleId ? await liveRole(input.roleId) : standard?.archivedAt ? null : standard;
  if (role) {
    const refusal = roleRefusal(input.actor, role);
    if (refusal) throw new StaffError(refusal);
    next = { id: role.id, name: role.name };
  } else {
    const refusal = roleRefusal(input.actor, { capabilities: standardRoleFor(target.level)?.capabilities ?? [] });
    if (refusal) throw new StaffError(refusal);
  }
  if ((current.roleId ?? null) === (next?.id ?? null)) {
    throw new StaffError(input.roleId ? "They already have that role." : "They are already on the standard role for their level.");
  }

  await mutate({
    action: "staff.role",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { roleId: current.roleId, role: current.role?.name ?? null },
    after: { roleId: next?.id ?? null, role: next?.name ?? null },
    run: (tx) =>
      tx.staffMember.update({ where: { id: input.staffId }, data: { roleId: next?.id ?? null }, select: { id: true } }),
  });
  return { roleName: next?.name ?? null };
}

/** Whose owned records they see: all, their team's, or only their own. */
export async function setStaffReach(input: {
  staffId: string;
  reach: string;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  if (!isDataReach(input.reach)) throw new StaffError("Pick all records, their team's, or only their own.");
  const { target } = await assertMayManage(input.actor, input.staffId);
  if (target.level === "owner") throw new StaffError("A Super Admin always sees every record.");
  const refusal = reachRefusal(input.actor, input.reach);
  if (refusal) throw new StaffError(refusal);

  const current = await prisma.staffMember.findUnique({ where: { id: input.staffId }, select: { dataReach: true } });
  if (!current) throw new StaffError("That person no longer exists.");
  if (current.dataReach === input.reach) throw new StaffError("That is already their record access.");

  await mutate({
    action: "staff.reach",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { dataReach: current.dataReach },
    after: { dataReach: input.reach },
    run: (tx) => tx.staffMember.update({ where: { id: input.staffId }, data: { dataReach: input.reach }, select: { id: true } }),
  });
}

/**
 * Give one extra permission (`allow`) or block one (`deny`), optionally until a
 * date. Always needs a reason. Giving follows the delegation rules — nobody
 * gives what they do not hold, finance only from an L0; blocking only takes
 * access away, so anyone who may manage the person may do it.
 */
export async function grantCapability(input: {
  staffId: string;
  capability: string;
  effect?: "allow" | "deny";
  reason: string;
  expiresAt?: Date | null;
  grantedBy: string;
  actor: AccessActor;
}): Promise<void> {
  const effect = input.effect ?? "allow";
  if (!isCapability(input.capability)) throw new StaffError("That is not a known capability.");
  if (!input.reason?.trim()) throw new StaffError("A grant needs a written reason.");
  const refusal = grantRefusal(input.actor, input.capability, effect);
  if (refusal) throw new StaffError(refusal);
  await assertMayManage(input.actor, input.staffId);
  // Re-blocking with a new or earlier end date ends an active block sooner:
  // that is lifting it, so it needs what revokeCapability needs. (Turning a
  // block into an allow already ran the allow rule above.)
  const lift = effect === "deny" && input.expiresAt ? grantRefusal(input.actor, input.capability, "allow") : null;
  if (lift) {
    const existing = await prisma.staffGrant.findUnique({
      where: { staffId_capability: { staffId: input.staffId, capability: input.capability } },
      select: GRANT_SELECT,
    });
    const ends = existing?.expiresAt?.getTime() ?? Infinity;
    if (existing?.effect === "deny" && isGrantActive(existing) && input.expiresAt!.getTime() < ends) throw new StaffError(lift);
  }
  // The effect column came with phase17. A plain grant leaves it to the
  // column's default ("allow") until roles are set up, so it works before the
  // migration; a block needs the column, and the screens offer none before.
  const effectColumn = effect === "deny" || (await rolesSeeded()) ? { effect } : {};

  await mutate({
    action: effect === "deny" ? "staff.deny" : "staff.grant",
    entityType: "StaffGrant",
    entityId: input.staffId,
    reason: input.reason,
    after: { capability: input.capability, effect, expiresAt: input.expiresAt ?? null },
    run: (tx) =>
      tx.staffGrant.upsert({
        where: { staffId_capability: { staffId: input.staffId, capability: input.capability } },
        create: {
          staffId: input.staffId,
          capability: input.capability,
          ...effectColumn,
          reason: input.reason.trim(),
          expiresAt: input.expiresAt ?? null,
          grantedBy: input.grantedBy,
        },
        update: {
          ...effectColumn,
          reason: input.reason.trim(),
          expiresAt: input.expiresAt ?? null,
          grantedBy: input.grantedBy,
        },
        select: { id: true },
      }),
  });
}

/**
 * Remove a named grant or block. Lifting a BLOCK gives access back, so it
 * follows the same rules as giving it.
 */
export async function revokeCapability(input: {
  staffId: string;
  capability: string;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  await assertMayManage(input.actor, input.staffId);
  // Before phase17 there is no effect column, and every grant is an allow.
  const { result: existing } = await withRoleFallback((withRoles) =>
    prisma.staffGrant.findUnique({
      where: { staffId_capability: { staffId: input.staffId, capability: input.capability } },
      select: withRoles ? { effect: true } : { id: true },
    }),
  );
  if (!existing) throw new StaffError("They have no grant or block for that permission.");
  const effect = "effect" in existing ? existing.effect : "allow";
  if (effect === "deny") {
    const refusal = grantRefusal(input.actor, input.capability, "allow");
    if (refusal) throw new StaffError(refusal);
  }

  await mutate({
    action: effect === "deny" ? "staff.deny.lift" : "staff.revoke",
    entityType: "StaffGrant",
    entityId: input.staffId,
    reason: input.reason,
    before: { capability: input.capability, effect },
    run: (tx) =>
      tx.staffGrant.deleteMany({
        where: { staffId: input.staffId, capability: input.capability },
      }),
  });
}

export async function addScope(input: {
  staffId: string;
  kind: ScopeKind;
  refId: string;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  await assertMayManage(input.actor, input.staffId);
  const refusal = scopeRefusal(input.actor, { kind: input.kind, refId: input.refId });
  if (refusal) throw new StaffError(refusal);
  await mutate({
    action: "staff.scope.add",
    entityType: "StaffScope",
    entityId: input.staffId,
    reason: input.reason,
    after: { kind: input.kind, refId: input.refId },
    run: (tx) =>
      tx.staffScope.create({
        data: { staffId: input.staffId, kind: input.kind, refId: input.refId },
      }),
  });
}

/** Ends a scope rather than deleting it, so the history survives. */
export async function endScope(input: { scopeId: string; actor: AccessActor; reason: string }): Promise<void> {
  // Whose scope it is comes from the row, never from the form.
  const scope = await prisma.staffScope.findUnique({ where: { id: input.scopeId }, select: { staffId: true } });
  if (!scope) throw new StaffError("That scope no longer exists.");
  // Ending a territory scope WIDENS what they see (no scope = everywhere), so
  // it is an access change like any other.
  await assertMayManage(input.actor, scope.staffId);
  await mutate({
    action: "staff.scope.end",
    entityType: "StaffScope",
    entityId: input.scopeId,
    reason: input.reason,
    run: (tx) => tx.staffScope.update({ where: { id: input.scopeId }, data: { endedAt: new Date() } }),
  });
}

/**
 * Offboard: revoke every session and grant, end every scope, mark the record.
 * Deliberately not a delete — the audit trail must keep pointing somewhere.
 */
export async function offboardStaff(input: {
  staffId: string;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  const { target, nodes } = await assertMayManage(input.actor, input.staffId);
  if (target.level === "owner" && target.status === "active" && activeOwners(nodes) <= 1) {
    throw new StaffError("This is the last Super Admin. Make someone else L0 first.");
  }
  const row = await prisma.staffMember.findUnique({
    where: { id: input.staffId },
    select: { userId: true, status: true },
  });
  if (!row) throw new StaffError("That person no longer exists.");

  await mutate({
    action: "staff.offboard",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { status: row.status },
    after: { status: "offboarded" },
    run: async (tx) => {
      await tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.staffGrant.deleteMany({ where: { staffId: input.staffId } });
      await tx.staffScope.updateMany({
        where: { staffId: input.staffId, endedAt: null },
        data: { endedAt: new Date() },
      });
      return tx.staffMember.update({
        where: { id: input.staffId },
        data: { status: "offboarded", offboardedAt: new Date(), queuePaused: true },
        select: { id: true },
      });
    },
  });
}

/** Sign someone out of every device. */
export async function revokeSessions(input: {
  staffId: string;
  actor: AccessActor;
  reason: string;
}): Promise<number> {
  await assertMayManage(input.actor, input.staffId);
  const row = await prisma.staffMember.findUnique({ where: { id: input.staffId }, select: { userId: true } });
  if (!row) throw new StaffError("That person no longer exists.");

  const result = await mutate({
    action: "staff.sessions.revoke",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    run: (tx) =>
      tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
  });
  return result.count;
}

/**
 * A person's name and job title. Anyone may fix their own; otherwise the same
 * hierarchy as access — a Super Admin can rename anyone.
 */
export async function updateStaffName(input: {
  staffId: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  actor: AccessActor;
  reason: string;
}): Promise<void> {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const jobTitle = input.jobTitle.trim();
  if (!firstName) throw new StaffError("Write their first name.");
  if (firstName.length > 80 || lastName.length > 80) throw new StaffError("Keep each name to 80 characters.");
  if (jobTitle.length > 120) throw new StaffError("Keep the job title to 120 characters.");
  if (input.actor.staffId !== input.staffId) await assertMayManage(input.actor, input.staffId);

  const row = await prisma.staffMember.findUnique({
    where: { id: input.staffId },
    select: { userId: true, jobTitle: true, user: { select: { firstName: true, lastName: true } } },
  });
  if (!row) throw new StaffError("That person no longer exists.");
  const before = { firstName: row.user.firstName, lastName: row.user.lastName, jobTitle: row.jobTitle };
  const after = { firstName, lastName: lastName || null, jobTitle: jobTitle || null };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new StaffError("Nothing changed.");

  await mutate({
    action: "staff.name",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before,
    after,
    run: async (tx) => {
      await tx.user.update({ where: { id: row.userId }, data: { firstName, lastName: after.lastName } });
      return tx.staffMember.update({ where: { id: input.staffId }, data: { jobTitle: after.jobTitle }, select: { id: true } });
    },
  });
}

/** When this process last touched each staff member, so most requests skip the query. */
const lastTouched = new Map<string, number>();

/** Touch lastSeenAt at most once a minute, so it is not a write per request. */
export async function touchLastSeen(staffId: string): Promise<void> {
  if (staffId.startsWith("env:")) return;
  const now = Date.now();
  if (now - (lastTouched.get(staffId) ?? 0) < 60_000) return;
  lastTouched.set(staffId, now);
  try {
    await prisma.staffMember.updateMany({
      where: {
        id: staffId,
        OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(Date.now() - 60_000) } }],
      },
      data: { lastSeenAt: new Date() },
    });
  } catch {
    // Presence is cosmetic; never fail a request for it.
  }
}

/* ---------------------------------------------------------------------------
 * Teams
 *
 * A team is a named group with a lead. Membership is a dated assignment, like
 * a territory scope: leaving ends the row rather than deleting it, so "who was
 * on this team in March" stays answerable.
 * ------------------------------------------------------------------------- */

export type TeamSummary = {
  teamId: string;
  name: string;
  leadId: string | null;
  leadName: string | null;
  members: Array<{
    membershipId: string;
    staffId: string;
    name: string;
    level: string;
    role: string;
    joinedAt: Date;
  }>;
  pastMemberCount: number;
};

function personName(user: { username: string; firstName: string | null; lastName: string | null }): string {
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username;
}

export async function listTeams(): Promise<TeamSummary[]> {
  const rows = await prisma.team.findMany({
    orderBy: { name: "asc" },
    include: {
      lead: { select: { user: { select: { username: true, firstName: true, lastName: true } } } },
      members: {
        include: {
          staff: {
            select: {
              id: true,
              level: true,
              user: { select: { username: true, firstName: true, lastName: true } },
            },
          },
        },
        orderBy: { joinedAt: "asc" },
      },
    },
  });

  return rows.map((team) => ({
    teamId: team.id,
    name: team.name,
    leadId: team.leadId,
    leadName: team.lead ? personName(team.lead.user) : null,
    members: team.members
      .filter((member) => !member.leftAt)
      .map((member) => ({
        membershipId: member.id,
        staffId: member.staffId,
        name: personName(member.staff.user),
        level: member.staff.level,
        role: member.role,
        joinedAt: member.joinedAt,
      })),
    pastMemberCount: team.members.filter((member) => member.leftAt).length,
  }));
}

export async function createTeam(input: { name: string; reason: string }): Promise<TeamSummary> {
  const name = input.name.trim();
  if (name.length < 2) throw new StaffError("A team needs a name.");

  await mutate({
    action: "team.create",
    entityType: "Team",
    reason: input.reason,
    after: { name },
    run: async (tx) => {
      const clash = await tx.team.findUnique({ where: { name }, select: { id: true } });
      if (clash) throw new StaffError("A team with that name already exists.");
      return tx.team.create({ data: { name } });
    },
  });

  const created = (await listTeams()).find((team) => team.name === name);
  if (!created) throw new StaffError("The team was created but could not be read back.");
  return created;
}

export async function addTeamMember(input: {
  teamId: string;
  staffId: string;
  role: string;
  reason: string;
}): Promise<void> {
  await mutate({
    action: "team.member.add",
    entityType: "TeamMember",
    entityId: input.teamId,
    reason: input.reason,
    after: { staffId: input.staffId, role: input.role },
    run: async (tx) => {
      // Uniqueness of the CURRENT membership, since the table deliberately
      // allows a past membership for the same pair.
      const already = await tx.teamMember.findFirst({
        where: { teamId: input.teamId, staffId: input.staffId, leftAt: null },
        select: { id: true },
      });
      if (already) throw new StaffError("They are already on this team.");
      return tx.teamMember.create({
        data: { teamId: input.teamId, staffId: input.staffId, role: input.role || "member" },
      });
    },
  });
}

/** Ends a membership rather than deleting it, so the history survives. */
export async function endTeamMembership(input: {
  membershipId: string;
  reason: string;
}): Promise<void> {
  await mutate({
    action: "team.member.end",
    entityType: "TeamMember",
    entityId: input.membershipId,
    reason: input.reason,
    run: (tx) =>
      tx.teamMember.updateMany({
        where: { id: input.membershipId, leftAt: null },
        data: { leftAt: new Date() },
      }),
  });
}

export async function setTeamLead(input: {
  teamId: string;
  staffId: string | null;
  reason: string;
}): Promise<void> {
  const before = await prisma.team.findUnique({
    where: { id: input.teamId },
    select: { leadId: true },
  });
  if (!before) throw new StaffError("That team no longer exists.");

  await mutate({
    action: "team.lead.set",
    entityType: "Team",
    entityId: input.teamId,
    reason: input.reason,
    before: { leadId: before.leadId },
    after: { leadId: input.staffId },
    run: async (tx) => {
      if (input.staffId) {
        const exists = await tx.staffMember.findUnique({
          where: { id: input.staffId },
          select: { status: true },
        });
        if (!exists) throw new StaffError("That person no longer exists.");
        if (exists.status === "offboarded") {
          throw new StaffError("Someone who has been offboarded cannot lead a team.");
        }
      }
      return tx.team.update({ where: { id: input.teamId }, data: { leadId: input.staffId } });
    },
  });
}
