import type { NextRequest } from "next/server";
import { z } from "zod";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { deletionSchedule } from "@/lib/tutor/account-deletion";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  confirm: z.literal("DELETE", { message: "Type DELETE to confirm." }),
  reason: z.string({ message: "Reason must be text." }).trim().max(120, { message: "Keep the reason under 120 characters." }).default(""),
  feedback: z.string({ message: "Feedback must be text." }).trim().max(1000, { message: "Keep feedback under 1000 characters." }).default(""),
});

/**
 * The signed-in student or tutor asks for their account to be deleted.
 *
 * Schedules it 30 days out, exactly like the dashboard forms: the automation
 * tick erases it on the date, and signing in and pressing Cancel restores it.
 * This route used to erase on the spot, which skipped the way back.
 */
export async function POST(request: NextRequest) {
  const user = await getServerUser();
  if (!user) return jsonNoStore({ error: "Please sign in again." }, { status: 401 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });

  const { requestedAt, scheduledFor } = deletionSchedule(new Date());
  const scheduled = await prisma.$transaction(async (tx) => {
    const result = await tx.user.updateMany({
      where: { id: user.id, deletedAt: null, deletionScheduledFor: null },
      data: { deletionRequestedAt: requestedAt, deletionScheduledFor: scheduledFor },
    });
    if (result.count === 0) return false;
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "account.deletion_scheduled",
        entityType: "User",
        entityId: user.id,
        metadata: {
          by: "self",
          via: "api",
          scheduledFor: scheduledFor.toISOString(),
          reason: parsed.data.reason,
          feedback: parsed.data.feedback,
        },
      },
    });
    return true;
  });

  if (!scheduled) return jsonNoStore({ error: "Your account is already scheduled for deletion." }, { status: 409 });
  return jsonNoStore({ ok: true, scheduledFor: scheduledFor.toISOString() });
}
