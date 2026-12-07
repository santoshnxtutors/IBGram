import "server-only";

import { prisma } from "@/lib/db";
import { automationEmail } from "@/lib/emails";
import type { DigestWindow } from "@/lib/notifications/digest";
import type { TemplateBody, TemplateVariables } from "@/lib/notifications/templates";
import { formatClassTime } from "@/lib/student/timezone";
import { attendanceRate } from "@/lib/student/week";

/**
 * The student's weekly digest (studentplan §S1): last week and the week ahead,
 * so a family stays informed without logging in.
 *
 * `studentDigestLines` decides what the email says and is pure;
 * `loadStudentWeek` only fetches. Who is opted in, the weekly dedupe and the
 * send itself live in `src/lib/notifications/digest.ts`.
 */

export const STUDENT_DIGEST_KEY = "student.digest";

/** More than this many of anything becomes "and N more": a digest is not a timetable. */
const LISTED = 5;

export type StudentWeek = {
  /** Last week's classes. */
  held: ReadonlyArray<{ status: string }>;
  /** The student's own register marks on those classes. */
  marks: ReadonlyArray<{ status: string }>;
  /** Homework the tutor marked last week. */
  graded: ReadonlyArray<{ subject: string; mark: string | null }>;
  /** Classes booked in the week ahead, earliest first. */
  ahead: ReadonlyArray<{ subject: string; scheduledAt: Date; tutorName: string | null }>;
  /** Homework due in the week ahead and not handed in, soonest first. */
  due: ReadonlyArray<{ subject: string; dueAt: Date }>;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Marks are free text, and a paragraph of feedback typed into the mark box would swamp the email. */
const clip = (text: string) => (text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text);

export function studentDigestLines(week: StudentWeek, zone: string): string[] {
  const lines: string[] = [];

  // A rescheduled row is history; its replacement is a row of its own, so
  // counting both would report one class as two.
  const held = week.held.filter((row) => row.status !== "rescheduled");
  if (held.length === 0) {
    lines.push("No classes last week.");
  } else {
    const tally = (status: string, label: string) => {
      const n = held.filter((row) => row.status === status).length;
      return n > 0 ? `${n} ${label}` : null;
    };
    const parts = [
      tally("completed", "completed"),
      tally("cancelled", "cancelled"),
      tally("no_show", "missed"),
      // Past and still "scheduled" means the tutor has not closed it, which is
      // worth a parent knowing rather than a number that silently doesn't add up.
      tally("scheduled", "not yet updated by the tutor"),
    ].filter(Boolean);
    lines.push(`${plural(held.length, "class", "classes")} last week${parts.length > 0 ? `: ${parts.join(", ")}` : ""}.`);
  }

  // Null when nothing was marked, and then the line is left out: "0%" would
  // tell a parent their child missed everything.
  const rate = attendanceRate(week.marks);
  if (rate !== null) lines.push(`Attendance last week: ${rate}%.`);

  if (week.graded.length > 0) {
    const listed = week.graded
      .slice(0, LISTED)
      .map((row) => `${row.subject} (${row.mark?.trim() ? clip(row.mark.trim()) : "feedback, no mark"})`);
    const more = week.graded.length > LISTED ? ` and ${week.graded.length - LISTED} more` : "";
    lines.push(`Homework marked: ${listed.join(", ")}${more}.`);
  }

  if (week.ahead.length === 0) {
    lines.push("Nothing booked for the week ahead.");
  } else {
    for (const row of week.ahead.slice(0, LISTED)) {
      const tutor = row.tutorName?.trim() ? ` with ${row.tutorName.trim()}` : "";
      lines.push(`Coming up: ${row.subject}${tutor} — ${formatClassTime(row.scheduledAt, zone).full}.`);
    }
    if (week.ahead.length > LISTED) lines.push(`And ${week.ahead.length - LISTED} more booked.`);
  }

  for (const row of week.due.slice(0, LISTED)) {
    lines.push(`Homework due: ${row.subject} — ${formatClassTime(row.dueAt, zone).full}.`);
  }
  if (week.due.length > LISTED) lines.push(`And ${week.due.length - LISTED} more homework due.`);

  return lines;
}

export async function loadStudentWeek(studentId: string, window: DigestWindow): Promise<StudentWeek> {
  const lastWeek = { gte: window.lastWeekStart, lt: window.weekStart };
  const ahead = { gte: window.now, lt: window.aheadEnd };

  const [held, marks, graded, booked, due] = await Promise.all([
    prisma.teachingSession.findMany({ where: { studentId, scheduledAt: lastWeek }, select: { status: true } }),
    prisma.attendance.findMany({
      where: { userId: studentId, role: "student", session: { scheduledAt: lastWeek } },
      select: { status: true },
    }),
    prisma.homeworkSubmission.findMany({
      where: { studentId, reviewedAt: lastWeek },
      orderBy: { reviewedAt: "asc" },
      select: { mark: true, homework: { select: { session: { select: { subject: true } } } } },
    }),
    prisma.teachingSession.findMany({
      where: { studentId, status: "scheduled", scheduledAt: ahead },
      orderBy: { scheduledAt: "asc" },
      take: 50,
      select: { subject: true, scheduledAt: true, tutor: { select: { displayName: true } } },
    }),
    prisma.homework.findMany({
      // Null `dueAt` is "no deadline", a real choice, so it is never "due this week".
      where: { studentId, dueAt: ahead, submissions: { none: { studentId } } },
      orderBy: { dueAt: "asc" },
      take: 50,
      select: { dueAt: true, session: { select: { subject: true } } },
    }),
  ]);

  return {
    held,
    marks,
    graded: graded.map((row) => ({ subject: row.homework.session.subject, mark: row.mark })),
    ahead: booked.map((row) => ({ subject: row.subject, scheduledAt: row.scheduledAt, tutorName: row.tutor.displayName })),
    due: due.flatMap((row) => (row.dueAt ? [{ subject: row.session.subject, dueAt: row.dueAt }] : [])),
  };
}

/** The built-in body. An enabled `EmailTemplate` row for the key replaces it. */
export function studentDigestEmail(variables: TemplateVariables): TemplateBody {
  const weekOf = variables.weekOf?.trim();
  return automationEmail({
    heading: weekOf ? `Your IB Gram week — ${weekOf}` : "Your IB Gram week",
    greetingName: variables.name?.trim() || null,
    paragraphs: [
      ...(variables.summary ?? "").split("\n").filter((line) => line.trim()),
      "You get this because you chose the digest in your notification settings under Messages. Switch it off there whenever you like.",
    ],
    ...(variables.ctaHref?.trim() ? { cta: { href: variables.ctaHref.trim(), label: "Open my dashboard" } } : {}),
  });
}
