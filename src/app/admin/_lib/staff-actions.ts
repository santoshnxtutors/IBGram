"use server";

import { revalidatePath } from "next/cache";

import {
  requireCapability,
  requireConfirmed,
  AccessDeniedError,
  type StaffContext,
} from "./access";
import { prisma } from "@/lib/db";
import { SCOPE_KINDS, type ScopeKind, activeScopes, isUnscoped } from "./scope";
import {
  ASSIGNABLE_LEVELS,
  REACH_LABELS,
  type DataReach,
  type StaffLevelName,
  defaultReachForLevel,
  isCapability,
  isDataReach,
  levelLabel,
  outranks,
} from "./capabilities";
import { type AccessActor, SELF_EDIT_REFUSAL, reachRefusal, roleRefusal } from "./access-rules";
import { archiveRole, createRole, listRoles, restoreRole, updateRole } from "./roles";
import {
  StaffError,
  addScope,
  addStaff,
  addTeamMember,
  assertMayManage,
  createTeam,
  endScope,
  endTeamMembership,
  setTeamLead,
  grantCapability,
  loadHierarchy,
  manageableIds,
  offboardStaff,
  revokeCapability,
  revokeSessions,
  setStaffLevel,
  setStaffReach,
  setStaffRole,
  updateStaffName,
} from "./staff";

/**
 * Server actions behind the People & access console.
 *
 * Each one gates first, then delegates to `_lib/staff.ts`, which runs the
 * change through `mutate()` — so there is no path from a form to an access
 * change that skips either the capability check or the audit row.
 *
 * Every action returns `{ ok }` or `{ error }` rather than throwing, because a
 * thrown error in a server action reaches the user as an opaque digest in
 * production. "You cannot change the access of someone at or above your own
 * level" is information the operator needs; "an error occurred" is not.
 */

export type ActionResult = { ok: true; message?: string; roleId?: string } | { ok: false; error: string };

/** Turns the expected failures into readable results, and nothing else. */
async function run(work: () => Promise<string | void>): Promise<ActionResult> {
  try {
    const message = await work();
    return { ok: true, ...(message ? { message } : {}) };
  } catch (caught) {
    if (caught instanceof StaffError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before confirming."
            : "You do not have access to do that.",
      };
    }
    // An unexpected failure is a bug; surface something honest rather than
    // pretending the change succeeded.
    throw caught;
  }
}

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function requireLevel(value: string): StaffLevelName {
  if (!(ASSIGNABLE_LEVELS as readonly string[]).includes(value)) {
    throw new StaffError("Pick a level from the list: L0, L1, L2 or L3.");
  }
  return value as StaffLevelName;
}

/** The hierarchy rules' view of the signed-in person. */
function actorOf(ctx: StaffContext): AccessActor {
  return { staffId: ctx.staffId, level: ctx.level, capabilities: ctx.capabilities, reach: ctx.reach, scopes: ctx.scopes };
}

function parseExpiry(raw: string): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new StaffError("That expiry date is not a date.");
  if (parsed.getTime() <= Date.now()) {
    throw new StaffError("An expiry in the past would grant nothing. Leave it blank for no expiry.");
  }
  return parsed;
}

/** Revalidate everywhere a person's access shows. */
function touchPerson(staffId: string): void {
  revalidatePath(`/admin/people/${staffId}`);
  revalidatePath("/admin/people");
  revalidatePath("/admin/people/hierarchy");
}

