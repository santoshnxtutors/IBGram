import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { findConflicts } from "@/lib/sessions/conflicts";
import { safeZone } from "@/lib/sessions/timezone";
import { ensureStudentAccount } from "@/lib/students";
import { announceDemo, attachDemoSession } from "@/lib/studio/demo-booking";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { closureProblem } from "../../_lib/holiday-reads";
import { inTerritory } from "../../_lib/record-scope";
import { describeConflicts, neighbouringSessions } from "../../_lib/sessions";

export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    tutorId: z.string({ message: "Pick a tutor." }).min(1, { message: "Pick a tutor." }),
    subject: z
      .string({ message: "Enter a subject." })
      .trim()
      .min(1, { message: "Enter a subject." })
      .max(160, { message: "Keep the subject under 160 characters." }),
    scheduledAt: z.string({ message: "Pick a date and time." }).min(1, { message: "Pick a date and time." }),
    durationMinutes: z.coerce
      .number({ message: "Duration must be a number of minutes." })
      .int({ message: "Duration must be whole minutes." })
      .min(15, { message: "A demo is at least 15 minutes." })
      .max(180, { message: "A demo is at most 180 minutes." })
      .default(45),
    // Either an existing student account…
    studentId: z.string({ message: "Pick a student." }).optional(),
    // …or a new one to create on the spot.
    newStudentName: z.string({ message: "Enter the student's name." }).trim().max(120, { message: "Keep the name under 120 characters." }).optional(),
    newStudentEmail: z
      .string({ message: "Enter the student's email." })
      .trim()
      .email({ message: "Enter a valid email address." })
      .max(240, { message: "Keep the email under 240 characters." })
      .optional(),
    // Required with a new student: minting a login is reason-gated (access.manage).
    reason: z.string({ message: "Write a reason." }).trim().max(500, { message: "Keep the reason under 500 characters." }).optional(),
    // The operator has seen that the tutor marked themselves full.
    confirmFull: z.boolean({ message: "Confirm with true or false." }).optional(),
  })
  .refine((v) => v.studentId || (v.newStudentName && v.newStudentEmail), {
    message: "Pick an existing student, or give a name and email for a new one.",
  });

