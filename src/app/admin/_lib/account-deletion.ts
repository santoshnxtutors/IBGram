import "server-only";

import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { columnReady } from "@/lib/admin/schema-ready";

import { REACH_ALL, type StaffContext } from "./access";
import { eraseAccountAs } from "./account-control";

/**
 * The 30-day self-service deletion window, staff side.
 *
 * A student or tutor asks to delete their account; the account pages set
 * `User.deletionRequestedAt` and `deletionScheduledFor` (now + 30 days). This
 * module lists the pending ones for staff, and erases the ones whose date has
 * passed through the SAME DPDP erase staff use (`eraseAccountAs`), audited
 * under a scheduler actor. Cancelling (by the person, or by staff here) clears
 * both columns; a cleared row is never swept.
 */

/** A cron is not a staff member. The `env:` prefix stores a null actor id. */
export const DELETION_SWEEPER: StaffContext = {
  staffId: "env:account-deletion-cron",
  userId: "env:account-deletion-cron",
  username: "account-deletion-cron",
  email: null,
  level: "viewer",
  capabilities: new Set(),
  scopes: [],
  roleId: null,
  roleName: null,
  reach: REACH_ALL,
  impersonating: null,
  ip: null,
  userAgent: null,
};

/** Bounded per tick: an erase is a long transaction and the tick has a time budget. */
export const SWEEP_LIMIT = 10;

export type PendingDeletion = {
  userId: string;
  name: string;
  email: string;
  kind: "tutor" | "student";
  requestedAt: Date | null;
  scheduledFor: Date;
  overdue: boolean;
};

export async function listPendingDeletions(now: Date = new Date()): Promise<{
  rows: PendingDeletion[];
  error: string | null;
}> {
  try {
    const users = await prisma.user.findMany({
      where: { deletedAt: null, deletionScheduledFor: { not: null } },
      orderBy: [{ deletionScheduledFor: "asc" }],
      take: 300,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        username: true,
        email: true,
        deletionRequestedAt: true,
        deletionScheduledFor: true,
        tutorProfile: { select: { id: true } },
      },
    });
    return {
      rows: users.map((user) => ({
        userId: user.id,
        name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username,
        email: user.email,
        kind: user.tutorProfile ? "tutor" : "student",
        requestedAt: user.deletionRequestedAt,
        scheduledFor: user.deletionScheduledFor!,
        overdue: user.deletionScheduledFor!.getTime() <= now.getTime(),
      })),
      error: null,
    };
  } catch (error) {
    if (isMissingColumnError(error)) {
      return { rows: [], error: "Self-service deletion needs the phase14 migration, which has not been applied yet." };
    }
    return { rows: [], error: error instanceof Error ? error.message : "Could not load pending deletions." };
  }
}

export type SweepResult = {
  erased: string[];
  failed: Array<{ userId: string; error: string }>;
  skipped?: string;
};

/**
 * Erase every account whose window has ended. Called by the automation tick
 * route. Never throws: one account that cannot be erased (a staff login, say)
 * is reported and the rest still run.
 */
export async function eraseDueDeletions(now: Date = new Date()): Promise<SweepResult> {
  if (!(await columnReady("User", "deletionScheduledFor"))) {
    return { erased: [], failed: [], skipped: "phase14 migration not applied" };
  }

  const due = await prisma.user.findMany({
    // Staff logins are never erased by the sweep (eraseAccountAs refuses them),
    // so they are left out here; otherwise ten of them at the head of the
    // queue would fail every tick and starve everyone behind them. They stay
    // on the pending list as overdue for a person to resolve.
    where: {
      deletedAt: null,
      deletionScheduledFor: { lte: now },
      staffMember: null,
      roles: { every: { role: { name: "viewer" } } },
    },
    orderBy: [{ deletionScheduledFor: "asc" }],
    take: SWEEP_LIMIT,
    select: { id: true, deletionRequestedAt: true, deletionScheduledFor: true },
  });

  const result: SweepResult = { erased: [], failed: [] };
  for (const user of due) {
    try {
      await eraseAccountAs(DELETION_SWEEPER, {
        userId: user.id,
        reason: `Self-service deletion: requested ${user.deletionRequestedAt?.toISOString() ?? "(date not recorded)"}, 30-day window ended ${user.deletionScheduledFor!.toISOString()}.`,
        metadata: { source: "self-service-deletion" },
        onlyIfDueBy: now,
      });
      result.erased.push(user.id);
    } catch (error) {
      result.failed.push({ userId: user.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
