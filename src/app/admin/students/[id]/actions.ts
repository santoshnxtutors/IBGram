"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { mergeRefusal, splitByConflict, type MergeParty } from "@/lib/admin/merge";
import { columnReady, tableReady } from "@/lib/admin/schema-ready";
import { backendUrl } from "@/lib/backend-proxy";
import { prisma } from "@/lib/db";
import { holidayKey, type Holiday } from "@/lib/sessions/holidays";

import { AccessDeniedError, requireCapability, requireConfirmed, type StaffContext } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { inTerritory } from "../../_lib/record-scope";
import { scopeWhere, withScope } from "../../_lib/scope";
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
    if (!(await inTerritory(ctx, "account", survivorId)) || !(await inTerritory(ctx, "account", mergedId))) {
      return { ok: false, error: "That student is outside your territory." };
    }

    // Probed before the transaction: a statement naming a table or column that
    // is not migrated aborts the whole Postgres transaction, so it cannot be
    // tried and caught inside it.
    const [docsReady, logReady, threadsReady, consentsReady, invitesReady, holidaysReady, notificationsReady] =
      await Promise.all([
        tableReady("IaEeDocument"),
        tableReady("StudentMerge"),
        columnReady("Message", "threadId"),
        tableReady("ConsentRecord"),
        tableReady("ParentInvite"),
        tableReady("TeachingHoliday"),
        columnReady("Notification", "userId"),
      ]);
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

        // Phase 7 dual-write: a message carries its Conversation AND its
        // Thread. Moving only the conversation id leaves the message in the
        // duplicate's thread, and the conversation/thread content check fails.
        // So it goes to the survivor conversation's own thread — or to null
        // where that conversation has no thread yet, which the backfill links.
        const clashThreads = threadsReady
          ? await tx.thread.findMany({
              where: { conversationId: { in: [...convoSplit.conflict.map((c) => c.id), ...heldByTutor.values()] } },
              select: { id: true, conversationId: true },
            })
          : [];
        const threadOf = new Map(clashThreads.map((thread) => [thread.conversationId, thread.id]));
        counts.mergedConversationMessages = 0;
        for (const clash of convoSplit.conflict) {
          const target = heldByTutor.get(clash.tutorId)!;
          counts.mergedConversationMessages += (
            await tx.message.updateMany({
              where: { conversationId: clash.id },
              data: { conversationId: target, ...(threadsReady ? { threadId: threadOf.get(target) ?? null } : {}) },
            })
          ).count;
        }
        counts.messagesSent = (await tx.message.updateMany({ where: { senderId: mergedId }, data: { senderId: survivorId } })).count;

        // Threads, attendance and families: unique per (thing, user). The
        // thread of a clashing conversation is now empty and stays with the
        // closed duplicate; moving its participant row would put a blank
        // thread in the survivor's inbox.
        const emptied = new Set(convoSplit.conflict.map((c) => threadOf.get(c.id)).filter((id): id is string => Boolean(id)));
        const [parts, heldParts] = await Promise.all([
          tx.threadParticipant.findMany({ where: { userId: mergedId }, select: { id: true, threadId: true } }),
          tx.threadParticipant.findMany({ where: { userId: survivorId }, select: { threadId: true } }),
        ]);
        const partSplit = splitByConflict(
          parts.filter((p) => !emptied.has(p.threadId)),
          (p) => p.threadId,
          new Set(heldParts.map((p) => p.threadId)),
        );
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

        // Consent, notifications and parent invites: no unique key on the
        // person, so every row moves. A consent left on a closed account is a
        // consent the survivor's record can no longer demonstrate.
        if (consentsReady) {
          counts.consents = (await tx.consentRecord.updateMany({ where: { userId: mergedId }, data: { userId: survivorId } })).count;
        }
        if (notificationsReady) {
          counts.notifications = (await tx.notification.updateMany({ where: { userId: mergedId }, data: { userId: survivorId } })).count;
        }
        if (invitesReady) {
          counts.parentInvites = (await tx.parentInvite.updateMany({ where: from, data: to })).count;
          counts.parentInvitesSent = (
            await tx.parentInvite.updateMany({ where: { invitedByUserId: mergedId }, data: { invitedByUserId: survivorId } })
          ).count;
          counts.parentInvitesAccepted = (
            await tx.parentInvite.updateMany({ where: { acceptedByUserId: mergedId }, data: { acceptedByUserId: survivorId } })
          ).count;
        }

        // A student's absences: `key` is unique and spells out the student id,
        // so it is rebuilt for the survivor. One the survivor already holds
        // for the same dates stays with the duplicate rather than failing the
        // whole merge on the unique index.
        if (holidaysReady) {
          const absences = await tx.teachingHoliday.findMany({
            where: from,
            select: {
              id: true,
              scope: true,
              tutorId: true,
              studentId: true,
              name: true,
              startDate: true,
              endDate: true,
              timezone: true,
              startTime: true,
              endTime: true,
            },
          });
          const rekeyed = absences.map((row) => ({
            id: row.id,
            key: holidayKey({ ...row, scope: row.scope as Holiday["scope"], studentId: survivorId }),
          }));
          const taken = new Set(
            (
              await tx.teachingHoliday.findMany({
                where: { key: { in: rekeyed.map((row) => row.key) } },
                select: { key: true },
              })
            ).map((row) => row.key),
          );
          counts.holidays = 0;
          for (const row of rekeyed) {
            if (taken.has(row.key)) continue;
            taken.add(row.key);
            await tx.teachingHoliday.update({ where: { id: row.id }, data: { studentId: survivorId, key: row.key }, select: { id: true } });
            counts.holidays += 1;
          }
        }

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

