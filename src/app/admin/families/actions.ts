"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";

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

/** Thrown inside the transaction when nothing was withdrawn, so the audit row rolls back with it. */
class NothingToWithdraw extends Error {}

/** Withdraw a parent invite a student (or staff) sent, before it is accepted. */
export async function revokeParentInviteAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = revokeSchema.safeParse({ inviteId: form.get("inviteId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  try {
    const ctx = await requireConfirmed("families.manage", parsed.data.reason);
    const invite = await prisma.parentInvite.findUnique({
      where: { id: parsed.data.inviteId },
      select: { id: true, familyId: true, studentId: true },
    });
    if (!invite) return { ok: false, error: "That invite no longer exists. Reload the page." };
    const now = new Date();
    await mutateAs(ctx, {
      action: "family.invite_revoked",
      // On the student the invite is about, with the family in the metadata:
      // the ids each member's record reads its trail by (student-360.ts).
      entityType: "User",
      entityId: invite.studentId,
      reason: parsed.data.reason,
      metadata: { familyId: invite.familyId, inviteId: invite.id },
      before: { revokedAt: null },
      after: { revokedAt: now.toISOString() },
      run: async (tx) => {
        const revoked = await tx.parentInvite.updateMany({
          where: { id: invite.id, acceptedAt: null, revokedAt: null },
          data: { revokedAt: now },
        });
        if (revoked.count === 0) throw new NothingToWithdraw();
        return revoked.count;
      },
    });
    revalidatePath("/admin/families");
    return { ok: true, message: "Invite withdrawn. The link no longer works." };
  } catch (error) {
    if (error instanceof NothingToWithdraw) return { ok: false, error: "That invite was already accepted or withdrawn." };
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need family-management rights and a reason." };
    return { ok: false, error: error instanceof Error ? error.message : "Could not withdraw the invite." };
  }
}
