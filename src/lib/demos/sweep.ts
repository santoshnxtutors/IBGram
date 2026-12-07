import "server-only";

import { prisma } from "@/lib/db";

import { dueReminders, REMINDER_LABEL, REMINDER_WINDOWS, reminderStamps, type ReminderKind } from "./reminders";

/**
 * The demo reminder sweep.
 *
 * Mirrors `src/lib/leads/breach.ts`, which solves the same problem for SLA
 * breaches: a stamped fact, a guarded update, an audit row attributed to the
 * sweep rather than to a person, and therefore safe to call at any frequency.
 *
 * What this does NOT do is send an email. This project's SES has a volume
 * guard and a sandbox history, and the notifications stream is building the
 * staff inbox; a sweep that quietly started mailing every student in the table
 * on its first run is the kind of thing that gets a sending domain suspended.
 * So a due reminder stamps its column and raises a `Notification` for the desk,
 * which is a reminder a human can act on today and the hook a mailer can be
 * attached to later without changing this rule.
 */

export type ReminderSweepResult = {
  scanned: number;
  /** Bookings stamped by this run, with the reminder each one was due. */
  sent: Array<{ id: string; kind: ReminderKind }>;
  /** Notification rows raised. Zero is normal on a desk with no leads staffed. */
  notified: number;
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
    // Never a blanket select on User: the row carries a passwordHash. Names
    // only — a notification that quoted an email address would put contact
    // details in front of every viewer, unmasked and unlogged, which is the
    // one thing the reveal log exists to prevent.
    select: {
      id: true,
      subject: true,
      scheduledAt: true,
      status: true,
      reminder24SentAt: true,
      reminder1SentAt: true,
      student: { select: { firstName: true, lastName: true } },
      tutor: { select: { firstName: true, lastName: true } },
    },
  });

  // Re-filtered through the pure predicate rather than trusting the `where`
  // alone: the query and the rule must not be able to disagree about what
  // "due" means, and the predicate is the one under test.
  const due = dueReminders(candidates, now);
  if (due.length === 0) return { scanned: candidates.length, sent: [], notified: 0 };

  // Active staff only, and never a viewer: a viewer cannot reschedule, cancel
  // or chase a demo, so a reminder in their inbox is noise they cannot clear.
  // Resolved once — an empty list means the stamp and the audit row still
  // happen, because dropping them to wait for staffing would re-remind every
  // booking on the next pass.
  const recipients = await prisma.staffMember.findMany({
    where: { status: "active", level: { not: "viewer" } },
    orderBy: { createdAt: "asc" },
    take: RECIPIENT_LIMIT,
    select: { id: true },
  });

  const sent: Array<{ id: string; kind: ReminderKind }> = [];
  let notified = 0;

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
            // Stated plainly in the record, because somebody reading this row
            // in six months will otherwise assume a message went out.
            delivery: "notification-only; no email is sent by this sweep",
          },
        },
      })
      .catch(() => undefined);
  }

  return { scanned: candidates.length, sent, notified };
}

function personName(
  person: { firstName: string | null; lastName: string | null } | null,
  fallback: string,
): string {
  const name = [person?.firstName, person?.lastName].filter(Boolean).join(" ").trim();
  return name || fallback;
}
