/**
 * Reading a person's role without breaking before the phase17 migration.
 *
 * Every query that works out someone's access — the gate, sign-in, view-as,
 * support routing — selects the role and the grant's allow/deny. Before
 * `database/migrations/phase17` runs, those columns do not exist and the
 * query fails with P2021/P2022. Sign-in is one of those queries, so failing
 * would lock every member of staff out. Instead the query is retried without
 * the new columns, and the person gets the default role for their level —
 * exactly what they had before roles existed, minus finance.
 *
 * Only "the column or table is missing" falls back. Any other failure
 * propagates: treating a dropped connection as "use the legacy access" would
 * silently change what someone can do.
 */

import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";
import { effectiveCapabilities, type Capability, type RoleLike } from "./capabilities";

export const ROLE_SELECT = {
  roleId: true,
  dataReach: true,
  role: { select: { id: true, name: true, capabilities: true, archivedAt: true } },
} as const;

export const GRANT_SELECT = { capability: true, expiresAt: true, effect: true } as const;
export const LEGACY_GRANT_SELECT = { capability: true, expiresAt: true } as const;

/** Once roles are seeded they stay seeded, so a positive answer is kept for good. */
let seeded = false;
let checkedAt = 0;

/**
 * Has the phase17 data step run? A database built by `prisma db push` (CI's
 * test database, or one pushed before the SQL migration) HAS the role columns
 * but no roles in them. It means "roles are not set up yet", so it is treated
 * exactly like the missing columns: no role pickers, no blocks, reach "all".
 * (Access itself does not hinge on this: a null role is the level's standard
 * role either way.)
 *
 * Re-checked at most once a minute while it is still false. A failure to
 * check counts as seeded: that is the normal path (the stored roles apply),
 * not a widening.
 */
export async function rolesSeeded(now: number = Date.now()): Promise<boolean> {
  if (seeded) return true;
  if (now - checkedAt < 60_000 && checkedAt !== 0) return false;
  try {
    const count = await prisma.accessRole.count();
    checkedAt = now;
    seeded = count > 0;
    return seeded;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    return true;
  }
}

/** Tests only: forget what `rolesSeeded` learned. */
export function resetRolesSeededForTests(): void {
  seeded = false;
  checkedAt = 0;
}

export async function withRoleFallback<T>(
  query: (withRoles: boolean) => Promise<T>,
): Promise<{ result: T; rolesReady: boolean }> {
  let result: T;
  try {
    result = await query(true);
  } catch (error) {
    if (!isMissingTableError(error) && !isMissingColumnError(error)) throw error;
    return { result: await query(false), rolesReady: false };
  }
  return { result, rolesReady: await rolesSeeded() };
}

/**
 * The role to hand `resolveAccess`. Never null: no role, and roles not read
 * yet, are both `undefined`, which means their level's standard role.
 */
export function roleOf(
  row: { role?: { capabilities: string[] } | null } | null | undefined,
  rolesReady: boolean,
): RoleLike {
  if (!rolesReady) return undefined;
  return row?.role ?? undefined;
}

/**
 * The ids of active staff who hold `capability`, oldest first, by the rule
 * every gate uses (role + allow grants − blocks, within the level's ceiling).
 * A level alone, or a blocked grant row, is not holding it.
 */
export async function activeStaffHolding(capability: Capability, now: Date = new Date()): Promise<string[]> {
  const read = await withRoleFallback((withRoles) =>
    prisma.staffMember.findMany({
      where: { status: "active" },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        level: true,
        ...(withRoles ? { role: ROLE_SELECT.role } : {}),
        grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
      },
    }),
  );
  const staff = read.result as unknown as Array<
    (typeof read.result)[number] & { role?: { capabilities: string[] } | null }
  >;
  return staff
    .filter((member) => effectiveCapabilities(member.level, member.grants, now, roleOf(member, read.rolesReady)).has(capability))
    .map((member) => member.id);
}
