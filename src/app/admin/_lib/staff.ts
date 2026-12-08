import "server-only";

import { prisma } from "@/lib/db";
import { hashPassword, verifyPassword } from "./password";
import { mutate } from "./audit";
import {
  type Capability,
  type StaffLevelName,
  effectiveCapabilities,
  isCapability,
  outranks,
} from "./capabilities";
import type { ScopeKind } from "./scope";

/**
 * The staff directory: one record per person who signs into any back-office
 * surface, replacing the ADMIN_USERNAME env var plus the local JSON file.
 *
 * Everything that changes access runs through `mutate()`, so the audit trail
 * answers "who gave this person money.approve, when, and why?" — which the old
 * store could not, because it had no concept of an actor.
 */

// Re-exported so callers keep one import site, while a plain Node script can
// reach the hashing directly via ./password without tripping `server-only`.
export { hashPassword, verifyPassword };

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
  grants: Array<{ capability: string; reason: string; expiresAt: Date | null; grantedBy: string }>;
  scopes: Array<{ id: string; kind: string; refId: string; startedAt: Date; endedAt: Date | null }>;
  teams: Array<{ teamId: string; name: string; role: string }>;
  capabilities: Capability[];
};

function toSummary(row: {
  id: string;
  userId: string;
  level: string;
  jobTitle: string | null;
  status: string;
  reportsToId: string | null;
  photoUrl: string | null;
  lastSeenAt: Date | null;
  user: { username: string; email: string; firstName: string | null; lastName: string | null };
  grants: Array<{ capability: string; reason: string; expiresAt: Date | null; grantedBy: string }>;
  scopes: Array<{ id: string; kind: string; refId: string; startedAt: Date; endedAt: Date | null }>;
  memberships: Array<{ role: string; team: { id: string; name: string } }>;
}): StaffSummary {
  const level = row.level as StaffLevelName;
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
    grants: row.grants,
    scopes: row.scopes,
    teams: row.memberships.map((m) => ({ teamId: m.team.id, name: m.team.name, role: m.role })),
    capabilities: [...effectiveCapabilities(level, row.grants)],
  };
}

const STAFF_INCLUDE = {
  user: { select: { username: true, email: true, firstName: true, lastName: true } },
  grants: { select: { capability: true, reason: true, expiresAt: true, grantedBy: true } },
  scopes: { select: { id: true, kind: true, refId: true, startedAt: true, endedAt: true } },
  // Current memberships only: a membership is a dated assignment, so a team
  // someone left must not keep showing on their profile.
  memberships: {
    where: { leftAt: null },
    select: { role: true, team: { select: { id: true, name: true } } },
  },
} as const;

