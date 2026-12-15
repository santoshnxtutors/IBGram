import "server-only";

import { activeStaffHolding } from "@/app/admin/_lib/role-columns";
import { prisma } from "@/lib/db";
import { savedZones, studentZones } from "@/lib/sessions/student-zones";

import { absoluteLink, sendReminder, type ReminderRecipient } from "@/lib/sessions/reminders";

import { dueReminders, REMINDER_LABEL, REMINDER_WINDOWS, reminderStamps, type ReminderKind } from "./reminders";

/**
 * The demo reminder sweep.
 *
 * Mirrors `src/lib/leads/breach.ts`, which solves the same problem for SLA
 * breaches: a stamped fact, a guarded update, an audit row attributed to the
 * sweep rather than to a person, and therefore safe to call at any frequency.
 *
 * A due reminder stamps its column, raises a `Notification` for the desk, and
 * reminds the student and the tutor themselves (`sendReminder`): an in-app
 * notice, plus an email through the guarded sender when their preference for
 * `demo.reminder_24h` / `demo.reminder_1h` allows it. Those go only after the
 * stamp is won, so the stamp stays the one idempotency guarantee.
 */

export type ReminderSweepResult = {
  scanned: number;
  /** Bookings stamped by this run, with the reminder each one was due. */
  sent: Array<{ id: string; kind: ReminderKind }>;
  /** Notification rows raised. Zero is normal on a desk with no leads staffed. */
  notified: number;
  /** Reminder emails the guard let through to students and tutors. */
  emailed: number;
};

/**
 * How many bookings one pass will stamp.
 *
 * A cap for the same reason the breach sweep has one: the first run after this
 * ships looks at everything in the next 24 hours at once. The sweep simply
 * runs again.
 */
const SWEEP_LIMIT = 500;

/** Recipients resolved once per run, not once per booking. */
const RECIPIENT_LIMIT = 8;