const fullName = (u: { firstName: string | null; lastName: string | null; email: string }) =>
  [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;

const STUDENT_FIELDS = { id: true, email: true, firstName: true, lastName: true } as const;

/**
 * Admin-scheduled demo: books it into the Studio, opens the chat, and emails
 * student + tutor.
 *
 * The class is written with the booking (`attachDemoSession`), so the demo is
 * on both timetables with a classroom the moment it is scheduled. No Meet is
 * made: `createDemoMeeting` attaches one to every calendar event, and a Meet
 * link beside a Studio class is a second room. The emails carry the classroom.
 *
 * Because it is a class, it is refused where a class would be: over another
 * class the tutor, or an existing student, already has at that time.
 */
export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const input = parsed.data;

  // Minting a student login hands out credentials, so a new student needs
  // access.manage and a typed reason on top of leads.manage: the same 404 the
  // gate gives without it, a 422 without the reason.
  if (!input.studentId) {
    const minter = await requireCapabilityForApi("access.manage", { reason: input.reason });
    if (isResponse(minter)) return minter;
  }

  const when = new Date(input.scheduledAt);
  if (Number.isNaN(when.getTime())) return jsonNoStore({ error: "Invalid date/time." }, { status: 400 });

  const tutor = await prisma.tutor.findFirst({
    where: { id: input.tutorId, deletedAt: null },
    select: { id: true, userId: true, displayName: true, acceptingStudents: true },
  });
  if (!tutor) return jsonNoStore({ error: "Tutor not found." }, { status: 404 });
  // As the demo lists: either side's place puts the pair in territory.
  if (!(await inTerritory(ctx, "tutor", tutor.id)) && !(input.studentId && (await inTerritory(ctx, "account", input.studentId)))) {
    return jsonNoStore({ error: "Tutor not found." }, { status: 404 });
  }
  // As in assignTutorAction: not a refusal, but ops must say they know.
  if (tutor.acceptingStudents === false && !input.confirmFull) {
    return jsonNoStore(
      {
        error: `${tutor.displayName} has marked themselves full and is not taking new students. Schedule anyway only if they agreed to this one.`,
        confirm: "tutor-full",
      },
      { status: 409 },
    );
  }
  // The Studio cannot seat a tutor without a login (`ensureStudioRoom`).
  const tutorUserId = tutor.userId;
  if (!tutorUserId) {
    return jsonNoStore({ error: "That tutor has no login yet. Create one from Tutor Applications first." }, { status: 409 });
  }

  const [tutorUser, slot] = await Promise.all([
    prisma.user.findUnique({ where: { id: tutorUserId }, select: { email: true } }),
    // The tutor's zone, derived the way `tutorScope` derives it, so the time in
    // their notification and email is the time on their own timetable.
    prisma.tutorAvailability.findFirst({
      where: { tutorId: tutor.id, isActive: true },
      orderBy: { createdAt: "asc" },
      select: { timezone: true },
    }),
  ]);
  if (!tutorUser) return jsonNoStore({ error: "Tutor account not found." }, { status: 404 });
  const zone = safeZone(slot?.timezone);

  // Before the student is resolved: a refused time must not leave behind a
  // new account whose login details were never sent.
  const conflicts = findConflicts(
    {
      id: "new-demo",
      scheduledAt: when,
      durationMinutes: input.durationMinutes,
      tutorId: tutor.id,
      studentId: input.studentId ?? null,
    },
    await neighbouringSessions({
      tutorId: tutor.id,
      studentId: input.studentId ?? null,
      at: when,
      durationMinutes: input.durationMinutes,
    }),
  );
  if (conflicts.length > 0) {
    return jsonNoStore(
      { error: `That time is not free. ${describeConflicts(conflicts, zone)} Times are ${zone}.` },
      { status: 409 },
    );
  }
  const closed = await closureProblem({
    tutorId: tutor.id,
    studentId: input.studentId ?? null,
    at: when,
    durationMinutes: input.durationMinutes,
    zone,
  });
  if (closed) return jsonNoStore({ error: closed }, { status: 409 });

  // An existing student is checked here; a new one is created inside the
  // transaction below.
  let existing: { id: string; email: string; firstName: string | null; lastName: string | null } | null = null;
  if (input.studentId) {
    // The same filter as the picker: a tutor's or a staff login's id is not a student.
    existing = await prisma.user.findFirst({
      where: { id: input.studentId, accountType: "student", deletedAt: null },
      select: STUDENT_FIELDS,
    });
    if (!existing) return jsonNoStore({ error: "Student not found." }, { status: 404 });
    if (existing.id === tutorUserId) return jsonNoStore({ error: "Tutor and student cannot be the same person." }, { status: 400 });
  } else {
    // ensureStudentAccount reuses whoever owns the address. Staff and tutors
    // must never be silently booked (and mailed) as "the student".
    const owner = await prisma.user.findFirst({
      where: { email: input.newStudentEmail!.trim().toLowerCase(), deletedAt: null },
      select: { accountType: true, staffMember: { select: { id: true } }, tutorProfile: { select: { id: true } } },
    });
    if (owner && (owner.accountType !== "student" || owner.staffMember || owner.tutorProfile)) {
      return jsonNoStore(
        { error: "That email belongs to an account that is not a student. Pick the student from the list or use another email." },
        { status: 409 },
      );
    }
  }

  // Set inside the transaction, read after it commits. Kept out of `run`'s
  // return value, which mutateAs records as the audit row's after-state: the
  // password goes to the student by email and nowhere else.
  let credentials = null as { email: string; password: string } | null;

  const booking = await mutateAs(ctx, {
    action: "demo.schedule",
    entityType: "DemoBooking",
    entityId: (row: { id: string }) => row.id,
    reason: existing ? undefined : input.reason,
    metadata: { tutorId: tutor.id, subject: input.subject, scheduledAt: when },
    run: async (tx) => {
      // The login is minted in the booking's transaction: a booking that fails
      // leaves no account behind, and the one it makes is on this audit row.
      let student = existing;
      if (!student) {
        const account = await ensureStudentAccount(input.newStudentEmail!, input.newStudentName, tx);
        credentials = account.credentials;
        student = await tx.user.findUniqueOrThrow({ where: { id: account.id }, select: STUDENT_FIELDS });
      }
      const created = await tx.demoBooking.create({
        data: {
          studentId: student.id,
          tutorId: tutorUserId,
          subject: input.subject,
          scheduledAt: when,
          status: "confirmed",
          notes: "Scheduled by IB Gram admin.",
        },
        select: { id: true },
      });
      await tx.demoRequest.create({
        data: {
          studentId: student.id,
          tutorId: tutor.id,
          subject: input.subject,
          preferredAt: when,
          notes: "Scheduled by IB Gram admin.",
          status: "scheduled",
          demoBookingId: created.id,
        },
      });
      const sessionId = await attachDemoSession(tx, {
        bookingId: created.id,
        tutorId: tutor.id,
        tutorUserId,
        studentId: student.id,
        studentName: fullName(student),
        subject: input.subject,
        scheduledAt: when,
        durationMinutes: input.durationMinutes,
        // `env:` ids belong to the cutover owner, who has no User row.
        createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
        zone,
      });
      return { id: created.id, sessionId, studentId: student.id, createdStudentAccount: credentials !== null };
    },
  });
  const student =
    existing ?? (await prisma.user.findUniqueOrThrow({ where: { id: booking.studentId }, select: STUDENT_FIELDS }));

  // The room, the student <-> tutor thread and both emails, after the commit.
  const sent = await announceDemo({
    sessionId: booking.sessionId,
    subject: input.subject,
    startsAt: when,
    minutes: input.durationMinutes,
    zone,
    student: { id: student.id, email: student.email, name: fullName(student) },
    tutor: { userId: tutorUserId, email: tutorUser.email, name: tutor.displayName },
    credentials,
  });

  return jsonNoStore({
    ok: true,
    bookingId: booking.id,
    sessionId: booking.sessionId,
    accountCreated: Boolean(credentials),
    chatOpened: sent.chatOpened,
    studentEmailed: sent.studentEmailed,
    tutorEmailed: sent.tutorEmailed,
  });
}
