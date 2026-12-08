import "server-only";

import { reminderWindow, REMINDER_WINDOWS, type ReminderKind } from "@/lib/demos/reminders";
import { prisma } from "@/lib/db";

import { absoluteLink, sendReminder, type ReminderRecipient } from "./reminders";

/**
 * `class.reminder` for ordinary classes, ~24h and ~1h before the start.
 *
 * No stamp columns on TeachingSession, so idempotency is the Notification row:
 * kind `class.reminder`, subjectId `<sessionId>@<window>`, one per recipient.
 * Already-reminded pairs are read in ONE query per sweep, so a tick with a full
 * diary costs one lookup, not one per class.
 *
 * Demo classes (`bookingId` set) are skipped: the demo sweep reminds those, and
 * both firing would send two messages for one class.
 */

export const CLASS_REMINDER_EVENT = "class.reminder";
const SWEEP_LIMIT = 500;

export type ClassReminderResult = { scanned: number; inapp: number; emails: number };

const USER = { id: true, email: true, firstName: true, lastName: true, deletedAt: true } as const;

type Person = { id: string; email: string; firstName: string | null; lastName: string | null; deletedAt: Date | null };

export async function sweepClassReminders(now: Date = new Date()): Promise<ClassReminderResult> {
  const sessions = await prisma.teachingSession.findMany({
    where: {
      status: "scheduled",
      cancelledAt: null,
      bookingId: null,
      scheduledAt: { gt: now, lte: new Date(now.getTime() + REMINDER_WINDOWS["24h"] * 60_000) },
    },
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_LIMIT,
    select: {
      id: true,
      subject: true,
      scheduledAt: true,
      mode: true,
      meetLink: true,
      student: { select: { ...USER, studentProfile: { select: { contactTimezone: true } } } },
      tutor: { select: { owner: { select: USER } } },
    },
  });

  const due = sessions
    .map((session) => ({ session, kind: reminderWindow(session.scheduledAt, now) }))
    .filter((entry): entry is { session: (typeof sessions)[number]; kind: ReminderKind } => entry.kind !== null);
  const result: ClassReminderResult = { scanned: sessions.length, inapp: 0, emails: 0 };
  if (due.length === 0) return result;

  const keyOf = (id: string, kind: ReminderKind) => `${id}@${kind}`;
  const done = await prisma.notification.findMany({
    where: {
      kind: CLASS_REMINDER_EVENT,
      subjectType: "TeachingSession",
      subjectId: { in: due.map(({ session, kind }) => keyOf(session.id, kind)) },
    },
    select: { userId: true, subjectId: true },
  });
  const seen = new Set(done.map((row) => `${row.userId}|${row.subjectId}`));

  for (const { session, kind } of due) {
    const subjectId = keyOf(session.id, kind);
    const student = session.student;
    const recipients: ReminderRecipient[] = [];
    if (student && !student.deletedAt) {
      recipients.push({ ...person(student), zone: student.studentProfile?.contactTimezone ?? null, href: "/student/schedule/" });
    }
    // No tutor zone is stored on the account, so the tutor's copy is in UTC.
    const tutor = session.tutor.owner;
    if (tutor && !tutor.deletedAt) recipients.push({ ...person(tutor), zone: null, href: "/tutor/schedule/" });

    // The booking's own link if it has one, else the Studio room (the same path
    // `studioPath` in lib/studio builds; not imported to keep the tick's graph small).
    const joinUrl = session.mode === "in-person" ? null : absoluteLink(session.meetLink ?? `/studio/${session.id}/`);

    for (const to of recipients) {
      if (seen.has(`${to.userId}|${subjectId}`)) continue;
      const sent = await sendReminder(
        {
          eventType: CLASS_REMINDER_EVENT,
          subjectType: "TeachingSession",
          subjectId,
          heading: kind === "1h" ? "Your class starts within the hour" : "Your class is coming up",
          subject: session.subject,
          at: session.scheduledAt,
          joinUrl,
          priority: kind === "1h" ? "urgent" : "normal",
        },
        to,
      );
      result.inapp += sent.inapp;
      if (sent.emailed) result.emails += 1;
    }
  }

  return result;
}

function person(row: Person): Omit<ReminderRecipient, "zone" | "href"> {
  return {
    userId: row.id,
    email: row.email || null,
    name: [row.firstName, row.lastName].filter(Boolean).join(" ").trim(),
  };
}
