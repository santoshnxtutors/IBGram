/**
 * The same instant, shown correctly to everybody.
 *
 * Pure. No Prisma, no `server-only` — the tutor's dashboard, the student's
 * dashboard and the admin calendar all render times, and two of those are
 * client components.
 *
 * ## Why this file exists at all
 *
 * This business teaches students in Dubai, Abu Dhabi and Saudi Arabia from
 * tutors in India. "The class is at 4pm" is therefore not a fact — it is two
 * different instants depending on who said it. A session stored as a local
 * time, with the zone implied by whichever server wrote it, is how a family in
 * Dubai misses a lesson and the tutor is marked absent for turning up exactly
 * on time.
 *
 * So: **the database stores UTC, always. The zone is applied at render,
 * always.** `TeachingSession.scheduledAt` is a UTC instant and nothing else.
 *
 * ## The offset is never hardcoded
 *
 * Not `+05:30`, not `+04:00`, not anywhere. India does not observe DST today,
 * which makes a hardcoded IST offset look harmless — and it is, right up until
 * somebody reuses the helper for a student in London, whose offset changes
 * twice a year. `Intl.DateTimeFormat` with a named IANA zone knows the rules,
 * including the historical ones, and is already in the runtime.
 */

/** The zone used when a person has not told us theirs. */
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

/**
 * Is this a zone the runtime actually knows?
 *
 * A bad zone makes `Intl` throw a `RangeError`, and a timetable that throws
 * while rendering is a blank page rather than a wrong time. Called before any
 * formatting, so a typo in a stored profile degrades to the default instead of
 * taking a dashboard down.
 */
export function isValidTimeZone(zone: string): boolean {
  if (!zone || typeof zone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function safeZone(zone: string | null | undefined): string {
  return zone && isValidTimeZone(zone) ? zone : DEFAULT_TIMEZONE;
}

/**
 * The UTC offset of a zone AT A GIVEN INSTANT, in minutes.
 *
 * At a given instant, not "the offset of that zone" — that is the whole point.
 * Europe/London is +0 in January and +60 in July, and a session booked in June
 * for a date in November must use November's offset, not today's.
 *
 * Computed by asking `Intl` to format the instant in both UTC and the target
 * zone and taking the difference. That is indirect, and it is also the only
 * approach that does not involve shipping a copy of the tz database.
 */
export function offsetMinutes(instant: Date, zone: string): number {
  const tz = safeZone(zone);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(instant);

  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");

  // `formatToParts` renders midnight as hour "24" in some engines.
  const hour = get("hour") % 24;

  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));

  // Rounded to the minute: the difference is a whole number of minutes for
  // every real zone, and floating-point milliseconds would make equality
  // comparisons flap.
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

export type LocalTime = {
  /** 2026-03-04 */
  date: string;
  /** 16:30 */
  time: string;
  /** "Wed, 4 Mar 2026, 16:30" */
  label: string;
  /** The zone this was rendered in, after validation. */
  zone: string;
  /** Minutes east of UTC at this instant. */
  offsetMinutes: number;
};

/**
 * One instant, rendered in one person's zone.
 *
 * `en-GB` fixes the ordering so a date never reads as 03/04 to one person and
 * 04/03 to another — the ambiguity that turns "the 3rd of April" into "the 4th
 * of March" in a confirmation email.
 */
export function inZone(instant: Date, zone: string | null | undefined): LocalTime {
  const tz = safeZone(zone);

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(instant);

  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";

  const hour = String(Number(get("hour")) % 24).padStart(2, "0");
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const time = `${hour}:${get("minute")}`;

  const label = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);

  return { date, time, label, zone: tz, offsetMinutes: offsetMinutes(instant, tz) };
}

/**
 * Do two people, in two zones, see the same instant?
 *
 * The question the plan's test asks in as many words: "a Dubai student and a
 * Delhi tutor see the same session at the correct local time". They see
 * different CLOCK times and the same moment — and the difference between those
 * two statements is the whole of this module.
 */
export function sameInstant(a: LocalTime, b: LocalTime): boolean {
  // Reconstructed from each rendering and compared as UTC. If the two render
  // the same moment, subtracting each one's own offset lands on the same ms.
  const toUtc = (local: LocalTime): number => {
    const [year, month, day] = local.date.split("-").map(Number);
    const [hour, minute] = local.time.split(":").map(Number);
    return Date.UTC(year!, month! - 1, day!, hour!, minute!) - local.offsetMinutes * 60_000;
  };
  return toUtc(a) === toUtc(b);
}

/**
 * A wall-clock time in somebody's zone, converted to a UTC instant.
 *
 * The inverse of `inZone`, and the one a scheduling form needs: a tutor types
 * "Tuesday 16:00" meaning 16:00 where THEY are, and the row must store the
 * instant that is.
 *
 * ## The ambiguous hour
 *
 * When clocks go back, a local time happens twice; when they go forward, some
 * local times do not happen at all. The offset is resolved by probing the
 * instant it would be under a first guess and then re-reading the zone's real
 * offset there, which lands on the correct side in every ordinary case and on
 * the later of the two during a fall-back overlap.
 *
 * Returns null for a time that cannot exist — the hour skipped by a
 * spring-forward. Returning a silently shifted instant instead would schedule
 * a class an hour from where the tutor put it, and nobody would see why.
 */
export function fromZone(
  local: { date: string; time: string },
  zone: string | null | undefined,
): Date | null {
  const tz = safeZone(zone);

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(local.date);
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(local.time);
  if (!dateMatch || !timeMatch) return null;

  const [, y, mo, d] = dateMatch;
  const [, h, mi] = timeMatch;
  const hour = Number(h);
  const minute = Number(mi);
  if (hour > 23 || minute > 59) return null;

  const naive = Date.UTC(Number(y), Number(mo) - 1, Number(d), hour, minute);

  // First guess: treat the wall clock as UTC, read the zone's offset there,
  // and subtract it. Then re-read the offset at the resulting instant, because
  // the first guess can land on the other side of a transition.
  let guess = new Date(naive - offsetMinutes(new Date(naive), tz) * 60_000);
  guess = new Date(naive - offsetMinutes(guess, tz) * 60_000);

  // Verify: render the guess back and check it is the wall clock we were
  // given. A mismatch means the local time does not exist in this zone.
  const back = inZone(guess, tz);
  if (back.date !== local.date || back.time !== `${String(hour).padStart(2, "0")}:${mi}`) {
    return null;
  }

  return guess;
}
