/**
 * The 30-day account deletion window, as the tutor sees it. Pure: no clock,
 * no Prisma. The erase itself is the automation tick's job.
 */

export const DELETION_GRACE_DAYS = 30;

const DAY_MS = 86_400_000;

/** Requested now, erased `DELETION_GRACE_DAYS` later. */
export function deletionSchedule(now: Date): { requestedAt: Date; scheduledFor: Date } {
  return { requestedAt: now, scheduledFor: new Date(now.getTime() + DELETION_GRACE_DAYS * DAY_MS) };
}

/**
 * The banner sentence, or null when nothing is scheduled.
 *
 * Days are rounded UP: with 29 days and an hour left the tutor still has 30
 * calendar chances to change their mind, and "0 days" must never show while
 * the account still exists.
 */
export function deletionNotice(scheduledFor: Date | null | undefined, now: Date): { daysLeft: number; sentence: string } | null {
  if (!scheduledFor) return null;
  const daysLeft = Math.max(1, Math.ceil((scheduledFor.getTime() - now.getTime()) / DAY_MS));
  const on = scheduledFor.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
  return {
    daysLeft,
    sentence: `Your account and tutor profile will be permanently deleted on ${on} (${daysLeft} ${daysLeft === 1 ? "day" : "days"} from now). Until then you can cancel and keep everything.`,
  };
}
