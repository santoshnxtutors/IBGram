"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { columnReady, PHASE14_PENDING } from "@/lib/admin/schema-ready";

import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import type { ReasonActionResult } from "../../_ui/ReasonActionButton";

const cancelSchema = z.object({
  userId: z.string({ message: "Pick an account." }).trim().min(1, { message: "Pick an account." }).max(64, { message: "That account id is not valid." }),
  reason: z.string({ message: "Write a reason." }).trim().min(8, { message: "Write a reason of at least 8 characters." }).max(500, { message: "Keep the reason under 500 characters." }),
});

/** Staff stop a scheduled self-service deletion (the person asked by phone, say). */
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
          select: { deletionScheduledFor: true, deletedAt: true },
        });
        if (!before || before.deletedAt || !before.deletionScheduledFor) return { count: 0 };
        return tx.user.updateMany({
          where: { id: parsed.data.userId, deletedAt: null },
          data: { deletionRequestedAt: null, deletionScheduledFor: null },
        });
      },
    });
    if (cleared.count === 0) return { ok: false, error: "That account has no deletion scheduled, or it has already been erased." };
    revalidatePath("/admin/system/deletions");
    return { ok: true, message: "Deletion cancelled. The account stays." };
  } catch (error) {
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need access-management rights and a reason to do this." };
    return { ok: false, error: error instanceof Error ? error.message : "Could not cancel the deletion." };
  }
}
