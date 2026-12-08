/**
 * Which demos need a reminder, and which one.
 *
 * Pure, and separate from the sweep for the same reason `sla.ts` is separate
 * from `breach.ts`: the rule has to be decidable without a database, and the
 * idempotency has to be decided by the STAMP rather than by the schedule. A
 * cron is not a guarantee — it gets retried, it gets double-triggered during a
 * deploy, and an operator will eventually curl the endpoint by hand. Every one
 * of those cases must remind once, and the only thing that can promise that is
 * `reminder24SentAt` / `reminder1SentAt` already being set.
 */

export type ReminderKind = "24h" | "1h";

/** Minutes before the class at which each reminder window opens. */
export const REMINDER_WINDOWS: Record<ReminderKind, number> = {
  "24h": 24 * 60,
  "1h": 60,
};

/**
 * The columns the rule reads.
 *
 * Deliberately a hand-written shape rather than Prisma's `DemoBooking`: typing
 * the rule to the generated client would drag the client into every test of
 * it, and would let an unrelated column change break a function that does not
 * touch the database at all.
 */
export type ReminderBooking = {
  id: string;
  scheduledAt: Date;
  status: string;
  reminder24SentAt: Date | null;
  reminder1SentAt: Date | null;
};

/**
 * Statuses worth reminding about.
 *
 * A cancelled, rescheduled or no-show demo is over, and "your demo starts in an
 * hour" for a class that was called off yesterday is worse than silence — it
 * sends the student to an empty Meet. `completed` is excluded for the same
 * reason in the other direction.
 */
const LIVE_STATUSES: ReadonlySet<string> = new Set(["requested", "confirmed"]);

export type DueReminder<T> = { booking: T; kind: ReminderKind };

/**
 * The reminders to send right now, at most one per booking.
 *
 * At most one because a demo booked ninety minutes before it starts is inside
 * both windows at once, and sending two messages a minute apart reads as a
 * bug to the person receiving them. The nearer window wins.
 */
export function dueReminders<T extends ReminderBooking>(
  bookings: readonly T[],
  now: Date,
): Array<DueReminder<T>> {
  const out: Array<DueReminder<T>> = [];

  for (const booking of bookings) {
    if (!LIVE_STATUSES.has(booking.status)) continue;

    const minutesAway = (booking.scheduledAt.getTime() - now.getTime()) / 60_000;
    // A class that has already started cannot be reminded about. Without this
    // the first sweep after shipping would message every historic demo in the
    // table, because none of them has a stamp.
    if (minutesAway <= 0) continue;

    if (minutesAway <= REMINDER_WINDOWS["1h"]) {
      if (!booking.reminder1SentAt) out.push({ booking, kind: "1h" });
      // Returns here even when the 1h reminder has already gone, so a booking
      // inside the last hour can never fall through to the 24h branch below.
      continue;
    }

    if (minutesAway <= REMINDER_WINDOWS["24h"] && !booking.reminder24SentAt) {
      out.push({ booking, kind: "24h" });
    }
  }

  return out;
}

/**
 * The columns a sent reminder stamps.
 *
 * Sending the 1h reminder closes the 24h one too. The window for it has passed,
 * and the failure this prevents is real: a demo booked at short notice, or a
 * sweep that was down all day, would otherwise send "your demo is tomorrow"
 * forty minutes before the class.
 */
export function reminderStamps(kind: ReminderKind): Array<"reminder24SentAt" | "reminder1SentAt"> {
  return kind === "1h" ? ["reminder1SentAt", "reminder24SentAt"] : ["reminder24SentAt"];
}

/**
 * Which window an instant is in right now, ignoring stamps: the nearer one
 * wins, and anything already started or more than 24h out is in neither.
 * For rows with no stamp columns (TeachingSession), where idempotency comes
 * from the Notification dedup key instead.
 */
export function reminderWindow(scheduledAt: Date, now: Date): ReminderKind | null {
  const minutesAway = (scheduledAt.getTime() - now.getTime()) / 60_000;
  if (minutesAway <= 0) return null;
  if (minutesAway <= REMINDER_WINDOWS["1h"]) return "1h";
  if (minutesAway <= REMINDER_WINDOWS["24h"]) return "24h";
  return null;
}

/** How a reminder reads in a notification title. */
export const REMINDER_LABEL: Record<ReminderKind, string> = {
  "24h": "tomorrow",
  "1h": "in about an hour",
};