/* -------------------------------------------------------------------------- */
/* Account controls: pause, resume, password reset, profile edit              */
/* -------------------------------------------------------------------------- */

const userIdField = z
  .string({ message: "Open a student first." })
  .trim()
  .min(1, { message: "Open a student first." })
  .max(64, { message: "That student id is not valid." });

const accountSchema = z.object({
  userId: userIdField,
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, { message: "Write a reason of at least 8 characters." })
    .max(500, { message: "Keep the reason under 500 characters." }),
});

const nameSchema = z.object({
  userId: userIdField,
  firstName: z
    .string({ message: "Give a first name." })
    .trim()
    .min(1, { message: "Give a first name." })
    .max(80, { message: "Keep the first name under 80 characters." }),
  lastName: z.string({ message: "The last name must be text." }).trim().max(80, { message: "Keep the last name under 80 characters." }),
});

/** The same rules the student's own profile form holds (backend student-profile.service.ts). */
const profileFieldsSchema = z.object({
  phone: z
    .string({ message: "The phone number must be text." })
    .trim()
    .max(20, { message: "Keep the phone number under 20 characters." })
    .refine((value) => value === "" || value.length >= 7, { message: "Enter a valid phone number, or leave it blank to keep the current one." }),
  curriculum: z.enum(["IB", "IGCSE"], { message: "Choose IB or IGCSE." }),
  grade: z
    .string({ message: "Give the grade or year." })
    .trim()
    .min(1, { message: "Give the grade or year." })
    .max(60, { message: "Keep the grade under 60 characters." }),
  school: z.string({ message: "The school must be text." }).trim().max(160, { message: "Keep the school under 160 characters." }),
  city: z
    .string({ message: "Give the city." })
    .trim()
    .min(2, { message: "Give the city." })
    .max(80, { message: "Keep the city under 80 characters." }),
  goals: z.string({ message: "The goals must be text." }).trim().max(2000, { message: "Keep the goals under 2,000 characters." }),
});

/** Mirrors PASSWORD_RESET_COOLDOWN_MINUTES in backend auth.service.ts, which silently drops a repeat inside it. */
const RESET_COOLDOWN_MINUTES = 5;

class StudentRefused extends Error {}

/**
 * A live student login, inside the viewer's territory. Never a staff login
 * (pausing one would lock a colleague out of the console) and never a tutor's
 * (the tutor record has its own controls).
 */
async function liveStudent(ctx: StaffContext, userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      status: true,
      deletedAt: true,
      staffMember: { select: { id: true } },
      roles: { select: { role: { select: { name: true } } } },
      tutorProfile: { select: { id: true } },
    },
  });
  if (!user) throw new StudentRefused("That account no longer exists.");
  if (user.staffMember || user.roles.some((entry) => entry.role.name !== "viewer")) {
    throw new StudentRefused("That is a staff login. Change it on the access screen, not here.");
  }
  if (user.tutorProfile) throw new StudentRefused("That login owns a tutor profile. Use the controls on the tutor's record.");
  if (user.deletedAt) throw new StudentRefused("This account is deleted, so there is nothing to change.");
  const scope = scopeWhere(ctx, "students");
  if (scope && (await prisma.studentProfile.count({ where: withScope({ userId }, scope) })) === 0) {
    throw new StudentRefused("That student is outside your territory.");
  }
  return user;
}

