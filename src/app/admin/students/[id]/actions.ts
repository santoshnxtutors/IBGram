"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { mergeRefusal, splitByConflict, type MergeParty } from "@/lib/admin/merge";
import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import type { ReasonActionResult } from "../../_ui/ReasonActionButton";

/**
 * Merge a duplicate student INTO this one.
 *
 * Everything the duplicate owns moves to the survivor in one audited
 * transaction; the duplicate is then soft-deleted (`deletedAt`, sessions
 * revoked) so it can no longer sign in, and a `StudentMerge` row records the
 * counts. Rows the survivor already holds under a unique key (a conversation
 * with the same tutor, a thread, a family, an attendance mark) are not moved:
 * their messages are, and the empty shell stays on the deleted duplicate.
 */

const mergeSchema = z.object({
  survivorId: z.string({ message: "Open the student to merge into." }).trim().min(1, { message: "Open the student to merge into." }).max(64, { message: "That student id is not valid." }),
  duplicate: z
    .string({ message: "Give the duplicate's account id, email or username." })
    .trim()
    .min(2, { message: "Give the duplicate's account id, email or username." })
    .max(200, { message: "That is too long for an id, email or username." }),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, { message: "Write a reason of at least 8 characters." })
    .max(500, { message: "Keep the reason under 500 characters." }),
});

const PARTY_SELECT = {
  id: true,
  deletedAt: true,
  tutorProfile: { select: { id: true } },
  staffMember: { select: { id: true } },
} as const;

function party(row: { id: string; deletedAt: Date | null; tutorProfile: unknown; staffMember: unknown } | null): MergeParty {
  return row ? { id: row.id, deletedAt: row.deletedAt, isTutor: Boolean(row.tutorProfile), isStaff: Boolean(row.staffMember) } : null;
}

class MergeRefused extends Error {}

