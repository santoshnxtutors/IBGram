"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { AccessDeniedError, requireConfirmed } from "../_lib/access";
import { mutateAs } from "../_lib/audit";
import type { ReasonActionResult } from "../_ui/ReasonActionButton";

const revokeSchema = z.object({
  inviteId: z.string({ message: "Pick an invite." }).trim().min(1, { message: "Pick an invite." }).max(64, { message: "That invite id is not valid." }),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, { message: "Write a reason of at least 8 characters." })
    .max(500, { message: "Keep the reason under 500 characters." }),
});

/** Withdraw a parent invite a student (or staff) sent, before it is accepted. */
export async function revokeParentInviteAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = revokeSchema.safeParse({ inviteId: form.get("inviteId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  try {
    const ctx = await requireConfirmed("families.manage", parsed.data.reason);
    const now = new Date();
    const result = await mutateAs(ctx, {
      action: "family.invite_revoked",
      entityType: "ParentInvite",
      entityId: parsed.data.inviteId,
      reason: parsed.data.reason,
      run: (tx) =>
        tx.parentInvite.updateMany({
          where: { id: parsed.data.inviteId, acceptedAt: null, revokedAt: null },
          data: { revokedAt: now },
        }),
    });
    if (result.count === 0) return { ok: false, error: "That invite was already accepted or withdrawn." };
    revalidatePath("/admin/families");
    return { ok: true, message: "Invite withdrawn. The link no longer works." };
  } catch (error) {
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need family-management rights and a reason." };
    return { ok: false, error: error instanceof Error ? error.message : "Could not withdraw the invite." };
  }
}