export async function addPersonAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    // Both powers: access.manage to set their access, people.add to create the
    // login at all, so blocking "Add a person" actually stops it.
    if (!ctx.capabilities.has("people.add")) {
      throw new StaffError("You need the Add a person permission to add someone. Ask a Super Admin.");
    }
    const actor = actorOf(ctx);

    // Below L0 a territory-bound adder passes their own places on: a person
    // with no scope rows would see everywhere.
    const scopes = ctx.level === "owner" ? [] : activeScopes(ctx.scopes);
    if (scopes.length === 0 && ctx.level !== "owner" && !isUnscoped(ctx.scopes)) {
      throw new StaffError("Your territory has ended, so you cannot add people. Ask a Super Admin.");
    }

    const level = requireLevel(text(form, "level"));
    // Nobody creates a peer or a senior; that is how an operator quietly
    // becomes an owner. An L0 may add another L0.
    if (!outranks(ctx.level, level)) {
      throw new StaffError("You can only add someone below your own level.");
    }

    // A role is the person's access. Before the phase17 migration there are no
    // roles to pick, and the person gets their level's default (role-columns.ts).
    const roles = await listRoles();
    let roleId: string | null | undefined;
    if (roles.ready) {
      roleId = text(form, "roleId") || null;
      if (level !== "owner" && !roleId) throw new StaffError("Pick a role: it decides what they can do.");
      if (roleId) {
        const role = roles.roles.find((r) => r.id === roleId);
        if (!role) throw new StaffError("That role no longer exists. Pick another.");
        const refusal = roleRefusal(actor, role);
        if (refusal) throw new StaffError(refusal);
      }
      if (level === "owner") roleId = null;
    }

    let dataReach: DataReach | undefined;
    if (roles.ready) {
      const raw = text(form, "dataReach");
      dataReach = level === "owner" ? "all" : raw ? (isDataReach(raw) ? raw : undefined) : defaultReachForLevel(level);
      if (!dataReach) throw new StaffError("Pick whose records they see.");
      const refusal = reachRefusal(actor, dataReach);
      if (refusal) throw new StaffError(refusal);
    }

    // An L2 adds people into their own team, so they report to the L2: that is
    // what lets the L2 manage them afterwards.
    let reportsToId: string | null = text(form, "reportsToId") || null;
    if (ctx.level === "manager") reportsToId = ctx.staffId;
    if (reportsToId) {
      const nodes = await loadHierarchy();
      const manager = nodes.find((node) => node.staffId === reportsToId);
      if (!manager || manager.status === "offboarded") throw new StaffError("Pick a manager from the list.");
      if (!outranks(manager.level, level)) {
        throw new StaffError("Their manager must be more senior than the level you are giving them.");
      }
    }

    const created = await addStaff({
      email: text(form, "email"),
      username: text(form, "username"),
      firstName: text(form, "firstName") || undefined,
      lastName: text(form, "lastName") || undefined,
      level,
      jobTitle: text(form, "jobTitle") || undefined,
      password: text(form, "password"),
      reason,
      ...(roles.ready ? { roleId, dataReach } : {}),
      reportsToId,
      scopes: scopes.map(({ kind, refId }) => ({ kind, refId })),
    });

    revalidatePath("/admin/people");
    revalidatePath("/admin/people/hierarchy");
    const roleName = created.roleName ? `, ${created.roleName}` : "";
    return `${created.username} can now sign in as ${levelLabel(created.level)}${roleName}.`;
  });
}

export async function setLevelAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");
    const level = requireLevel(text(form, "level"));

    await setStaffLevel({ staffId, level, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return `Level changed to ${levelLabel(level)}.`;
  });
}

/** Give a person a role, or put them back on their level's standard role (empty roleId). */
export async function setRoleAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    const roleId = text(form, "roleId") || null;
    const { roleName } = await setStaffRole({ staffId, roleId, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    if (roleId) return `Role set to ${roleName}.`;
    return roleName ? `Back to the standard role for their level (${roleName}).` : "Back to the standard role for their level.";
  });
}

/** Whose owned records they see: all, their team's, or only their own. */
export async function setReachAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");
    const reach = text(form, "dataReach");

    await setStaffReach({ staffId, reach, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return `Record access set to: ${REACH_LABELS[reach as DataReach].toLowerCase()}.`;
  });
}

/**
 * Give one extra permission, or block one (`effect=deny`). A block wins over
 * whatever their role gives.
 */
export async function grantCapabilityAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");
    const capability = text(form, "capability");
    if (!isCapability(capability)) throw new StaffError("That is not a known capability.");
    const effect = text(form, "effect") === "deny" ? "deny" : "allow";
    const expiresAt = parseExpiry(text(form, "expiresAt"));

    await grantCapability({
      staffId,
      capability,
      effect,
      reason,
      expiresAt,
      grantedBy: ctx.username,
      actor: actorOf(ctx),
    });

    touchPerson(staffId);
    const what = effect === "deny" ? "Blocked" : "Granted";
    return expiresAt ? `${what} until ${expiresAt.toISOString().slice(0, 10)}.` : `${what}.`;
  });
}