export async function mergeStudentAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = mergeSchema.safeParse({
    survivorId: form.get("survivorId") ?? "",
    duplicate: form.get("duplicate") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { survivorId, duplicate: ref, reason } = parsed.data;

  try {
    const ctx = await requireConfirmed("students.edit", reason);
    if (ctx.level !== "owner" && ctx.level !== "lead") {
      return { ok: false, error: "Only an owner or a lead can merge students." };
    }
    if (ctx.staffId.startsWith("env:")) {
      return { ok: false, error: "That sign-in has no staff record yet, so the merge cannot be attributed to it." };
    }

    const [survivorRow, duplicateRow] = await Promise.all([
      prisma.user.findUnique({ where: { id: survivorId }, select: PARTY_SELECT }),
      prisma.user.findFirst({
        where: { OR: [{ id: ref }, { email: ref.toLowerCase() }, { username: ref }] },
        select: PARTY_SELECT,
      }),
    ]);
    const refusal = mergeRefusal(party(survivorRow), party(duplicateRow));
    if (refusal) return { ok: false, error: refusal };
    const mergedId = duplicateRow!.id;

    const [docsReady, logReady] = await Promise.all([tableReady("IaEeDocument"), tableReady("StudentMerge")]);
    const now = new Date();

    const moved = await mutateAs(ctx, {
      action: "student.merge",
      entityType: "User",
      entityId: survivorId,
      reason,
      metadata: { survivorId, mergedId },
      transaction: { timeout: 30_000, maxWait: 10_000 },
      run: async (tx) => {
        const counts: Record<string, number> = {};
        const from = { studentId: mergedId };
        const to = { studentId: survivorId };

        counts.sessions = (await tx.teachingSession.updateMany({ where: from, data: to })).count;
        counts.packages = (await tx.tuitionPackage.updateMany({ where: from, data: to })).count;
        counts.packagesPaid = (await tx.tuitionPackage.updateMany({ where: { payerUserId: mergedId }, data: { payerUserId: survivorId } })).count;
        counts.payments = (await tx.payment.updateMany({ where: from, data: to })).count;
        counts.paymentsPaid = (await tx.payment.updateMany({ where: { payerUserId: mergedId }, data: { payerUserId: survivorId } })).count;
        counts.invoices = (await tx.invoice.updateMany({ where: from, data: to })).count;
        counts.invoicesPaid = (await tx.invoice.updateMany({ where: { payerUserId: mergedId }, data: { payerUserId: survivorId } })).count;
        counts.bookings = (await tx.demoBooking.updateMany({ where: from, data: to })).count;
        counts.demoRequests = (await tx.demoRequest.updateMany({ where: from, data: to })).count;
        counts.homework = (await tx.homework.updateMany({ where: from, data: to })).count;
        counts.requests = (await tx.studentRequest.updateMany({ where: from, data: to })).count;
        counts.resources = (await tx.resourceLink.updateMany({ where: from, data: to })).count;
        if (docsReady) counts.iaEeDocuments = (await tx.iaEeDocument.updateMany({ where: from, data: to })).count;

        // Homework submissions: unique per (homework, student).
        const [subs, heldSubs] = await Promise.all([
          tx.homeworkSubmission.findMany({ where: from, select: { id: true, homeworkId: true } }),
          tx.homeworkSubmission.findMany({ where: to, select: { homeworkId: true } }),
        ]);
        const subSplit = splitByConflict(subs, (s) => s.homeworkId, new Set(heldSubs.map((s) => s.homeworkId)));
        counts.submissions = (await tx.homeworkSubmission.updateMany({ where: { id: { in: subSplit.move.map((s) => s.id) } }, data: to })).count;

        // Conversations: unique per (student, tutor). A clash keeps the
        // survivor's conversation and moves the messages into it.
        const [convos, heldConvos] = await Promise.all([
          tx.conversation.findMany({ where: from, select: { id: true, tutorId: true } }),
          tx.conversation.findMany({ where: to, select: { id: true, tutorId: true } }),
        ]);
        const heldByTutor = new Map(heldConvos.map((c) => [c.tutorId, c.id]));
        const convoSplit = splitByConflict(convos, (c) => c.tutorId, new Set(heldByTutor.keys()));
        counts.conversations = (await tx.conversation.updateMany({ where: { id: { in: convoSplit.move.map((c) => c.id) } }, data: to })).count;
        counts.mergedConversationMessages = 0;
        for (const clash of convoSplit.conflict) {
          counts.mergedConversationMessages += (
            await tx.message.updateMany({ where: { conversationId: clash.id }, data: { conversationId: heldByTutor.get(clash.tutorId)! } })
          ).count;
        }
        counts.messagesSent = (await tx.message.updateMany({ where: { senderId: mergedId }, data: { senderId: survivorId } })).count;

        // Threads, attendance and families: unique per (thing, user).
        const [parts, heldParts] = await Promise.all([
          tx.threadParticipant.findMany({ where: { userId: mergedId }, select: { id: true, threadId: true } }),
          tx.threadParticipant.findMany({ where: { userId: survivorId }, select: { threadId: true } }),
        ]);
        const partSplit = splitByConflict(parts, (p) => p.threadId, new Set(heldParts.map((p) => p.threadId)));
        counts.threads = (await tx.threadParticipant.updateMany({ where: { id: { in: partSplit.move.map((p) => p.id) } }, data: { userId: survivorId } })).count;

        const [marks, heldMarks] = await Promise.all([
          tx.attendance.findMany({ where: { userId: mergedId }, select: { id: true, sessionId: true } }),
          tx.attendance.findMany({ where: { userId: survivorId }, select: { sessionId: true } }),
        ]);
        const markSplit = splitByConflict(marks, (m) => m.sessionId, new Set(heldMarks.map((m) => m.sessionId)));
        counts.attendance = (await tx.attendance.updateMany({ where: { id: { in: markSplit.move.map((m) => m.id) } }, data: { userId: survivorId } })).count;

        const [members, heldMembers] = await Promise.all([
          tx.familyMember.findMany({ where: { userId: mergedId }, select: { id: true, familyId: true } }),
          tx.familyMember.findMany({ where: { userId: survivorId }, select: { familyId: true } }),
        ]);
        const memberSplit = splitByConflict(members, (m) => m.familyId, new Set(heldMembers.map((m) => m.familyId)));
        counts.families = (await tx.familyMember.updateMany({ where: { id: { in: memberSplit.move.map((m) => m.id) } }, data: { userId: survivorId } })).count;

        // The duplicate: soft-deleted and signed out everywhere.
        const closed = await tx.user.updateMany({ where: { id: mergedId, deletedAt: null }, data: { deletedAt: now } });
        if (closed.count === 0) throw new MergeRefused("The duplicate was deleted while you were merging. Nothing was moved.");
        await tx.session.updateMany({ where: { userId: mergedId, revokedAt: null }, data: { revokedAt: now } });
        await tx.refreshToken.updateMany({ where: { userId: mergedId, revokedAt: null }, data: { revokedAt: now } });

        if (logReady) {
          await tx.studentMerge.create({
            data: { survivorId, mergedId, movedCounts: counts, actorStaffId: ctx.staffId, reason },
            select: { id: true },
          });
        }
        return counts;
      },
    });

    revalidatePath(`/admin/students/${survivorId}`);
    revalidatePath("/admin/students");
    const total = Object.values(moved).reduce((sum, n) => sum + n, 0);
    return {
      ok: true,
      message: `Merged: ${total} record(s) moved and the duplicate account closed.${logReady ? "" : " (Merge log table not migrated yet; the audit row has the counts.)"}`,
    };
  } catch (error) {
    if (error instanceof MergeRefused) return { ok: false, error: error.message };
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need student-editing rights, as an owner or lead, and a reason." };
    return { ok: false, error: error instanceof Error ? error.message : "The merge failed. Nothing was moved." };
  }
}
