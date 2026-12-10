import "server-only";

import { Prisma } from "@prisma/client";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import { REACH_ALL, type StaffContext } from "../../_lib/access";
import { eraseAccountAs, lapsesAt, RECOVERY_WINDOW_DAYS, SOFT_DELETE_ACTION } from "../../_lib/account-control";
import { mutateAs } from "../../_lib/audit";

/**
 * The end of a deleted tutor's 30-day recovery window.
 *
 * `softDeleteTutor` hides a tutor at once and keeps everything for 30 days so
 * a mistake can be undone; `restoreTutor` refuses after that. This sweep does
 * the rest: once the window has lapsed the record is erased under DPDP, through
 * the same `eraseAccountAs` staff use, audited under a scheduler actor.
 * Payments and the audit trail are kept, as with every erase.
 *
 * Only deletes made through the recovery path are swept: their slug is parked
 * as `deleted-<ms>-<slug>`. Tutors the older archive route removed were never
 * promised an erase, so they are left alone.
 */

/** A cron is not a staff member. The `env:` prefix stores a null actor id. */
export const TUTOR_ERASE_SWEEPER: StaffContext = {
  staffId: "env:tutor-deletion-sweep",
  userId: "env:tutor-deletion-sweep",
  username: "tutor-deletion-sweep",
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

/** An erase is a long transaction; ten per tick keeps the tick inside its budget. */
export const TUTOR_ERASE_BATCH = 10;

/** The name an erase writes on the tutor row (`eraseAccountAs` writes the same words). */
export const ERASED_NAME = "Erased account";

const DAY_MS = 86_400_000;
const ERASED = "[erased]";
const LONG_TX = { timeout: 20_000, maxWait: 20_000 } as const;

export type TutorEraseResult = {
  erased: string[];
  failed: Array<{ tutorId: string; error: string }>;
};

/**
 * A tutor with no login cannot go through `eraseAccountAs`, which erases a
 * User. This is its tutor half, kept in step with it: identity fields, the
 * profile's free text, location notes, document pointers and the recovery
 * snapshot on the audit row. `deletedAt` is left as it was, so the record
 * never looks freshly deleted (and restorable) again.
 */
async function eraseTutorWithoutLogin(tutorId: string, deletedAt: Date, now: Date): Promise<void> {
  const verificationsReady = await tableReady("TutorVerification");
  await mutateAs(TUTOR_ERASE_SWEEPER, {
    action: "account.erase",
    entityType: "Tutor",
    entityId: tutorId,
    reason: recoveryReason(deletedAt),
    metadata: { erasedAt: now.toISOString(), irreversible: true, hadLogin: false, source: "tutor-deletion-sweep" },
    transaction: LONG_TX,
    run: async (tx) => {
      const claimed = await tx.tutor.updateMany({
        where: { id: tutorId, userId: null, displayName: { not: ERASED_NAME } },
        data: { displayName: ERASED_NAME, email: null, phone: null, headline: null, bio: null, about: null, avatarUrl: null },
      });
      // Erased by another tick, or a login was linked meanwhile: roll back, no audit row.
      if (claimed.count === 0) throw new Error("Already erased, or a login was linked to it since the sweep read it.");
      await tx.tutorProfile.updateMany({ where: { tutorId }, data: { education: null, metadata: Prisma.DbNull } });
      await tx.tutorLocation.updateMany({ where: { tutorId }, data: { notes: null } });
      await tx.tutorReachPage.updateMany({ where: { tutorId, status: "published" }, data: { status: "draft" } });
      if (verificationsReady) {
        await tx.tutorVerification.updateMany({ where: { tutorId }, data: { storageKey: "", filename: ERASED } });
      }
      await tx.auditLog.updateMany({
        where: { action: SOFT_DELETE_ACTION, entityType: "Tutor", entityId: tutorId },
        data: { beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull },
      });
      return { erased: true };
    },
  });
}

function recoveryReason(deletedAt: Date): string {
  return `Tutor deleted ${deletedAt.toISOString()}; the ${RECOVERY_WINDOW_DAYS}-day recovery window ended ${lapsesAt(deletedAt).toISOString()}.`;
}

/**
 * Erase every recoverable tutor delete whose window has ended. Bounded,
 * idempotent (an erased tutor is never picked again) and safe every 5 minutes.
 * Never throws for one tutor: a failure is reported and the rest still run.
 */
export async function sweepLapsedTutorDeletions(now: Date = new Date()): Promise<TutorEraseResult> {
  const due = await prisma.tutor.findMany({
    where: {
      // Exactly the instant `restoreTutor` starts refusing: daysRemaining <= 0.
      deletedAt: { lte: new Date(now.getTime() - RECOVERY_WINDOW_DAYS * DAY_MS) },
      slug: { startsWith: "deleted-" },
      displayName: { not: ERASED_NAME },
      // A login that became staff after the delete is refused by the erase;
      // left out here so it cannot hold the head of the queue every tick.
      OR: [{ userId: null }, { owner: { staffMember: null, roles: { every: { role: { name: "viewer" } } } } }],
    },
    orderBy: { deletedAt: "asc" },
    take: TUTOR_ERASE_BATCH,
    select: { id: true, userId: true, deletedAt: true },
  });

  const result: TutorEraseResult = { erased: [], failed: [] };
  for (const tutor of due) {
    if (!tutor.deletedAt) continue;
    try {
      if (tutor.userId) {
        await eraseAccountAs(TUTOR_ERASE_SWEEPER, {
          userId: tutor.userId,
          reason: recoveryReason(tutor.deletedAt),
          metadata: { source: "tutor-deletion-sweep", tutorId: tutor.id },
        });
      } else {
        await eraseTutorWithoutLogin(tutor.id, tutor.deletedAt, now);
      }
      result.erased.push(tutor.id);
    } catch (error) {
      result.failed.push({ tutorId: tutor.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
