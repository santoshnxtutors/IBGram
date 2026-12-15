import "server-only";

import { reminderWindow, REMINDER_WINDOWS, type ReminderKind } from "@/lib/demos/reminders";
import { prisma } from "@/lib/db";
import { savedZones, studentZones } from "@/lib/sessions/student-zones";

import { absoluteLink, sendReminder, type ReminderRecipient } from "./reminders";

/**
 * `class.reminder` for ordinary classes, ~24h, ~1h and ~10 minutes before the
 * start.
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

/**
 * The last call: "your class starts in ten minutes". Classes only — demos keep
 * their two stamped windows. The five-minute tick always lands inside it.
 */
export const LAST_CALL_MINUTES = 10;
export type ClassReminderKind = ReminderKind | "10m";

/**
 * A last call this soon after the hour's reminder would be a second message
 * minutes after the first (a class booked a quarter of an hour ahead), so it
 * is skipped for whoever had the hour's one this recently.
 */
const LAST_CALL_QUIET_MS = 20 * 60_000;

/** Which window a class is in right now; the nearest wins, as for demos. */
export function classReminderWindow(scheduledAt: Date, now: Date): ClassReminderKind | null {
  const minutesAway = (scheduledAt.getTime() - now.getTime()) / 60_000;
  if (minutesAway > 0 && minutesAway <= LAST_CALL_MINUTES) return "10m";
  return reminderWindow(scheduledAt, now);
}

const HEADING: Record<ClassReminderKind, string> = {
  "24h": "Your class is coming up",
  "1h": "Your class starts within the hour",
  "10m": "Your class starts in 10 minutes",
};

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
    .map((session) => ({ session, kind: classReminderWindow(session.scheduledAt, now) }))
    .filter((entry): entry is { session: (typeof sessions)[number]; kind: ClassReminderKind } => entry.kind !== null);
  const result: ClassReminderResult = { scanned: sessions.length, inapp: 0, emails: 0 };
  if (due.length === 0) return result;

  const keyOf = (id: string, kind: ClassReminderKind) => `${id}@${kind}`;
  const done = await prisma.notification.findMany({
    where: {
      kind: CLASS_REMINDER_EVENT,
      subjectType: "TeachingSession",
      // A last call also reads the hour's reminder, for the quiet period.
      subjectId: {
        in: due.flatMap(({ session, kind }) =>
          kind === "10m" ? [keyOf(session.id, kind), keyOf(session.id, "1h")] : [keyOf(session.id, kind)],
        ),
      },
    },
    select: { userId: true, subjectId: true, createdAt: true },
  });
  const seen = new Set(done.map((row) => `${row.userId}|${row.subjectId}`));
  const sentAt = new Map(done.map((row) => [`${row.userId}|${row.subjectId}`, row.createdAt]));
  // Each side's own clock: a tutor in Dubai and a family in Lisbon each read theirs.
  const [familyZones, tutorZones] = await Promise.all([
    studentZones(due.map(({ session }) => session.student?.id)),
    savedZones(due.map(({ session }) => session.tutor.owner?.id)),
  ]);

  for (const { session, kind } of due) {
    const subjectId = keyOf(session.id, kind);
    const student = session.student;
    const recipients: ReminderRecipient[] = [];
    if (student && !student.deletedAt) {
      const zone = familyZones.get(student.id) ?? student.studentProfile?.contactTimezone ?? null;
      recipients.push({ ...person(student), zone, href: "/student/schedule/" });
    }
    // The tutor's saved zone; with none, their copy is in UTC.
    const tutor = session.tutor.owner;
    if (tutor && !tutor.deletedAt) {
      recipients.push({ ...person(tutor), zone: tutorZones.get(tutor.id) ?? null, href: "/tutor/schedule/" });
    }

    // The booking's own link if it has one, else the Studio room (the same path
    // `studioPath` in lib/studio builds; not imported to keep the tick's graph small).
    const joinUrl = session.mode === "in-person" ? null : absoluteLink(session.meetLink ?? `/studio/${session.id}/`);

    for (const to of recipients) {
      if (seen.has(`${to.userId}|${subjectId}`)) continue;
      const hourCall = kind === "10m" ? sentAt.get(`${to.userId}|${keyOf(session.id, "1h")}`) : undefined;
      if (hourCall && now.getTime() - hourCall.getTime() < LAST_CALL_QUIET_MS) continue;
      const sent = await sendReminder(
        {
          eventType: CLASS_REMINDER_EVENT,
          subjectType: "TeachingSession",
          subjectId,
          heading: HEADING[kind],
          subject: session.subject,
          at: session.scheduledAt,
          joinUrl,
          priority: kind === "24h" ? "normal" : "urgent",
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