export async function revokeCapabilityAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    await revokeCapability({ staffId, capability: text(form, "capability"), actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return "Removed.";
  });
}

export async function addScopeAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");
    const kind = text(form, "kind");
    if (!(SCOPE_KINDS as readonly string[]).includes(kind)) {
      throw new StaffError("Pick a scope kind from the list.");
    }
    const refId = text(form, "refId");
    if (!refId) throw new StaffError("Name the place this scope covers.");

    await addScope({ staffId, kind: kind as ScopeKind, refId, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return `Scope added: ${kind} ${refId}.`;
  });
}

export async function endScopeAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);

    await endScope({ scopeId: text(form, "scopeId"), actor: actorOf(ctx), reason });

    touchPerson(text(form, "staffId"));
    return "Scope ended. The history stays on the record.";
  });
}

export async function revokeSessionsAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    const count = await revokeSessions({ staffId, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return count === 0 ? "They had no signed-in sessions." : `Signed out of ${count} session(s).`;
  });
}

export async function offboardAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    await offboardStaff({ staffId, actor: actorOf(ctx), reason });

    touchPerson(staffId);
    return "Offboarded: sessions ended, grants removed, scopes closed. The audit history is kept.";
  });
}

/**
 * A person's name and job title. `people.edit`, then the hierarchy — anyone
 * may correct their own name; a Super Admin may rename anyone.
 */
export async function updateNameAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("people.edit", reason);
    const staffId = text(form, "staffId");

    await updateStaffName({
      staffId,
      firstName: text(form, "firstName"),
      lastName: text(form, "lastName"),
      jobTitle: text(form, "jobTitle"),
      actor: actorOf(ctx),
      reason,
    });

    touchPerson(staffId);
    return "Name saved.";
  });
}

/* --------------------------------- Roles --------------------------------- */

function capabilitiesFrom(form: FormData): string[] {
  return form.getAll("capability").filter((v): v is string => typeof v === "string");
}

/** Only an L0 creates roles; `roles.ts` refuses anyone else. Returns the new id, for the editor to open it. */
export async function createRoleAction(form: FormData): Promise<ActionResult> {
  let roleId: string | undefined;
  const result = await run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const role = await createRole({
      name: text(form, "name"),
      description: text(form, "description"),
      capabilities: capabilitiesFrom(form),
      actor: actorOf(ctx),
      reason,
    });
    roleId = role.id;
    revalidatePath("/admin/system/roles");
    return `Created the ${role.name} role.`;
  });
  return result.ok && roleId ? { ...result, roleId } : result;
}

/** Rename and re-shape a role. Everyone holding it changes on their next click. */
export async function updateRoleAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const roleId = text(form, "roleId");
    const { role, changed } = await updateRole({
      roleId,
      name: text(form, "name"),
      description: text(form, "description"),
      capabilities: capabilitiesFrom(form),
      actor: actorOf(ctx),
      reason,
    });
    revalidatePath("/admin/system/roles");
    revalidatePath(`/admin/system/roles/${roleId}`);
    revalidatePath("/admin/people");
    const who = role.memberCount === 1 ? "1 person" : `${role.memberCount} people`;
    return `Saved ${changed.join(" and ")}. This applies to ${who} holding ${role.name}.`;
  });
}

export async function archiveRoleAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const roleId = text(form, "roleId");
    await archiveRole({ roleId, actor: actorOf(ctx), reason });
    revalidatePath("/admin/system/roles");
    revalidatePath(`/admin/system/roles/${roleId}`);
    return "Role archived. It can no longer be given to anyone.";
  });
}

export async function restoreRoleAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const roleId = text(form, "roleId");
    await restoreRole({ roleId, actor: actorOf(ctx), reason });
    revalidatePath("/admin/system/roles");
    revalidatePath(`/admin/system/roles/${roleId}`);
    return "Role restored.";
  });
}

/** Read-side guard used by the console pages. */
export async function assertPeopleView(): Promise<void> {
  await requireCapability("people.view");
}

/* --------------------------------- Teams --------------------------------- */

