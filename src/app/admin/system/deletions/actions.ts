"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { columnReady, PHASE14_PENDING } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { deletionSchedule } from "@/lib/tutor/account-deletion";

import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { restoreTutorAction } from "../../_lib/account-actions";
import { mutateAs } from "../../_lib/audit";
import type { ReasonActionResult } from "../../_ui/ReasonActionButton";

const reasonField = z
  .string({ message: "Write a reason." })
  .trim()
  .min(8, { message: "Write a reason of at least 8 characters." })
  .max(500, { message: "Keep the reason under 500 characters." });

const cancelSchema = z.object({
  userId: z.string({ message: "Pick an account." }).trim().min(1, { message: "Pick an account." }).max(64, { message: "That account id is not valid." }),
  reason: reasonField,
});

const restoreSchema = z.object({
  tutorId: z.string({ message: "Pick a tutor." }).trim().min(1, { message: "Pick a tutor." }).max(64, { message: "That tutor id is not valid." }),
  reason: reasonField,
});

/** Thrown inside a transaction to roll it back with a sentence for the dialog. */
class Refused extends Error {}

/**
 * `notFound()` from a capability gate travels as an error with a NEXT_ digest.
 * A dialog cannot render a 404, so a denial becomes a message; any other Next
 * control flow (a redirect) keeps travelling.
 */
function deniedByGate(error: unknown): ReasonActionResult | null {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string" || !digest.startsWith("NEXT_")) return null;
  if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) return { ok: false, error: "You do not have access to do that." };
  throw error;
}

/**
 * Staff delete a student account (or a tutor login with no profile), with the
 * same 30-day window a self-service deletion has.
 *
 * This replaced a hard delete. The account is signed out and, if it was
 * active, suspended, so the person cannot sign in and cancel it themselves; the
 * row stays whole until `eraseDueDeletions` runs the DPDP erase on the date.
 * Cancelling here puts it back exactly as it was.
 *
 * A live tutor profile is refused: it has its own recoverable delete, which
 * also takes the public page down, and erasing the login from here would
 * strand the profile.
 */
export async function scheduleAccountDeletionAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = cancelSchema.safeParse({ userId: form.get("userId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { userId, reason } = parsed.data;
  try {
    const ctx = await requireConfirmed("access.manage", reason);
    if (!(await columnReady("User", "deletionScheduledFor"))) return { ok: false, error: PHASE14_PENDING };

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        deletedAt: true,
        deletionScheduledFor: true,
        staffMember: { select: { id: true } },
        roles: { select: { role: { select: { name: true } } } },
        tutorProfile: { select: { id: true, deletedAt: true } },
      },
    });
    if (!user || user.deletedAt) return { ok: false, error: "That account no longer exists, or it is already deleted." };
    // Same rule as the erase that will run on the date: a console login is never closed from here.
    if (user.staffMember || user.roles.some((entry) => entry.role.name !== "viewer")) {
      return { ok: false, error: "That is a staff login. Remove their staff access on the access screen first." };
    }
    if (user.tutorProfile && !user.tutorProfile.deletedAt) {
      return { ok: false, error: "This login has a tutor profile. Delete the tutor from its record instead: that takes the public page down and can be restored for 30 days." };
    }
    if (user.deletionScheduledFor) return { ok: false, error: "A deletion is already scheduled for this account. It is on Pending deletions." };

    const { requestedAt, scheduledFor } = deletionSchedule(new Date());
    // Only an active account is suspended, and the audit row says so, so a
    // cancel puts back an account that was already paused exactly as paused.
    const suspendedByDeletion = user.status === "active";
    await mutateAs(ctx, {
      action: "account.deletion_scheduled",
      entityType: "User",
      entityId: userId,
      reason,
      before: { status: user.status, deletionScheduledFor: null },
      after: { status: suspendedByDeletion ? "suspended" : user.status, deletionScheduledFor: scheduledFor.toISOString() },
      metadata: { by: "staff", scheduledFor: scheduledFor.toISOString(), suspendedByDeletion },
      run: async (tx) => {
        const scheduled = await tx.user.updateMany({
          where: { id: userId, deletedAt: null, deletionScheduledFor: null },
          data: {
            deletionRequestedAt: requestedAt,
            deletionScheduledFor: scheduledFor,
            ...(suspendedByDeletion ? { status: "suspended" as const } : {}),
          },
        });
        if (scheduled.count === 0) throw new Refused("Someone changed this account a moment ago. Reload and try again.");
        await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: requestedAt } });
        await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: requestedAt } });
        return scheduled.count;
      },
    });

    revalidatePath("/admin/system/deletions");
    revalidatePath(`/admin/students/${userId}`);
    const on = scheduledFor.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
    return {
      ok: true,
      message: `Deletion scheduled. They are signed out${suspendedByDeletion ? " and cannot sign in" : ""}; the account is erased on ${on} unless you cancel it on Pending deletions.`,
    };
  } catch (error) {
    const denied = deniedByGate(error);
    if (denied) return denied;
    if (error instanceof Refused) return { ok: false, error: error.message };
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need access-management rights and a reason to do this." };
    console.error("[deletions] schedule failed", error);
    return { ok: false, error: "The deletion was not scheduled. Nothing was changed." };
  }
}

