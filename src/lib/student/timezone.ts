/**
 * The student's clock.
 *
 * Pure. No Prisma, no `server-only`, no module-level `Date.now()` — the next
 * class card is a client component, the weekly digest mailer is a node script,
 * and both must render the same class at the same local time.
 *
 * ## Why a second timezone module
 *
 * [src/lib/sessions/timezone.ts](../sessions/timezone.ts) already converts an
 * instant into a zone, and this file reuses its primitives rather than
 * re-deriving them. Two things are genuinely different here:
 *
 *   1. **The default is the VIEWER's zone, not `Asia/Kolkata`.** The sessions
 *      module serves the tutor and the admin console, who are in India, so an
 *      IST default is right there. A student in Dubai or Riyadh opening their
 *      own dashboard and being shown IST is the exact bug studentplan.md §S2
 *      names a spec for. `viewerTimeZone()` reads the browser's own zone and
 *      falls back to UTC — never to a region.
 *   2. **Calendar questions, not clock questions.** "TOMORROW · 4:30 PM IST"
 *      in §4.3 needs to know how many calendar days away a class is, which is
 *      not derivable from a millisecond difference. See `calendarDayGap`.
 *
 * Every function here takes its zone explicitly. `viewerTimeZone()` is the one
 * place that reads the ambient environment, so a component calls it once and
 * passes the result down; nothing deep in the tree has an opinion of its own.
 */

import { isValidTimeZone, offsetMinutes, safeZone } from "@/lib/sessions/timezone";

/** Anything a caller plausibly holds: a Prisma `DateTime`, or `Date.now()`. */
export type Instant = Date | number;

const MS_PER_DAY = 86_400_000;

function toDate(instant: Instant): Date {
  return instant instanceof Date ? instant : new Date(instant);
}

/**
 * The zone this viewer is actually in.
 *
 * Deliberately NOT exported as a constant: a module-level read runs once at
 * import time, which on the server is the build machine's zone baked into
 * every page. A function reads it per render, in the browser, where it is
 * true.
 *
 * Falls back to `UTC` rather than to India. A student whose browser will not
 * say where it is gets a time labelled UTC, which is visibly a fallback; being
 * silently shown IST looks like a confident answer and is wrong by 1.5 hours
 * for everybody in the Gulf — our largest overseas segment.
 */
export function viewerTimeZone(): string {
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return resolved && isValidTimeZone(resolved) ? resolved : "UTC";
  } catch {
    return "UTC";
  }
}

type LocalParts = {
  /** Four digits. */
  year: number;
  /** 1-12, not 0-11. `Date`'s zero-based month is the commonest off-by-one in
   * this codebase's history, so this type does not repeat it. */
  month: number;
  /** 1-31. */
  day: number;
  /** 0-23. */
  hour: number;
  minute: number;
  /** 0 = Sunday, matching `Date#getDay`. */
  weekday: number;
  /** `2026-03-04`. Lexicographically sortable, which is why it is a string. */
  isoDate: string;
  /** The zone after validation — may differ from what was asked for. */
  zone: string;
  /** Minutes east of UTC **at this instant**, so a DST change is visible. */
  offsetMinutes: number;
};

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * One instant, broken into the numbers a calendar needs, in one person's zone.
 *
 * `en-GB` with explicit `2-digit` parts, and every value read back out of
 * `formatToParts` rather than off the `Date`: `Date#getDate` answers in the
 * machine's zone, which on a server is whatever the host was provisioned with.
 *
 * The weekday comes from the formatter too, not from `getDay()`, for the same
 * reason — a Friday-evening class in Dubai is already Saturday in UTC, and a
 * timetable keyed off the UTC weekday puts it in the wrong column.
 */
