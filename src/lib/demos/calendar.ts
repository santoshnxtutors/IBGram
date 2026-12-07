/**
 * Demos bucketed into days, for the calendar beside the ledger.
 *
 * Pure, because the one thing a calendar gets wrong is the day boundary and
 * that is worth asserting rather than eyeballing. Everything here buckets in
 * IST: the tutors, the students and the desk are all on India time, so a class
 * at 00:30 IST belongs to that morning and not to the previous UTC day. Using
 * the server's local date instead would move half the late-evening classes into
 * tomorrow's column on a UTC box, which is exactly what a deploy does.
 */

const TIME_ZONE = "Asia/Kolkata";

/** "2026-11-11" in IST. en-CA because it is the locale that formats ISO-first. */
const DAY_KEY = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const DAY_LABEL = new Intl.DateTimeFormat("en-IN", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
});

const TIME_LABEL = new Intl.DateTimeFormat("en-IN", {
  timeZone: TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});

export function istDayKey(date: Date): string {
  return DAY_KEY.format(date);
}

export function istDayLabel(date: Date): string {
  return DAY_LABEL.format(date);
}

export function istTime(date: Date): string {
  return TIME_LABEL.format(date);
}

export type CalendarDay<T> = {
  /** The IST date, "YYYY-MM-DD". Stable React key and a stable test assertion. */
  key: string;
  label: string;
  /** Today's column is the one the operator is working in. */
  isToday: boolean;
  items: T[];
};

/**
 * `days` consecutive IST days starting with the one `now` falls in, each
 * carrying the bookings that start on it.
 *
 * Bookings outside the window are dropped rather than squeezed into the edge
 * columns — the ledger below is where the whole set lives, and a calendar that
 * silently piles next month onto the last day is a lie about the week.
 *
 * Days are stepped by adding 24 hours and re-keying in IST. That is only safe
 * because India has no daylight saving; it would drift by an hour twice a year
 * anywhere that does.
 */
export function calendarDays<T extends { scheduledAt: Date }>(
  bookings: readonly T[],
  now: Date,
  days = 7,
): Array<CalendarDay<T>> {
  // A Map, not an object: these keys are derived from database timestamps and a
  // plain object would answer for "__proto__" if one ever formatted to it.
  const buckets = new Map<string, T[]>();
  for (const booking of bookings) {
    const key = istDayKey(booking.scheduledAt);
    const existing = buckets.get(key);
    if (existing) existing.push(booking);
    else buckets.set(key, [booking]);
  }

  const todayKey = istDayKey(now);
  const out: Array<CalendarDay<T>> = [];

  for (let offset = 0; offset < days; offset += 1) {
    const at = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const key = istDayKey(at);
    const items = (buckets.get(key) ?? [])
      .slice()
      .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
    out.push({ key, label: istDayLabel(at), isToday: key === todayKey, items });
  }

  return out;
}