/**
 * Staff stop a scheduled deletion (the person asked by phone, say). If the
 * deletion was scheduled by staff and suspended the account, the account is
 * made active again; one that was paused before stays paused.
 */
export async function cancelScheduledDeletionAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = cancelSchema.safeParse({ userId: form.get("userId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  try {
    const ctx = await requireConfirmed("access.manage", parsed.data.reason);
    if (!(await columnReady("User", "deletionScheduledFor"))) return { ok: false, error: PHASE14_PENDING };

    const cleared = await mutateAs(ctx, {
      action: "account.deletion_cancelled",
      entityType: "User",
      entityId: parsed.data.userId,
      reason: parsed.data.reason,
      metadata: { by: "staff" },
      run: async (tx) => {
        const before = await tx.user.findUnique({
          where: { id: parsed.data.userId },
          select: { deletionScheduledFor: true, deletedAt: true, status: true },
        });
        if (!before || before.deletedAt || !before.deletionScheduledFor) return { count: 0, reactivated: false };
        const scheduledBy = await tx.auditLog.findFirst({
          where: { entityType: "User", entityId: parsed.data.userId, action: "account.deletion_scheduled" },
          orderBy: { createdAt: "desc" },
          select: { metadata: true },
        });
        const reactivate =
          before.status === "suspended" &&
          (scheduledBy?.metadata as { suspendedByDeletion?: unknown } | null)?.suspendedByDeletion === true;
        const result = await tx.user.updateMany({
          where: { id: parsed.data.userId, deletedAt: null },
          data: { deletionRequestedAt: null, deletionScheduledFor: null, ...(reactivate ? { status: "active" as const } : {}) },
        });
        return { count: result.count, reactivated: reactivate && result.count > 0 };
      },
    });
    if (cleared.count === 0) return { ok: false, error: "That account has no deletion scheduled, or it has already been erased." };
    revalidatePath("/admin/system/deletions");
    revalidatePath(`/admin/students/${parsed.data.userId}`);
    return { ok: true, message: cleared.reactivated ? "Deletion cancelled. The account stays and can sign in again." : "Deletion cancelled. The account stays." };
  } catch (error) {
    const denied = deniedByGate(error);
    if (denied) return denied;
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need access-management rights and a reason to do this." };
    return { ok: false, error: error instanceof Error ? error.message : "Could not cancel the deletion." };
  }
}

/** Restore from the "Recently deleted tutors" panel: the same restore the tutor record offers. */
export async function restoreDeletedTutorAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = restoreSchema.safeParse({ tutorId: form.get("tutorId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const result = await restoreTutorAction(parsed.data);
  if (result.ok) revalidatePath("/admin/system/deletions");
  return result;
}