export async function sweepDemoReminders(now: Date = new Date()): Promise<ReminderSweepResult> {
  const horizon = new Date(now.getTime() + REMINDER_WINDOWS["24h"] * 60_000);

  const candidates = await prisma.demoBooking.findMany({
    where: {
      status: { in: ["requested", "confirmed"] },
      // Only the window the rule can act on. Without the upper bound this
      // scans every future booking forever to find the handful due today.
      scheduledAt: { gt: now, lte: horizon },
      OR: [{ reminder24SentAt: null }, { reminder1SentAt: null }],
    },
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_LIMIT,
    // Never a blanket select on User: the row carries a passwordHash. The
    // email is selected only to address the reminder itself; the staff
    // notification below quotes names only — an address in it would put
    // contact details in front of every viewer, unmasked and unlogged.
    select: {
      id: true,
      subject: true,
      scheduledAt: true,
      status: true,
      reminder24SentAt: true,
      reminder1SentAt: true,
      meetLink: true,
      student: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          deletedAt: true,
          studentProfile: { select: { contactTimezone: true } },
        },
      },
      tutor: { select: { id: true, email: true, firstName: true, lastName: true, deletedAt: true } },
    },
  });

  // Re-filtered through the pure predicate rather than trusting the `where`
  // alone: the query and the rule must not be able to disagree about what
  // "due" means, and the predicate is the one under test.
  const due = dueReminders(candidates, now);
  if (due.length === 0) return { scanned: candidates.length, sent: [], notified: 0, emailed: 0 };

  // Each side's own clock: the family's saved, contact-window or city zone; the tutor's saved zone.
  const [familyZones, tutorZones] = await Promise.all([
    studentZones(due.map(({ booking }) => booking.student?.id)),
    savedZones(due.map(({ booking }) => booking.tutor?.id)),
  ]);
  const zones = new Map([...tutorZones, ...familyZones]);

  // Active staff who can work leads (leads.manage) only: anyone else cannot
  // reschedule, cancel or chase a demo, so a reminder in their inbox is noise
  // they cannot clear. Resolved once — an empty list means the stamp and the
  // audit row still happen, because dropping them to wait for staffing would
  // re-remind every booking on the next pass.
  const recipients = (await activeStaffHolding("leads.manage", now))
    .slice(0, RECIPIENT_LIMIT)
    .map((id) => ({ id }));

  const sent: Array<{ id: string; kind: ReminderKind }> = [];
  let notified = 0;
  let emailed = 0;

  for (const { booking, kind } of due) {
    const stamps = reminderStamps(kind);
    // Built from the pure rule rather than written out twice, so the columns
    // stamped and the columns the rule says to stamp cannot drift apart.
    //
    // Only the columns that are still EMPTY, though. Sending the 1h reminder
    // closes the 24h one too, but on the ordinary path the 24h stamp was
    // written yesterday — re-stamping it with `now` would overwrite the record
    // of when that reminder actually went, which is the whole reason the column
    // is a timestamp rather than a boolean.
    const data: { reminder24SentAt?: Date; reminder1SentAt?: Date } = {};
    for (const column of stamps) if (!booking[column]) data[column] = now;

    // Guarded on the stamp still being absent, so two sweeps racing each other
    // cannot both claim the same booking. `updateMany` with the guard in the
    // WHERE is the cheap way to make this atomic without a transaction — the
    // same trick the breach sweep uses.
    const guard: { reminder24SentAt?: null; reminder1SentAt?: null } =
      kind === "1h" ? { reminder1SentAt: null } : { reminder24SentAt: null };
    const stamped = await prisma.demoBooking.updateMany({
      where: { id: booking.id, ...guard },
      data,
    });
    if (stamped.count === 0) continue;

    sent.push({ id: booking.id, kind });

    if (recipients.length > 0) {
      const title = `Demo ${REMINDER_LABEL[kind]}: ${booking.subject}`;
      const body = `${personName(booking.student, "A student")} with ${personName(booking.tutor, "a tutor")}, ${booking.scheduledAt.toISOString()}.`;
      const created = await prisma.notification
        .createMany({
          data: recipients.map((staff) => ({
            staffId: staff.id,
            kind: "demo.reminder_due",
            title,
            body,
            href: "/admin/demo-bookings",
            // The hour-before one is the only demo reminder allowed to break a
            // digest: after that the class has started and the chase is moot.
            priority: kind === "1h" ? "urgent" : "normal",
            subjectType: "DemoBooking",
            subjectId: booking.id,
          })),
        })
        .catch(() => ({ count: 0 }));
      notified += created.count;
    }

    // The people in the class. Never thrown: the stamp is already won.
    const people: ReminderRecipient[] = [];
    const student = booking.student;
    if (student && !student.deletedAt) {
      people.push({
        userId: student.id,
        email: student.email,
        name: personName(student, ""),
        zone: zones.get(student.id) ?? student.studentProfile?.contactTimezone ?? null,
        href: "/student/schedule/",
      });
    }
    const tutor = booking.tutor;
    // The tutor's saved zone; with none, their copy is in UTC.
    if (tutor && !tutor.deletedAt) {
      people.push({ userId: tutor.id, email: tutor.email, name: personName(tutor, ""), zone: zones.get(tutor.id) ?? null, href: "/tutor/schedule/" });
    }
    for (const to of people) {
      const out = await sendReminder(
        {
          eventType: kind === "1h" ? "demo.reminder_1h" : "demo.reminder_24h",
          subjectType: "DemoBooking",
          subjectId: `${booking.id}@${kind}`,
          heading: kind === "1h" ? "Your demo starts within the hour" : "Your demo is coming up",
          subject: booking.subject,
          at: booking.scheduledAt,
          joinUrl: absoluteLink(booking.meetLink),
          priority: kind === "1h" ? "urgent" : "normal",
        },
        to,
      ).catch(() => ({ inapp: 0, emailed: false }));
      if (out.emailed) emailed += 1;
    }

    // `actorId: null` — attributed to the sweep, never to whoever happened to
    // be signed in. Written outside `mutateAs` for the same reason: there is no
    // staff context here to attribute it to.
    await prisma.auditLog
      .create({
        data: {
          actorId: null,
          action: "demo.reminder_due",
          entityType: "DemoBooking",
          entityId: booking.id,
          metadata: {
            kind,
            scheduledAt: booking.scheduledAt.toISOString(),
            stampedAt: now.toISOString(),
            // What this pass actually wrote, not what the rule nominated: a
            // column that was already stamped is left at its original time.
            stamped: Object.keys(data),
            notifiedStaff: recipients.length,
            remindedPeople: people.length,
          },
        },
      })
      .catch(() => undefined);
  }

  return { scanned: candidates.length, sent, notified, emailed };
}

function personName(
  person: { firstName: string | null; lastName: string | null } | null,
  fallback: string,
): string {
  const name = [person?.firstName, person?.lastName].filter(Boolean).join(" ").trim();
  return name || fallback;
}