export function localParts(instant: Instant, timeZone: string): LocalParts {
  const date = toDate(instant);
  const zone = safeZone(timeZone);

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const text = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  const num = (type: Intl.DateTimeFormatPartTypes): number => Number(text(type));

  // Some ICU builds render midnight as hour "24" with `hour12: false`. Left
  // unhandled it makes `00:30` print as `24:30` and sort after every other
  // class in the day.
  const hour = num("hour") % 24;

  return {
    year: num("year"),
    month: num("month"),
    day: num("day"),
    hour,
    minute: num("minute"),
    weekday: WEEKDAY_INDEX[text("weekday")] ?? 0,
    isoDate: `${text("year")}-${text("month")}-${text("day")}`,
    zone,
    offsetMinutes: offsetMinutes(date, zone),
  };
}

/**
 * How many calendar days from `a`'s date to `b`'s date, in this zone.
 *
 * 0 = the same day, 1 = `b` is the day after `a`, -1 = the day before.
 *
 * ## Why not `(b - a) / 86400000`
 *
 * Two independent reasons, and each one has produced a real wrong label:
 *
 *   - **A day is not 24 hours of elapsed time.** 23:00 Monday to 01:00 Tuesday
 *     is two hours and one calendar day. Dividing gives 0, so the card says
 *     TODAY for a class that is tomorrow — and a student who reads TODAY at
 *     23:00 believes they have missed it.
 *   - **A day is not always 24 hours long.** On a DST boundary it is 23 or 25,
 *     so even a whole-day gap divides to 0.958 or 1.042 and floors to the
 *     wrong number exactly once per spring and once per autumn.
 *
 * So: resolve each instant's local date first, then count days between the
 * dates. The `Date.UTC` arithmetic below is a pure day counter operating on
 * already-resolved calendar fields — UTC days are always exactly 86,400,000 ms
 * apart, with no DST in UTC to make that false.
 */
export function calendarDayGap(a: Instant, b: Instant, timeZone: string): number {
  const from = localParts(a, timeZone);
  const to = localParts(b, timeZone);
  const dayNumber = (parts: LocalParts): number =>
    Date.UTC(parts.year, parts.month - 1, parts.day) / MS_PER_DAY;
  return dayNumber(to) - dayNumber(from);
}

/**
 * The zone's own abbreviation — `IST`, `GST`, `AEDT` — derived, never listed.
 *
 * ## Why this is not `timeZoneName: "short"`
 *
 * Because `short` is not stable. On this runtime it gives `GMT+5:30` for
 * Asia/Kolkata, and for Asia/Dubai it gives `GST` under `en-GB` but `GMT+4`
 * under `en-US`. A label that changes with the locale, or with whichever ICU
 * the deploy host shipped, is not something a test can assert or a student can
 * learn to recognise.
 *
 * The `long` name is CLDR-stable across both locales, so the initials of it
 * are taken instead: "India Standard Time" is IST, "Gulf Standard Time" is
 * GST, "Australian Eastern Daylight Time" is AEDT. Nothing is hardcoded — ask
 * for Asia/Dubai and nothing in this function can produce IST.
 *
 * Two names do not survive that rule and are handled explicitly:
 *   - A two-word name ("Nepal Time") initials to a meaningless `NT`, so those
 *     fall back to a numeric `GMT+5:45`, which is at least unambiguous.
 *   - "Coordinated Universal Time" initials to `CUT`, which nobody writes.
 */
