"use server";

import { revalidatePath } from "next/cache";

import { requireCapability, requireConfirmed, getStaffContext, AccessDeniedError } from "./access";
import { SCOPE_KINDS, type ScopeKind } from "./scope";
import { isCapability, outranks, type StaffLevelName, STAFF_LEVELS } from "./capabilities";
import {
  StaffError,
  addScope,
  addStaff,
  addTeamMember,
  createTeam,
  endScope,
  endTeamMembership,
  setTeamLead,
  grantCapability,
  offboardStaff,
  revokeCapability,
  revokeSessions,
  setStaffLevel,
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

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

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
  if (!(STAFF_LEVELS as readonly string[]).includes(value)) {
    throw new StaffError("Pick a level from the list.");
  }
  return value as StaffLevelName;
}

export async function addPersonAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    await requireConfirmed("access.manage", reason);

    const level = requireLevel(text(form, "level"));
    const actor = await getStaffContext();
    if (!actor) throw new StaffError("You must be signed in.");
    // Nobody creates a peer or a senior; that is how an operator quietly
    // becomes an owner.
    if (!outranks(actor.level, level)) {
      throw new StaffError("You cannot add someone at your own level or above.");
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
    });

    revalidatePath("/admin/people");
    return `${created.username} can now sign in as ${created.level}.`;
  });
}

export async function setLevelAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    await setStaffLevel({
      staffId,
      level: requireLevel(text(form, "level")),
      actorLevel: ctx.level,
      reason,
    });

    revalidatePath(`/admin/people/${staffId}`);
    revalidatePath("/admin/people");
    return "Level changed.";
  });
}

export async function grantCapabilityAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");
    const capability = text(form, "capability");
    if (!isCapability(capability)) throw new StaffError("That is not a known capability.");

    const expiresRaw = text(form, "expiresAt");
    let expiresAt: Date | null = null;
    if (expiresRaw) {
      const parsed = new Date(expiresRaw);
      if (Number.isNaN(parsed.getTime())) throw new StaffError("That expiry date is not a date.");
      if (parsed.getTime() <= Date.now()) {
        throw new StaffError("An expiry in the past would grant nothing. Leave it blank for no expiry.");
      }
      expiresAt = parsed;
    }

    await grantCapability({
      staffId,
      capability,
      reason,
      expiresAt,
      grantedBy: ctx.username,
      actorLevel: ctx.level,
      actorCapabilities: ctx.capabilities,
    });

    revalidatePath(`/admin/people/${staffId}`);
    return expiresAt ? `Granted until ${expiresAt.toISOString().slice(0, 10)}.` : "Granted.";
  });
}

export async function revokeCapabilityAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    await revokeCapability({ staffId, capability: text(form, "capability"), actorLevel: ctx.level, reason });

    revalidatePath(`/admin/people/${staffId}`);
    return "Revoked.";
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

    await addScope({ staffId, kind: kind as ScopeKind, refId, actorLevel: ctx.level, reason });

    revalidatePath(`/admin/people/${staffId}`);
    return `Scope added: ${kind} ${refId}.`;
  });
}

export async function endScopeAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);

    await endScope({ scopeId: text(form, "scopeId"), actorLevel: ctx.level, reason });

    revalidatePath(`/admin/people/${text(form, "staffId")}`);
    return "Scope ended. The history stays on the record.";
  });
}

export async function revokeSessionsAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    const count = await revokeSessions({ staffId, actorLevel: ctx.level, reason });

    revalidatePath(`/admin/people/${staffId}`);
    return count === 0 ? "They had no signed-in sessions." : `Signed out of ${count} session(s).`;
  });
}

export async function offboardAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const staffId = text(form, "staffId");

    await offboardStaff({ staffId, actorLevel: ctx.level, reason });

    revalidatePath(`/admin/people/${staffId}`);
    revalidatePath("/admin/people");
    return "Offboarded: sessions ended, grants removed, scopes closed. The audit history is kept.";
  });
}

/** Read-side guard used by the console pages. */
export async function assertPeopleView(): Promise<void> {
  await requireCapability("people.view");
}

/* --------------------------------- Teams --------------------------------- */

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
    await requireConfirmed("people.edit", reason);
    await addTeamMember({
      teamId: text(form, "teamId"),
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
    await requireConfirmed("people.edit", reason);
    await endTeamMembership({ membershipId: text(form, "membershipId"), reason });
    revalidatePath("/admin/system/teams");
    return "Membership ended. The history stays on the record.";
  });
}

export async function setTeamLeadAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = text(form, "reason");
    await requireConfirmed("people.edit", reason);
    const staffId = text(form, "staffId");
    await setTeamLead({ teamId: text(form, "teamId"), staffId: staffId || null, reason });
    revalidatePath("/admin/system/teams");
    return staffId ? "Lead set." : "Lead cleared.";
  });
}