export async function listStaff(
  // `where`: a validated saved-view filter from the people surface (toPrismaWhere).
  options: { includeOffboarded?: boolean; where?: Record<string, unknown> } = {},
): Promise<StaffSummary[]> {
  const base = options.includeOffboarded ? {} : { status: { not: "offboarded" as const } };
  const rows = await prisma.staffMember.findMany({
    where: options.where ? { AND: [base, options.where] } : base,
    include: STAFF_INCLUDE,
    orderBy: [{ level: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(toSummary);
}

export async function getStaff(staffId: string): Promise<StaffSummary | null> {
  const row = await prisma.staffMember.findUnique({ where: { id: staffId }, include: STAFF_INCLUDE });
  return row ? toSummary(row) : null;
}

export class StaffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaffError";
  }
}

/**
 * Add a person. Creates the User row too when the email is new, so there is
 * exactly one identity per human rather than a separate admin account.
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

  const created = await mutate({
    action: "staff.add",
    entityType: "StaffMember",
    reason: input.reason,
    metadata: { email, username, level: input.level },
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

      return tx.staffMember.create({
        data: {
          userId: user.id,
          level: input.level,
          jobTitle: input.jobTitle?.trim() || null,
          status: "active",
        },
        include: STAFF_INCLUDE,
      });
    },
  });

  return toSummary(created);
}

/** Change someone's level. Refuses to act on a peer or a senior. */
export async function setStaffLevel(input: {
  staffId: string;
  level: StaffLevelName;
  actorLevel: StaffLevelName;
  reason: string;
}): Promise<void> {
  const target = await prisma.staffMember.findUnique({
    where: { id: input.staffId },
    select: { level: true },
  });
  if (!target) throw new StaffError("That person no longer exists.");

  if (!outranks(input.actorLevel, target.level as StaffLevelName)) {
    throw new StaffError("You cannot change the access of someone at or above your own level.");
  }
  if (!outranks(input.actorLevel, input.level)) {
    throw new StaffError("You cannot promote someone to your own level or above.");
  }

  await mutate({
    action: "staff.level",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { level: target.level },
    after: { level: input.level },
    run: (tx) => tx.staffMember.update({ where: { id: input.staffId }, data: { level: input.level } }),
  });
}

/**
 * The rule setStaffLevel and offboardStaff apply, for every other access
 * change: nobody acts on a peer or a senior. That also stops a non-owner from
 * changing their own access, because nobody outranks themselves.
 */
async function requireOutranks(staffId: string, actorLevel: StaffLevelName): Promise<{ userId: string }> {
  const target = await prisma.staffMember.findUnique({
    where: { id: staffId },
    select: { level: true, userId: true },
  });
  if (!target) throw new StaffError("That person no longer exists.");
  if (!outranks(actorLevel, target.level as StaffLevelName)) {
    throw new StaffError("You cannot change the access of someone at or above your own level.");
  }
  return target;
}

/** Grant a capability, optionally with an expiry. Always needs a reason. */
export async function grantCapability(input: {
  staffId: string;
  capability: string;
  reason: string;
  expiresAt?: Date | null;
  grantedBy: string;
  actorLevel: StaffLevelName;
  /** What the granter holds. Owners hold everything. */
  actorCapabilities: ReadonlySet<Capability>;
}): Promise<void> {
  if (!isCapability(input.capability)) throw new StaffError("That is not a known capability.");
  if (!input.reason?.trim()) throw new StaffError("A grant needs a written reason.");
  // Otherwise access.manage alone hands out every capability: add a junior
  // account you control, then grant it money.approve.
  if (!input.actorCapabilities.has(input.capability)) {
    throw new StaffError("You cannot grant a capability you do not hold yourself.");
  }
  await requireOutranks(input.staffId, input.actorLevel);

  await mutate({
    action: "staff.grant",
    entityType: "StaffGrant",
    entityId: input.staffId,
    reason: input.reason,
    after: { capability: input.capability, expiresAt: input.expiresAt ?? null },
    run: (tx) =>
      tx.staffGrant.upsert({
        where: { staffId_capability: { staffId: input.staffId, capability: input.capability } },
        create: {
          staffId: input.staffId,
          capability: input.capability,
          reason: input.reason.trim(),
          expiresAt: input.expiresAt ?? null,
          grantedBy: input.grantedBy,
        },
        update: {
          reason: input.reason.trim(),
          expiresAt: input.expiresAt ?? null,
          grantedBy: input.grantedBy,
        },
      }),
  });
}

export async function revokeCapability(input: {
  staffId: string;
  capability: string;
  actorLevel: StaffLevelName;
  reason: string;
}): Promise<void> {
  await requireOutranks(input.staffId, input.actorLevel);
  await mutate({
    action: "staff.revoke",
    entityType: "StaffGrant",
    entityId: input.staffId,
    reason: input.reason,
    before: { capability: input.capability },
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
  actorLevel: StaffLevelName;
  reason: string;
}): Promise<void> {
  await requireOutranks(input.staffId, input.actorLevel);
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
export async function endScope(input: { scopeId: string; actorLevel: StaffLevelName; reason: string }): Promise<void> {
  // Whose scope it is comes from the row, never from the form.
  const scope = await prisma.staffScope.findUnique({ where: { id: input.scopeId }, select: { staffId: true } });
  if (!scope) throw new StaffError("That scope no longer exists.");
  await requireOutranks(scope.staffId, input.actorLevel);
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
  actorLevel: StaffLevelName;
  reason: string;
}): Promise<void> {
  const target = await prisma.staffMember.findUnique({
    where: { id: input.staffId },
    select: { level: true, userId: true, status: true },
  });
  if (!target) throw new StaffError("That person no longer exists.");
  if (!outranks(input.actorLevel, target.level as StaffLevelName)) {
    throw new StaffError("You cannot offboard someone at or above your own level.");
  }

  await mutate({
    action: "staff.offboard",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    before: { status: target.status },
    after: { status: "offboarded" },
    run: async (tx) => {
      await tx.session.updateMany({
        where: { userId: target.userId, revokedAt: null },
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
      });
    },
  });
}

/** Sign someone out of every device. */
export async function revokeSessions(input: {
  staffId: string;
  actorLevel: StaffLevelName;
  reason: string;
}): Promise<number> {
  const target = await requireOutranks(input.staffId, input.actorLevel);

  const result = await mutate({
    action: "staff.sessions.revoke",
    entityType: "StaffMember",
    entityId: input.staffId,
    reason: input.reason,
    run: (tx) =>
      tx.session.updateMany({
        where: { userId: target.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
  });
  return result.count;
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