export function zoneAbbreviation(instant: Instant, timeZone: string): string {
  const date = toDate(instant);
  const zone = safeZone(timeZone);
  const minutes = offsetMinutes(date, zone);

  const numeric = (): string => {
    if (minutes === 0) return "UTC";
    const sign = minutes > 0 ? "+" : "-";
    const absolute = Math.abs(minutes);
    const hours = Math.floor(absolute / 60);
    const rest = absolute % 60;
    return `GMT${sign}${hours}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
  };

  let long: string;
  try {
    long =
      new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "long" })
        .formatToParts(date)
        .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return numeric();
  }

  if (/coordinated universal/i.test(long)) return "UTC";

  const words = long.split(" ").filter((word) => /^[A-Za-z]+$/.test(word));
  if (words.length < 3) return numeric();

  return words.map((word) => word[0]!.toUpperCase()).join("");
}

/**
 * `4:30 PM`, built by hand.
 *
 * `Intl` with `hour12: true` renders `4:30 pm` in lowercase under `en-GB` and
 * `4:30 PM` under `en-US`, and which one you get also moves with the ICU
 * build. Composing it from the already-resolved parts makes the string
 * deterministic, which is what lets a test assert it and what stops a card and
 * its confirmation email disagreeing about capitalisation.
 */
function clockLabel(parts: LocalParts): string {
  const hour = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const suffix = parts.hour < 12 ? "AM" : "PM";
  return `${hour}:${String(parts.minute).padStart(2, "0")} ${suffix}`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type ClassTime = {
  /** `TODAY`, `TOMORROW`, `YESTERDAY`, or `WED 4 MAR` — §4.3's eyebrow. */
  day: string;
  /** `4:30 PM`. */
  time: string;
  /** `IST`, `GST`, `GMT+5:45`. */
  zoneLabel: string;
  /** `TOMORROW · 4:30 PM IST` — the eyebrow, assembled. */
  label: string;
  /** `Wed, 4 Mar 2026, 4:30 PM IST` — for an email or a title attribute. */
  full: string;
  /** Calendar days from `now`, or null when no `now` was given. */
  daysAway: number | null;
  zone: string;
};

/**
 * One class, as the card and the email both say it.
 *
 * `now` is optional and the output is honest about its absence: without a
 * clock there is no way to know whether this class is today, so `day` holds
 * the absolute date instead of guessing. Taking `now` as a parameter rather
 * than reading it here is what lets the countdown, the eyebrow and the digest
 * all agree — three callers reading `Date.now()` independently will disagree
 * across a midnight boundary, and the one that is wrong says TODAY about
 * yesterday.
 */
export function formatClassTime(instant: Instant, timeZone: string, now?: Instant): ClassTime {
  const parts = localParts(instant, timeZone);
  const time = clockLabel(parts);
  const zoneLabel = zoneAbbreviation(instant, timeZone);

  const daysAway = now === undefined ? null : calendarDayGap(now, instant, parts.zone);

  const absolute = `${WEEKDAYS[parts.weekday]!.toUpperCase()} ${parts.day} ${MONTHS[
    parts.month - 1
  ]!.toUpperCase()}`;

  const relative =
    daysAway === 0
      ? "TODAY"
      : daysAway === 1
        ? "TOMORROW"
        : daysAway === -1
          ? "YESTERDAY"
          : absolute;

  const day = daysAway === null ? absolute : relative;

  return {
    day,
    time,
    zoneLabel,
    label: `${day} · ${time} ${zoneLabel}`,
    full: `${WEEKDAYS[parts.weekday]}, ${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}, ${time} ${zoneLabel}`,
    daysAway,
    zone: parts.zone,
  };
}

/**
 * The Monday of the week `instant` falls in, as an ISO date in this zone.
 *
 * Monday, not Sunday: the attendance grid and the week strip are school weeks,
 * and a Sunday-first grid splits a Saturday catch-up class away from the week
 * the family thinks it belongs to.
 */
export function startOfLocalWeek(instant: Instant, timeZone: string): string {
  const parts = localParts(instant, timeZone);
  // Sunday is 0 in JS; shift it to 6 so Monday is the start of the week.
  const sinceMonday = (parts.weekday + 6) % 7;
  const monday = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day) - sinceMonday * MS_PER_DAY,
  );
  // Formatted back out in UTC, not in `timeZone`: at this point the value is a
  // calendar date held as a UTC midnight, and re-reading it in a zone west of
  // UTC would roll it to the previous day.
  return monday.toISOString().slice(0, 10);
}

/** `2026-03-04` plus a whole number of days, staying a calendar date. */
export function addLocalDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!) + days * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
}
