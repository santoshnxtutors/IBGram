"use server";

/**
 * "Delete my account", with a 30-day way back — for tutors.
 *
 * Scheduling writes `User.deletionRequestedAt` / `deletionScheduledFor`, signs
 * out every OTHER device, and leaves the account working: signing in and
 * pressing Cancel restores it. The automation tick erases accounts whose date
 * has passed through the existing erase path; nothing here deletes a row.
 *
 * The user is the signed-in one, always. No id is read from the form.
 */

import { createHash } from "node:crypto";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { SESSION_COOKIE } from "@/lib/backend-proxy";
import { prisma } from "@/lib/db";
import { deletionSchedule } from "@/lib/tutor/account-deletion";

import { isMissingSchema } from "./t4-data";

type Result = { ok: true; message: string } | { ok: false; error: string };

const scheduleSchema = z.object({
  confirm: z.literal("DELETE", { message: "Type DELETE to confirm." }),
  reason: z
    .string({ message: "Tell us why you are leaving." })
    .trim()
    .min(1, { message: "Tell us why you are leaving." })
    .max(120, { message: "Keep the reason under 120 characters." }),
  feedback: z
    .string({ message: "Feedback must be text." })
    .trim()
    .max(1000, { message: "Keep the feedback under 1,000 characters." }),
});

const NOT_MIGRATED = "Scheduled deletion is not switched on in this environment yet. Please try again later.";

async function signedInTutor(): Promise<{ id: string } | null> {
  const user = await getServerUser().catch(() => null);
  return user && user.accountType === "tutor" ? { id: user.id } : null;
}

function refresh(): void {
  revalidatePath("/tutor", "layout");
}

export async function scheduleTutorDeletionAction(form: FormData): Promise<Result> {
  const user = await signedInTutor();
  if (!user) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = scheduleSchema.safeParse({
    confirm: form.get("confirm") ?? "",
    reason: form.get("reason") ?? "",
    feedback: form.get("feedback") ?? "",
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form." };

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

      // Every other device, revoked rather than deleted: the rows are the
      // record of the sign-ins. This browser stays signed in so it can cancel.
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
            accountType: "tutor",
            scheduledFor: scheduledFor.toISOString(),
            reason: parsed.data.reason,
            feedback: parsed.data.feedback,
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
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    return { ok: false, error: "We could not schedule the deletion. Please try again." };
  }
}

export async function cancelTutorDeletionAction(): Promise<Result> {
  const user = await signedInTutor();
  if (!user) return { ok: false, error: "Sign in as a tutor to do that." };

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
          metadata: { by: "self", accountType: "tutor" },
        },
      });
      return true;
    });
    if (!cancelled) return { ok: false, error: "There is no deletion scheduled on your account." };
    refresh();
    return { ok: true, message: "Deletion cancelled. Your account and profile stay exactly as they are." };
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    return { ok: false, error: "We could not cancel the deletion. Please try again." };
  }
}
