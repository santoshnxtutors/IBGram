"use server";

/**
 * Signed-in devices and "download my data" for the student Account page.
 *
 * Every query is keyed to the session's own user id from `getServerUser()`,
 * never to an id from the form, so a session id or a row belonging to anybody
 * else matches nothing. A parent viewing a child still gets their OWN devices
 * and their OWN archive: these are never re-keyed to the child.
 */

import { revalidatePath } from "next/cache";

import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";

export type SecurityResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/student/account";
const SIGN_IN = "Please sign in again.";
const FAILED = "That did not work. Please try again in a moment.";

/** Sign one device out. Revoked, not deleted: the row is the record of the sign-in. */
export async function revokeStudentDevice(form: FormData): Promise<SecurityResult> {
  const user = await getStudentUser().catch(() => null);
  if (!user) return { ok: false, error: SIGN_IN };

  const id = String(form.get("sessionId") ?? "").trim();
  if (!id || id.length > 64) return { ok: false, error: "Pick the device to sign out." };

  try {
    const result = await prisma.session.updateMany({
      where: { id, userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    revalidatePath(PATH);
    if (result.count === 0) return { ok: false, error: "That device is already signed out." };
    return { ok: true, message: "Signed out. That device has to sign in again." };
  } catch {
    return { ok: false, error: FAILED };
  }
}

/**
 * Every live sign-in of this account, this browser included. The caller then
 * clears its cookie and hard-navigates to /login.
 */
export async function signOutEverywhere(): Promise<SecurityResult> {
  const user = await getStudentUser().catch(() => null);
  if (!user) return { ok: false, error: SIGN_IN };

  try {
    const result = await prisma.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { ok: true, message: `Signed out of ${result.count} ${result.count === 1 ? "device" : "devices"}.` };
  } catch {
    return { ok: false, error: FAILED };
  }
}

/** Upper bound per section, so one archive cannot become an unbounded scan. */
const CAP = 2000;

/**
 * Everything the "A copy of your data" list names, as one JSON string the
 * browser saves. Sections follow `EXPORT_SECTIONS` in privacy.ts; what its
 * `excluded` list names is left out on purpose: the tutor's private lesson
 * note, other people's messages, staff records and the access log (both
 * "available on request"), and card details we never hold.
 *
 * Money figures are fixed-scale strings, never floats, so a figure parsed back
 * out of the file is the figure that was paid.
 */
export async function downloadMyStudentData(): Promise<SecurityResult> {
  const user = await getStudentUser().catch(() => null);
  if (!user) return { ok: false, error: SIGN_IN };
  const userId = user.id;

  try {
    const [
      account,
      profile,
      classes,
      demos,
      attendance,
      homework,
      submissions,
      payments,
      invoices,
      packages,
      messages,
      family,
      consents,
      notifications,
      preferences,
      signins,
      reviews,
    ] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, username: true, firstName: true, lastName: true, createdAt: true },
      }),
      prisma.studentProfile.findMany({
        where: { userId },
        select: {
          phone: true,
          parentName: true,
          curriculum: true,
          grade: true,
          school: true,
          subjects: true,
          city: true,
          learningModes: true,
          goals: true,
          dateOfBirth: true,
          contactFrom: true,
          contactUntil: true,
          contactTimezone: true,
          createdAt: true,
        },
        take: 5,
      }),
      prisma.teachingSession.findMany({
        where: { studentId: userId },
        select: {
          id: true,
          subject: true,
          scheduledAt: true,
          durationMinutes: true,
          mode: true,
          status: true,
          cancellationFee: true,
          cancelledAt: true,
          cancellationNote: true,
        },
        orderBy: { scheduledAt: "desc" },
        take: CAP,
      }),
      prisma.demoBooking.findMany({
        where: { studentId: userId },
        select: { id: true, subject: true, scheduledAt: true, status: true, notes: true, cancelReason: true },
        orderBy: { scheduledAt: "desc" },
        take: CAP,
      }),
      prisma.attendance.findMany({
        where: { userId },
        select: { sessionId: true, role: true, status: true, markedAt: true },
        take: CAP,
      }),
      prisma.homework.findMany({
        where: { studentId: userId },
        select: { id: true, sessionId: true, body: true, dueAt: true, createdAt: true },
        take: CAP,
      }),
      prisma.homeworkSubmission.findMany({
        where: { studentId: userId },
        select: { homeworkId: true, body: true, submittedAt: true, feedback: true, mark: true, reviewedAt: true },
        take: CAP,
      }),
      prisma.payment.findMany({
        where: { OR: [{ studentId: userId }, { payerUserId: userId }] },
        select: {
          orderId: true,
          status: true,
          amount: true,
          currency: true,
          tutorName: true,
          paymentMethod: true,
          paidAt: true,
          createdAt: true,
        },
        take: CAP,
      }),
      prisma.invoice.findMany({
        where: { OR: [{ studentId: userId }, { payerUserId: userId }] },
        select: { number: true, kind: true, amount: true, tax: true, currency: true, status: true, issuedAt: true, paidAt: true },
        take: CAP,
      }),
      prisma.tuitionPackage.findMany({
        where: { OR: [{ studentId: userId }, { payerUserId: userId }] },
        select: {
          subject: true,
          curriculum: true,
          sessionsTotal: true,
          sessionsUsed: true,
          ratePerSession: true,
          currency: true,
          status: true,
          startsAt: true,
          expiresAt: true,
        },
        take: CAP,
      }),
      // Only what this account wrote. Other people's words are excluded.
      prisma.message.findMany({
        where: { senderId: userId, deletedAt: null },
        select: { threadId: true, conversationId: true, body: true, kind: true, attachmentName: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: CAP,
      }),
      prisma.familyMember.findMany({
        where: { userId },
        select: { familyId: true, role: true, isPrimary: true, joinedAt: true, leftAt: true, permissions: true },
        take: 20,
      }),
      prisma.consentRecord.findMany({
        where: { userId },
        select: { kind: true, granted: true, statement: true, createdAt: true, revokedAt: true },
        take: CAP,
      }),
      prisma.notification.findMany({
        where: { userId },
        select: { kind: true, title: true, body: true, readAt: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: CAP,
      }),
      prisma.notificationPreference.findMany({
        where: { userId },
        select: { eventType: true, channels: true, digest: true },
        take: 200,
      }),
      prisma.session.findMany({
        where: { userId },
        select: { ipAddress: true, userAgent: true, createdAt: true, expiresAt: true, revokedAt: true },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      prisma.tutorReview.findMany({
        where: { authorUserId: userId },
        select: { rating: true, quote: true, status: true, createdAt: true },
        take: 200,
      }),
    ]);

    const classIds = classes.map((row) => row.id);
    // Only the shared half of a lesson note, and only once the tutor has shared
    // it; `privateNote` is excluded by design.
    const [progress, resources] = await Promise.all([
      classIds.length
        ? prisma.lessonNote.findMany({
            where: { sessionId: { in: classIds }, sharedWithParent: true },
            select: { sessionId: true, topicsCovered: true, homework: true, createdAt: true },
            take: CAP,
          })
        : Promise.resolve([]),
      prisma.resourceLink.findMany({
        where: classIds.length ? { OR: [{ studentId: userId }, { sessionId: { in: classIds } }] } : { studentId: userId },
        select: { sessionId: true, createdAt: true, resource: { select: { title: true, kind: true, subject: true, url: true } } },
        take: CAP,
      }),
    ]);

    const money = <T extends Record<string, unknown>>(row: T): T =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value !== null && typeof value === "object" && "toFixed" in value
            ? (value as { toFixed: (digits: number) => string }).toFixed(2)
            : value,
        ]),
      ) as T;

    return {
      ok: true,
      message: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          profile: { account, studentProfile: profile },
          classes: { classes: classes.map(money), demos },
          attendance,
          progress: { lessonNotes: progress, homework, submissions },
          money: { payments: payments.map(money), invoices: invoices.map(money), packages: packages.map(money) },
          messages,
          family,
          consents,
          notifications: { notifications, preferences },
          signins,
          reviews,
          resources,
          excluded: [
            "A tutor's private assessment of a lesson",
            "Messages other people wrote in a shared thread",
            "Internal staff notes, the audit trail and who at IBGram opened your record (ask support)",
            "Card and bank details (we never hold them)",
          ],
        },
        null,
        2,
      ),
    };
  } catch {
    return { ok: false, error: "We could not build your download. Please try again in a moment." };
  }
}