/** A denied gate becomes a message (a dialog cannot render a 404); anything else is logged, not leaked. */
function failure(error: unknown, denied: string, fallback: string): ReasonActionResult {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_")) {
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) return { ok: false, error: "You do not have access to do that." };
    throw error;
  }
  if (error instanceof StudentRefused) return { ok: false, error: error.message };
  if (error instanceof AccessDeniedError) return { ok: false, error: denied };
  console.error("[students] account action failed", error);
  return { ok: false, error: fallback };
}

function revokeAll(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], userId: string, at: Date) {
  return Promise.all([
    tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } }),
    tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } }),
  ]);
}

/** Pause: the login stops working (sign-in refuses any status but active) and live sessions end. */
export async function pauseStudentAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = accountSchema.safeParse({ userId: form.get("userId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { userId, reason } = parsed.data;
  try {
    const ctx = await requireConfirmed("students.edit", reason);
    const user = await liveStudent(ctx, userId);
    if (user.status !== "active") throw new StudentRefused(`This account is ${user.status}, not active, so there is nothing to pause.`);

    const now = new Date();
    const [sessions] = await mutateAs(ctx, {
      action: "student.pause",
      entityType: "User",
      entityId: userId,
      reason,
      before: { status: "active" },
      after: { status: "suspended" },
      run: async (tx) => {
        const paused = await tx.user.updateMany({ where: { id: userId, deletedAt: null, status: "active" }, data: { status: "suspended" } });
        if (paused.count === 0) throw new StudentRefused("Someone changed this account a moment ago. Reload and try again.");
        return revokeAll(tx, userId, now);
      },
    });
    revalidatePath(`/admin/students/${userId}`);
    const out = sessions.count > 0 ? ` ${sessions.count} live session${sessions.count === 1 ? " was" : "s were"} signed out.` : "";
    return { ok: true, message: `Paused. The student cannot sign in until you resume the account.${out}` };
  } catch (error) {
    return failure(error, "You need student-editing rights and a reason to pause an account.", "The account was not paused. Nothing was changed.");
  }
}

/** Resume a paused account. A suspension that belongs to a scheduled deletion is lifted by cancelling the deletion. */
export async function resumeStudentAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = accountSchema.safeParse({ userId: form.get("userId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { userId, reason } = parsed.data;
  try {
    const ctx = await requireConfirmed("students.edit", reason);
    const user = await liveStudent(ctx, userId);
    if (user.status !== "suspended") throw new StudentRefused(`This account is ${user.status}, not paused.`);
    const scheduleReady = await columnReady("User", "deletionScheduledFor");
    if (scheduleReady) {
      const pending = await prisma.user.findUnique({ where: { id: userId }, select: { deletionScheduledFor: true } });
      if (pending?.deletionScheduledFor) {
        throw new StudentRefused("This account is scheduled for deletion. Cancel that on Pending deletions, which also lets them sign in again.");
      }
    }

    await mutateAs(ctx, {
      action: "student.resume",
      entityType: "User",
      entityId: userId,
      reason,
      before: { status: "suspended" },
      after: { status: "active" },
      run: async (tx) => {
        const resumed = await tx.user.updateMany({
          where: { id: userId, deletedAt: null, status: "suspended", ...(scheduleReady ? { deletionScheduledFor: null } : {}) },
          data: { status: "active" },
        });
        if (resumed.count === 0) throw new StudentRefused("Someone changed this account a moment ago. Reload and try again.");
        return resumed.count;
      },
    });
    revalidatePath(`/admin/students/${userId}`);
    return { ok: true, message: "Resumed. The student can sign in again." };
  } catch (error) {
    return failure(error, "You need student-editing rights and a reason to resume an account.", "The account was not resumed. Nothing was changed.");
  }
}

/**
 * Email the student a password reset link.
 *
 * Sent by the backend's own reset flow (POST /api/auth/request-password-reset),
 * not composed here: that is the one place that mints the token, keeps one
 * live token per account and sends the link, and it never stores the link
 * anywhere staff can read it. The outbound log here would, and a reset link in
 * a log is a way into the account.
 */
export async function sendStudentPasswordResetAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = accountSchema.safeParse({ userId: form.get("userId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { userId, reason } = parsed.data;
  try {
    const ctx = await requireConfirmed("students.edit", reason);
    const user = await liveStudent(ctx, userId);
    // The backend sends nothing to an account that cannot sign in.
    if (user.status !== "active") throw new StudentRefused(`This account is ${user.status}. Resume it first: a reset link cannot sign in to a paused account.`);
    const recent = await prisma.passwordResetToken.count({
      where: { userId, usedAt: null, createdAt: { gt: new Date(Date.now() - RESET_COOLDOWN_MINUTES * 60_000) } },
    });
    if (recent > 0) {
      throw new StudentRefused(`A reset link went to this student less than ${RESET_COOLDOWN_MINUTES} minutes ago and still works. Nothing new was sent.`);
    }

    let response: Response;
    try {
      response = await fetch(`${backendUrl()}/api/auth/request-password-reset`, {
        method: "POST",
        // The backend limits resets per address; this way it counts the staff member's, not the server's.
        headers: { "content-type": "application/json", ...(ctx.ip ? { "x-forwarded-for": ctx.ip } : {}) },
        body: JSON.stringify({ usernameOrEmail: user.email }),
        cache: "no-store",
      });
    } catch {
      throw new StudentRefused("The sign-in service is not reachable, so no email was sent. Try again in a minute.");
    }
    if (response.status === 429) throw new StudentRefused("Too many reset emails were asked for from your address just now. Nothing was sent; try again in a few minutes.");
    if (!response.ok) throw new StudentRefused(`The sign-in service refused the request (${response.status}). Nothing was sent.`);

    await mutateAs(ctx, {
      action: "student.password_reset_sent",
      entityType: "User",
      entityId: userId,
      reason,
      metadata: { via: "backend request-password-reset", validForMinutes: 60 },
      run: async () => ({ sent: true }),
    });
    return { ok: true, message: "A password reset link is on its way to the student's email address. It works once, for 60 minutes." };
  } catch (error) {
    return failure(error, "You need student-editing rights and a reason to send a reset link.", "The reset email was not sent.");
  }
}

/**
 * Edit the student's name and, when they have one, their profile. A blank
 * phone keeps the current number: the form never holds the real one for a
 * viewer who sees it masked. The number itself stays off the audit row.
 */
export async function updateStudentProfileAction(_previous: ReasonActionResult | null, form: FormData): Promise<ReasonActionResult> {
  const names = nameSchema.safeParse({
    userId: form.get("userId") ?? "",
    firstName: form.get("firstName") ?? "",
    lastName: form.get("lastName") ?? "",
  });
  if (!names.success) return { ok: false, error: names.error.issues[0]?.message ?? "Check the form." };
  const { userId, firstName, lastName } = names.data;
  try {
    const ctx = await requireCapability("students.edit");
    const user = await liveStudent(ctx, userId);
    const profile = await prisma.studentProfile.findUnique({
      where: { userId },
      select: { curriculum: true, grade: true, school: true, city: true, goals: true },
    });

    let fields: z.infer<typeof profileFieldsSchema> | null = null;
    if (profile) {
      const parsed = profileFieldsSchema.safeParse({
        phone: form.get("phone") ?? "",
        curriculum: form.get("curriculum") ?? "",
        grade: form.get("grade") ?? "",
        school: form.get("school") ?? "",
        city: form.get("city") ?? "",
        goals: form.get("goals") ?? "",
      });
      if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
      fields = parsed.data;
    }
    const profileAfter = fields
      ? { curriculum: fields.curriculum, grade: fields.grade, school: fields.school || null, city: fields.city, goals: fields.goals || null }
      : null;

    await mutateAs(ctx, {
      action: "student.profile.update",
      entityType: "User",
      entityId: userId,
      before: { firstName: user.firstName, lastName: user.lastName, ...(profile ?? {}) },
      after: { firstName, lastName: lastName || null, ...(profileAfter ?? {}) },
      metadata: { phoneChanged: Boolean(fields?.phone) },
      run: async (tx) => {
        const named = await tx.user.updateMany({ where: { id: userId, deletedAt: null }, data: { firstName, lastName: lastName || null } });
        if (named.count === 0) throw new StudentRefused("This account was deleted a moment ago. Nothing was changed.");
        if (fields && profileAfter) {
          await tx.studentProfile.update({
            where: { userId },
            data: { ...profileAfter, ...(fields.phone ? { phone: fields.phone } : {}) },
            select: { id: true },
          });
        }
        return null;
      },
    });
    revalidatePath(`/admin/students/${userId}`);
    revalidatePath("/admin/students");
    return { ok: true, message: "Saved." };
  } catch (error) {
    return failure(error, "You need student-editing rights to edit a profile.", "The profile was not saved. Nothing was changed.");
  }
}
