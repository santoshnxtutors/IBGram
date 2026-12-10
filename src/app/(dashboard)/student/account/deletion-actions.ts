"use server";

/**
 * "Delete my account", with a 30-day way back — for students and parents.
 *
 * Scheduling writes `User.deletionRequestedAt` / `deletionScheduledFor`
 * (phase14), signs out every OTHER device, and leaves the account working:
 * signing in and pressing Cancel restores it. The automation tick erases
 * accounts whose date has passed (`eraseDueDeletions`); nothing here deletes.
 *
 * The user is always the signed-in one — never an id from the form, and never
 * a `?child=`: a parent cannot schedule a child's deletion from here.
 */

import { createHash } from "node:crypto";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { columnReady } from "@/lib/admin/schema-ready";
import { getStudentUser } from "@/lib/student/viewer";
import { SESSION_COOKIE } from "@/lib/backend-proxy";
import { prisma } from "@/lib/db";
import { deletionSchedule } from "@/lib/tutor/account-deletion";

export type DeletionResult = { ok: true; message: string } | { ok: false; error: string };

const scheduleSchema = z.object({
  confirm: z.literal("DELETE", { message: "Type DELETE to confirm." }),
  reason: z
    .string({ message: "Tell us why you are leaving." })
    .trim()
    .min(1, { message: "Tell us why you are leaving." })
    .max(120, { message: "Keep the reason under 120 characters." }),
});

const NOT_MIGRATED = "Scheduled deletion is not switched on yet. Message the IBGram team and they will handle it.";

async function signedInStudent(): Promise<{ id: string } | null> {
  const user = await getStudentUser().catch(() => null);
  return user && user.accountType !== "tutor" ? { id: user.id } : null;
}

function refresh(): void {
  revalidatePath("/student", "layout");
}

export async function scheduleStudentDeletion(_previous: unknown, form: FormData): Promise<DeletionResult> {
  const user = await signedInStudent();
  if (!user) return { ok: false, error: "Please sign in again." };

  const parsed = scheduleSchema.safeParse({ confirm: form.get("confirm") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form." };
  if (!(await columnReady("User", "deletionScheduledFor"))) return { ok: false, error: NOT_MIGRATED };

  const { requestedAt, scheduledFor } = deletionSchedule(new Date());
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const keep = token ? createHash("sha256").update(token).digest("hex") : null;

  try {
    const signedOut = await prisma.$transaction(async (tx) => {
      const scheduled = await tx.user.updateMany({
        where: { id: user.id, deletedAt: null, deletionScheduledFor: null },
        data: { deletionRequestedAt: requestedAt, deletionScheduledFor: scheduledFor },
      });
      if (scheduled.count === 0) return null;

      // Every other device; this browser stays signed in so it can cancel.
      const revoked = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, ...(keep ? { NOT: { tokenHash: keep } } : {}) },
        data: { revokedAt: requestedAt },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "account.deletion_scheduled",
          entityType: "User",
          entityId: user.id,
          metadata: {
            by: "self",
            accountType: "student",
            scheduledFor: scheduledFor.toISOString(),
            reason: parsed.data.reason,
            otherDevicesSignedOut: revoked.count,
          },
        },
      });
      return revoked.count;
    });

    if (signedOut === null) return { ok: false, error: "Your account is already scheduled for deletion." };
    refresh();
    return {
      ok: true,
      message: `Scheduled. Your account will be deleted in 30 days${signedOut ? `, and ${signedOut} other ${signedOut === 1 ? "device was" : "devices were"} signed out` : ""}. You can cancel any time before then.`,
    };
  } catch {
    return { ok: false, error: "We could not schedule the deletion. Please try again." };
  }
}

export async function cancelStudentDeletion(): Promise<DeletionResult> {
  const user = await signedInStudent();
  if (!user) return { ok: false, error: "Please sign in again." };
  if (!(await columnReady("User", "deletionScheduledFor"))) return { ok: false, error: NOT_MIGRATED };

  try {
    const cancelled = await prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: user.id, deletedAt: null, deletionScheduledFor: { not: null } },
        data: { deletionRequestedAt: null, deletionScheduledFor: null },
      });
      if (result.count === 0) return false;
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "account.deletion_cancelled",
          entityType: "User",
          entityId: user.id,
          metadata: { by: "self", accountType: "student" },
        },
      });
      return true;
    });
    if (!cancelled) return { ok: false, error: "There is no deletion scheduled on your account." };
    refresh();
    return { ok: true, message: "Deletion cancelled. Your account stays exactly as it is." };
  } catch {
    return { ok: false, error: "We could not cancel the deletion. Please try again." };
  }
}