/** L0 and L1 may reshape any team; below them a team change must stay inside the people they manage. */
function mayReshapeAnyTeam(ctx: StaffContext): boolean {
  return ctx.level === "owner" || ctx.level === "lead";
}

/** A team's lead and current members, with the people the actor manages: one lookup for both team actions. */
async function teamAndMine(actor: AccessActor, teamId: string) {
  const [team, members, mine] = await Promise.all([
    prisma.team.findUnique({ where: { id: teamId }, select: { leadId: true } }),
    prisma.teamMember.findMany({ where: { teamId, leftAt: null }, select: { staffId: true } }),
    manageableIds(actor),
  ]);
  if (!team) throw new StaffError("That team no longer exists.");
  return { leadId: team.leadId, members: members.map((m) => m.staffId), mine };
}

export async function createTeamAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    await requireConfirmed("people.edit", reason);
    const team = await createTeam({ name: text(form, "name"), reason });
    revalidatePath("/admin/system/teams");
    return `Created ${team.name}.`;
  });
}

export async function addTeamMemberAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("people.edit", reason);
    const actor = actorOf(ctx);
    const teamId = text(form, "teamId");
    // Joining a team widens what a "team" reach sees, theirs and their
    // teammates': an access change, so the hierarchy applies.
    await assertMayManage(actor, text(form, "staffId"));
    // It widens the lead's and every teammate's reach to this person, and theirs
    // to the teammates, so below L1 the actor must also manage the lead and
    // everyone already on the team (or be one of them).
    if (!mayReshapeAnyTeam(ctx)) {
      const { leadId, members, mine } = await teamAndMine(actor, teamId);
      const inside = (id: string) => id === ctx.staffId || mine.has(id);
      if (leadId && !inside(leadId)) {
        throw new StaffError("That team's lead is outside your own team, so you cannot add people to it. Ask a Senior Admin.");
      }
      if (!members.every(inside)) {
        throw new StaffError("Someone on that team is outside your own team, so you cannot add people to it. Ask a Senior Admin.");
      }
    }
    await addTeamMember({
      teamId,
      staffId: text(form, "staffId"),
      role: text(form, "role") || "member",
      reason,
    });
    revalidatePath("/admin/system/teams");
    return "Added to the team.";
  });
}

export async function endTeamMembershipAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("people.edit", reason);
    const membership = await prisma.teamMember.findUnique({
      where: { id: text(form, "membershipId") },
      select: { staffId: true },
    });
    if (!membership) throw new StaffError("That membership no longer exists.");
    await assertMayManage(actorOf(ctx), membership.staffId);
    await endTeamMembership({ membershipId: text(form, "membershipId"), reason });
    revalidatePath("/admin/system/teams");
    return "Membership ended. The history stays on the record.";
  });
}

export async function setTeamLeadAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("people.edit", reason);
    const actor = actorOf(ctx);
    const staffId = text(form, "staffId");
    const teamId = text(form, "teamId");
    // A team lead sees and manages the team: making someone lead is giving
    // them access, so they must be someone the actor may manage. An L0 may
    // also lead a team themselves.
    if (staffId && !(ctx.level === "owner" && staffId === ctx.staffId)) await assertMayManage(actor, staffId);
    if (!mayReshapeAnyTeam(ctx)) {
      const { leadId, members, mine } = await teamAndMine(actor, teamId);
      // Losing the lead narrows the outgoing lead's reach and managed team, so
      // clearing or replacing them is an access change to them too.
      if (leadId && leadId !== staffId && !mine.has(leadId)) {
        throw new StaffError(
          leadId === ctx.staffId
            ? SELF_EDIT_REFUSAL
            : "That team's lead is outside your own team, so you cannot change its lead. Ask a Senior Admin.",
        );
      }
      // Leading widens the lead's "team" reach to every member, so the actor
      // must manage everyone already on the team as well.
      if (staffId && !members.every((id) => mine.has(id))) {
        throw new StaffError("Someone on that team is outside your own team, so you cannot choose its lead. Ask a Senior Admin.");
      }
    }
    await setTeamLead({ teamId, staffId: staffId || null, reason });
    revalidatePath("/admin/system/teams");
    return staffId ? "Lead set." : "Lead cleared.";
  });
}
