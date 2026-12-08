import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";

/**
 * Permanently deletes a student or tutor account (never staff).
 *
 * Deleting the User cascades to sessions, roles, demo bookings, demo requests and
 * the student profile. A tutor's public Tutor row is only unlinked by that cascade
 * (owner: SetNull), so it is deleted explicitly, which in turn cascades to its
 * subjects, locations, profile, reviews and demo requests. Only the role, who
 * deleted it and the leaving reason are kept, in the audit log, with no personal details.
 */
export async function deleteUserAccount(
  userId: string,
  audit: { deletedBy: "self" | "admin"; reason?: string; feedback?: string },
  options: {
    /**
     * Writes the audit row in place of the built-in, unattributed one, inside
     * the deletion's own transaction: the console's row names who did it and
     * why, and must commit or roll back with the delete.
     */
    writeAudit?: (
      tx: Prisma.TransactionClient,
      facts: { accountType: string | null; hadTutorProfile: boolean },
    ) => Promise<unknown>;
  } = {},
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      accountType: true,
      avatarUrl: true,
      roles: { select: { role: { select: { name: true } } } },
      staffMember: { select: { id: true } },
    },
  });
  if (!user) return { ok: false, status: 404, error: "Account not found." };
  // Public signups only carry the "viewer" role (older ones have no accountType at all);
  // any other role means a staff account, which must never be deleted from here. Staff
  // added through People have no role at all, only a StaffMember row, so that counts
  // too: the same rule as isStaffLogin in the admin's account-control.
  if (user.staffMember || user.roles.some((r) => r.role.name !== "viewer")) {
    return { ok: false, status: 403, error: "Staff accounts cannot be deleted here." };
  }

  const tutor = await prisma.tutor.findUnique({ where: { userId }, select: { id: true, slug: true, avatarUrl: true } });
  // A tutor is deleted from its record, recoverably for 30 days. Deleting it
  // here would take the profile, its pages and documents with no way back.
  if (tutor) {
    return { ok: false, status: 409, error: "This account has a tutor profile. Delete the tutor from its record instead: that can be restored for 30 days." };
  }

  await prisma.$transaction(async (tx) => {
    const facts = { accountType: user.accountType, hadTutorProfile: Boolean(tutor) };
    if (options.writeAudit) await options.writeAudit(tx, facts);
    else {
      await tx.auditLog.create({
        data: { action: "account.deleted", entityType: "User", metadata: { ...facts, ...audit } },
      });
    }
    if (tutor) await tx.tutor.delete({ where: { id: tutor.id } });

    /**
     * Take the Phase 7 mirror down with its source.
     *
     * `Conversation.student` and `.tutor` are ON DELETE CASCADE, so deleting
     * the User takes the conversation with it. But `Thread.conversationId` is
     * ON DELETE SET NULL — deliberately, because the whole point of the new
     * model is that a thread survives its conversation.
     *
     * The two rules together leave a `kind: "tutoring"` thread with
     * `conversationId: null`, which is a shape the migration treats as
     * impossible: `scripts/threads/verify.ts` reports it as "a tutoring thread
     * with no conversation behind it" AND as a thread-count mismatch. Both are
     * permanent, so one account deletion would redden the nightly verifier for
     * ever and the seven-day clean streak the read-flip depends on could never
     * be reached again.
     *
     * Deleted here rather than by changing the foreign key to CASCADE: the SET
     * NULL is right for every other case, and a cascade from `Conversation`
     * would silently delete a thread's messages the day somebody removes a
     * conversation for an unrelated reason.
     *
     * Inside the existing transaction, so a failure takes the deletion with it
     * rather than leaving the orphan this exists to prevent.
     */
    await tx.thread.deleteMany({
      where: {
        kind: "tutoring",
        conversation: { OR: [{ studentId: userId }, { tutorId: userId }] },
      },
    });

    await tx.user.delete({ where: { id: userId } });
  });

  if (tutor) applyRevalidationTargets(getAffectedPathsForTutor({ id: tutor.id, slug: tutor.slug }));

  // Self-uploaded photos (see /api/profile/photo) go too — a student's as well as a
  // tutor's; best effort, the DB rows are already gone.
  const photos = [tutor?.avatarUrl, user.avatarUrl]
    .map((url) => url?.match(/^\/api\/media\/((?:student|tutor)-photos)\/([A-Za-z0-9._-]+)$/))
    .filter((m): m is RegExpMatchArray => Boolean(m));
  if (photos.length) {
    const uploadDir = process.env.UPLOAD_DIR?.trim()
      ? path.resolve(/* turbopackIgnore: true */ process.env.UPLOAD_DIR.trim())
      : path.join(/* turbopackIgnore: true */ process.cwd(), "public", "uploads");
    for (const [, folder, file] of photos) {
      await fs.unlink(path.join(/* turbopackIgnore: true */ uploadDir, folder, file)).catch(() => {});
    }
  }
  return { ok: true };
}
