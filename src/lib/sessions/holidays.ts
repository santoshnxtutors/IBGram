/**
 * Days nobody teaches.
 *
 * Pure. No Prisma, no `server-only` — the admin timetable renders holidays and
 * so will the tutor's and student's own calendars, and two of those are client
 * components.
 *
 * ## A holiday is WHOSE?
 *
 * Three different facts with three different consequences, and collapsing them
 * into one "blocked day" table is how a tutor's dentist appointment closes the
 * business:
 *
 *   - **platform** — IB Gram is shut. Nobody teaches anybody. Every tutor's
 *     slot and every class is unavailable.
 *   - **tutor** — one tutor is away. Their slots and their classes are
 *     unavailable; every other tutor carries on, and this family can still be
 *     taught by someone else.
 *   - **student** — one family is away. That student's classes are
 *     unavailable; the tutor's slot is NOT, because they are free to teach
 *     somebody else in it.
 *
 * So the scope decides who is affected, which is `holidayApplies`, and that is
 * the whole reason the three are one model with a discriminator rather than one
 * flag on `TutorAvailability`. A tutor's leave expressed as `effectiveTo` on a
 * slot cannot say "away for one week and back after", cannot express a
 * platform closure at all, and cannot express a student's absence anywhere.
 *
 * ## A holiday is a DATE, not an instant
 *
 * This is the load-bearing part. "26 January" in Delhi and "26 January" in
 * Dubai are different 24 hours — they overlap by 22½ of them and differ at both
 * ends — and this business teaches Gulf students from Indian tutors, so the two
 * readings are routinely both in play for the same class.
 *
 * Hence `startDate`/`endDate` are `YYYY-MM-DD` STRINGS plus an explicit
 * `timezone`, never a timestamp. A `DateTime` column would force a zone
 * decision at write time and then hide it: Postgres hands a `DATE` back as
 * midnight UTC, which is 05:30 in Delhi and 04:00 in Dubai, so "the 26th" would
 * silently mean the wrong 24 hours for everybody who is not on UTC.
 *
 * The conversion to instants happens here, once, through `fromZone` and
 * `inZone` from `./timezone` — which already know the tz database, including
 * the transitions. Nothing in this file writes an offset down.
 *
 * ## What is NOT here, and why
 *
 * **Recurring annual holidays are out of scope.** "26 January every year"
 * sounds like one cheap column and is not: a recurrence needs an expansion
 * horizon, an exception list for the year it moves, and — for half the holidays
 * this business actually observes — a calendar nobody can compute. Eid's
 * Gregorian date is announced by moon sighting a few weeks beforehand, so it is
 * not derivable in advance at any price. One row per year, typed by an operator
 * who knows the date, is one INSERT and is always right.
 *
 * **Half-days are in scope**, because the alternative is worse than the
 * feature. A tutor away on Tuesday morning, recorded as a whole-day holiday,
 * marks their Tuesday afternoon classes unavailable too — and an operator then
 * reads a conflict against a lesson that is going ahead perfectly well. It
 * costs one optional `startTime`/`endTime` pair and one extra comparison.
 */

import { endOf, holdsItsSlot, type SessionWindow } from "./conflicts";
import { fromZone, inZone, isValidTimeZone, safeZone } from "./timezone";

export const HOLIDAY_SCOPES = ["platform", "tutor", "student"] as const;

export type HolidayScope = (typeof HOLIDAY_SCOPES)[number];

export const HOLIDAY_SCOPE_LABELS: Record<HolidayScope, string> = {
  platform: "IB Gram closed",
  tutor: "Tutor on leave",
  student: "Family away",
};

export function isHolidayScope(value: unknown): value is HolidayScope {
  return typeof value === "string" && (HOLIDAY_SCOPES as readonly string[]).includes(value);
}

export type Holiday = {
  id: string;
  scope: HolidayScope;
  /** Set on a `tutor` holiday, null otherwise. */
  tutorId?: string | null;
  /** Set on a `student` holiday, null otherwise. */
  studentId?: string | null;
  /** What it is, as somebody reading the calendar would say it. */
  name: string;
  /** `YYYY-MM-DD`, inclusive, read in `timezone`. */
  startDate: string;
  /** `YYYY-MM-DD`, inclusive. Same as `startDate` for a single day. */
  endDate: string;
  /** The zone the two dates are a date IN. Never assumed. */
  timezone: string;
  /** `HH:MM` in `timezone`. Null on BOTH means the whole of each day. */
  startTime?: string | null;
  endTime?: string | null;
  /** A lifted holiday is kept and ignored, never deleted. */
  isActive?: boolean;
};

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The longest range an operator can plausibly mean.
 *
 * A year plus slack, so "shut for the whole of next academic year" is
 * expressible and a mistyped `2126-01-01` is not. Without a cap, one typo
 * expands to thirty-six thousand day windows and the page that renders them
 * stops responding.
 */
export const MAX_HOLIDAY_DAYS = 370;

/**
 * `YYYY-MM-DD` as a UTC-midnight millisecond count, or null.
 *
 * Validated by round-trip rather than by the regex alone: `Date.UTC` cheerfully
 * rolls `2026-02-30` over to March 2nd, so a holiday on a date that does not
 * exist would silently land a day or two away from where it was typed.
 */
function calendarMs(date: string): number | null {
  const match = YMD.exec(date);
  if (!match) return null;
  const [, year, month, day] = match;
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const back = new Date(ms);
  if (back.getUTCMonth() !== Number(month) - 1 || back.getUTCDate() !== Number(day)) return null;
  return ms;
}

function ymd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Minutes since local midnight, or null.
 *
 * A six-line copy of the private helper in `./conflicts.ts`. Exporting that one
 * would have been tidier and this module does not own that file; duplicating
 * the parse is the smaller change, and both reject the same strings.
 */
function minutesOf(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Why this holiday cannot be saved, as a sentence — or null when it can.
 *
 * Same shape as `policyProblem` in `./cancellation.ts`: one function the form,
 * the action and the tests all read, so a holiday that renders is a holiday
 * that would have saved.
 */
export function holidayProblem(holiday: Holiday): string | null {
  if (!isHolidayScope(holiday.scope)) {
    return "Say whose holiday this is: IB Gram's, a tutor's, or a family's.";
  }

  const tutorId = holiday.tutorId?.trim() ?? "";
  const studentId = holiday.studentId?.trim() ?? "";

  if (holiday.scope === "tutor" && !tutorId) {
    return "A tutor's leave needs a tutor — pick whose it is.";
  }
  if (holiday.scope === "student" && !studentId) {
    return "A family's absence needs a student — pick who is away.";
  }
  /**
   * A platform closure belongs to nobody in particular.
   *
   * Refused rather than ignored: a row with `scope: "platform"` and a tutor id
   * reads as "this tutor is away" to anyone scanning the table, while
   * `holidayApplies` would shut the whole business. The two readings disagree,
   * so the row must not exist.
   */
  if (holiday.scope === "platform" && (tutorId || studentId)) {
    return "A closure applies to everybody, so it cannot also name a tutor or a student.";
  }

  if (!holiday.name?.trim()) {
    return "Give the holiday a name — somebody reading the calendar needs to know what it is.";
  }

  if (!isValidTimeZone(holiday.timezone)) {
    return `"${holiday.timezone}" is not a timezone this runtime knows, and a date means a different 24 hours in each one. Use a name like Asia/Kolkata or Asia/Dubai.`;
  }

  const from = calendarMs(holiday.startDate);
  if (from === null) return "Give the first day as a real date, YYYY-MM-DD.";
  const to = calendarMs(holiday.endDate);
  if (to === null) return "Give the last day as a real date, YYYY-MM-DD.";

  if (to < from) return "A holiday cannot end before it starts.";

  const days = Math.round((to - from) / 86_400_000) + 1;
  if (days > MAX_HOLIDAY_DAYS) {
    return `That is ${days} days. A holiday runs for at most ${MAX_HOLIDAY_DAYS} — check the year on the last day.`;
  }

  const hasStart = Boolean(holiday.startTime?.trim());
  const hasEnd = Boolean(holiday.endTime?.trim());
  if (hasStart !== hasEnd) {
    return "A half-day needs both a start and an end time. Leave both empty to block the whole day.";
  }
  if (hasStart) {
    const start = minutesOf(holiday.startTime!);
    const end = minutesOf(holiday.endTime!);
    if (start === null || end === null) return "Give the hours as HH:MM on a 24-hour clock.";
    if (end <= start) return "A half-day has to end after it starts.";
  }

  return null;
}

/** Every `YYYY-MM-DD` the holiday spans, inclusive of both ends. */
export function holidayDates(holiday: Holiday): string[] {
  const from = calendarMs(holiday.startDate);
  const to = calendarMs(holiday.endDate);
  if (from === null || to === null || to < from) return [];

  const days = Math.round((to - from) / 86_400_000) + 1;
  if (days > MAX_HOLIDAY_DAYS) return [];

  return Array.from({ length: days }, (_, index) => ymd(from + index * 86_400_000));
}

/**
 * The instant a local calendar day BEGINS in `zone`.
 *
 * Not `Date.parse(date + "T00:00:00Z")`, which is midnight UTC and therefore
 * 05:30 on the 26th in Delhi — so a Delhi holiday would start five and a half
 * hours late and end five and a half hours late, clipping the last evening
 * class of the holiday back into working time.
 *
 * Two awkward cases, both real and both handled rather than assumed away:
 *
 *   - **Midnight does not always exist.** A handful of zones have moved their
 *     clocks forward AT 00:00, which skips it. So the first existing hour is
 *     probed instead of trusted.
 *   - **Midnight sometimes happens twice.** When clocks go back across it, the
 *     local date has two 00:00s, and `fromZone` documents that it resolves to
 *     the LATER one. Taking it would leave the first hour of the holiday
 *     outside the holiday. So the search steps backwards while the instant is
 *     still on the same local date.
 *
 * ponytail: the backwards walk is in 15-minute steps, capped at two hours,
 * which covers every transition in the modern tz database. Pre-1950 local mean
 * times are off minute-granularity and would need a finer step; no holiday is
 * being recorded for 1942.
 */
export function startOfLocalDay(date: string, zone: string): Date | null {
  /**
   * The zone the caller asked for — which this function used to ignore.
   *
   * It read `const tz = "UTC"`, so every holiday began at midnight UTC no
   * matter whose holiday it was. For a Delhi tutor that is 05:30 local: the
   * first five and a half hours of 26 January were not covered, and the last
   * five and a half hours of the 25th were. A Dubai student got a different
   * wrong answer again.
   *
   * The whole reason this function exists is that **a holiday is a date, not
   * an instant** — "26 January" in Delhi is a different 24 hours from
   * "26 January" in Dubai — and hardcoding UTC threw away exactly the
   * distinction it was written to preserve. `safeZone` falls back to the
   * platform default for an unrecognised zone rather than throwing, because a
   * bad zone string should not take a timetable down.
   */
  const tz = safeZone(zone);
  if (calendarMs(date) === null) return null;

  let first: Date | null = null;
  for (const time of ["00:00", "01:00", "02:00", "03:00"]) {
    first = fromZone({ date, time }, tz);
    if (first) break;
  }
  if (!first) return null;

  let earliest = first;
  for (let step = 0; step < 8; step += 1) {
    const earlier = new Date(earliest.getTime() - 15 * 60_000);
    if (inZone(earlier, tz).date !== date) break;
    earliest = earlier;
  }
  return earliest;
}

/** A span of real instants a holiday blocks. Half-open: `[start, end)`. */
export type HolidayWindow = {
  start: Date;
  /** Exclusive. */
  end: Date;
  /** The local date this window belongs to, for display. */
  date: string;
};

/**
 * The holiday, as instants.
 *
 * A whole-day holiday collapses to ONE window — from the first day's local
 * midnight to the last day's local midnight-after — because the days in between
 * are contiguous and a per-day list of them would be thirty objects saying one
 * thing. A half-day cannot collapse: it is a window that repeats on each day,
 * with the working hours in between left open.
 *
 * Returns nothing at all for an invalid or lifted holiday, so a bad row can
 * never block a class. Failing open is the right direction here: the cost is a
 * holiday that does not show, which an operator sees; the cost of failing
 * closed is a tutor's whole term quietly reading as unavailable.
 */
export function holidayWindows(holiday: Holiday): HolidayWindow[] {
  if (holiday.isActive === false) return [];
  if (holidayProblem(holiday)) return [];

  const tz = safeZone(holiday.timezone);
  const dates = holidayDates(holiday);
  if (dates.length === 0) return [];

  if (!holiday.startTime?.trim() || !holiday.endTime?.trim()) {
    const start = startOfLocalDay(dates[0]!, tz);
    // The morning AFTER the last day: the holiday includes all of its last
    // date, and an exclusive end on that date's own midnight would exclude it.
    const end = startOfLocalDay(ymd(calendarMs(dates.at(-1)!)! + 86_400_000), tz);
    if (!start || !end) return [];
    return [{ start, end, date: dates[0]! }];
  }

  const out: HolidayWindow[] = [];
  for (const date of dates) {
    const start = fromZone({ date, time: holiday.startTime }, tz);
    const end = fromZone({ date, time: holiday.endTime }, tz);
    // One day of a range can fall in the hour a zone's clocks skip. That day is
    // dropped and the rest of the range still applies, which is better than
    // discarding a month's closure over one spring Sunday.
    if (!start || !end || end <= start) continue;
    out.push({ start, end, date });
  }
  return out;
}

/** Something that occupies real time and belongs to somebody. */
export type Occupied = {
  start: Date;
  /** Exclusive, as everywhere else in this folder. */
  end: Date;
  tutorId?: string | null;
  studentId?: string | null;
};

/**
 * Does this holiday affect this tutor / student at all?
 *
 * The three scopes, and the only place the difference between them lives. Note
 * what is absent: a `student` holiday does not apply to a target with no
 * student, which is how a family's absence leaves the tutor's SLOT bookable
 * while making their CLASS with that family unavailable.
 */
export function holidayApplies(
  holiday: Holiday,
  to: { tutorId?: string | null; studentId?: string | null },
): boolean {
  switch (holiday.scope) {
    case "platform":
      return true;
    case "tutor":
      return Boolean(holiday.tutorId) && holiday.tutorId === to.tutorId;
    case "student":
      return Boolean(holiday.studentId) && holiday.studentId === to.studentId;
    default:
      return false;
  }
}

/**
 * Does any of these windows cover `[start, end)`?
 *
 * Half-open on both sides, the same convention as `overlaps` in
 * `./conflicts.ts`. It is written here rather than borrowed from there because
 * a holiday window is not a session, and wrapping one in a fake `SessionWindow`
 * to reuse a single comparison would be more code, not less.
 *
 * The consequence is worth stating plainly: a class that ENDS exactly when a
 * holiday begins is not in the holiday, and one that STARTS exactly when a
 * holiday ends is not either. A 16:00-17:00 lesson on the last afternoon before
 * a closure beginning at 17:00 goes ahead.
 */
function anyWindowCovers(windows: readonly HolidayWindow[], start: number, end: number): boolean {
  return windows.some((window) => start < window.end.getTime() && window.start.getTime() < end);
}

function spanOf(target: Occupied): { start: number; end: number } | null {
  const start = target.start.getTime();
  const end = target.end.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

/**
 * Every holiday that makes this span unavailable.
 *
 * ponytail: windows are expanded once per holiday per call, which is fine for
 * the handful a week ever holds. `sessionsInHoliday` takes the other shape —
 * many classes, one holiday — and expands once for all of them, because there
 * the naive version is a half-day year expanded two hundred times.
 */
export function blockingHolidays(target: Occupied, holidays: readonly Holiday[]): Holiday[] {
  const span = spanOf(target);
  if (!span) return [];

  return holidays.filter(
    (holiday) =>
      holidayApplies(holiday, target) &&
      anyWindowCovers(holidayWindows(holiday), span.start, span.end),
  );
}

/** Every holiday sitting on top of one booked class. */
export function holidaysBlockingSession(
  session: SessionWindow,
  holidays: readonly Holiday[],
): Holiday[] {
  return blockingHolidays(
    {
      start: session.scheduledAt,
      end: endOf(session),
      tutorId: session.tutorId,
      studentId: session.studentId,
    },
    holidays,
  );
}

/**
 * The classes already booked inside a holiday.
 *
 * This is the answer to "what happens to a lesson somebody has already paid
 * for when a closure is declared over it", and the answer is deliberately NOT
 * "cancel it". Cancelling runs the fee policy in `./cancellation.ts`, which
 * decides whether a family is charged, whether a prepaid session is burned and
 * what gets posted to the ledger — money consequences that belong to a human
 * with a reason, not to a side effect of saving a date. So the clash is
 * surfaced, with a link to each class, and an operator cancels or reschedules
 * each one on its own terms.
 *
 * Cancelled and rescheduled classes are skipped via `holdsItsSlot`: a lesson
 * that already released its time is not a conflict with anything.
 */
export function sessionsInHoliday<T extends SessionWindow>(
  holiday: Holiday,
  sessions: readonly T[],
): T[] {
  // Expanded ONCE, not once per class. A half-day holiday running a term is
  // ninety windows, and re-expanding them for each of two hundred classes is
  // eighteen thousand timezone conversions on the path that saves a form.
  const windows = holidayWindows(holiday);
  if (windows.length === 0) return [];

  return sessions.filter((session) => {
    if (!holdsItsSlot(session)) return false;
    if (!holidayApplies(holiday, session)) return false;
    const span = spanOf({ start: session.scheduledAt, end: endOf(session) });
    return span !== null && anyWindowCovers(windows, span.start, span.end);
  });
}

/**
 * The real instants a weekly availability slot occupies on one local date.
 *
 * `TutorAvailability` says "Wednesday 16:00-18:00 in Asia/Kolkata", which is a
 * recurrence, not a time. To ask whether a holiday covers it we need the one
 * Wednesday in question, in the slot's own zone — the same reading `slotCovers`
 * uses, so the grid and the holiday cannot disagree about which day a slot is
 * on.
 */
export function slotWindowOn(
  slot: {
    startTime: string;
    endTime: string;
    timezone?: string | null;
    tutorId?: string | null;
  },
  date: string,
): Occupied | null {
  const tz = safeZone(slot.timezone);
  const start = fromZone({ date, time: slot.startTime }, tz);
  const end = fromZone({ date, time: slot.endTime }, tz);
  if (!start || !end || end.getTime() <= start.getTime()) return null;
  return { start, end, tutorId: slot.tutorId ?? null };
}

/**
 * Which holidays close a weekly slot during one given week?
 *
 * `TutorAvailability` is a recurrence — "Wednesday 16:00-18:00 in
 * Asia/Kolkata" — and a holiday is a date. Answering "is this slot available"
 * therefore needs the one Wednesday in question, which is what this resolves.
 *
 * `weekStartDate` is the MONDAY's local `YYYY-MM-DD` in the slot's own zone,
 * which is the reading `weekStartIn` in `admin/_lib/sessions.ts` already
 * produces for the grid. Taking the date rather than an instant is what keeps
 * the two from disagreeing: a Monday-in-Delhi and a Monday-in-UTC are
 * different days for any slot after 18:30 IST.
 *
 * `dayOfWeek` is 0 = Sunday, matching `Date.getUTCDay()` and the column. On a
 * Monday-first grid Sunday is the LAST day of the week, not the first — the
 * off-by-six that would otherwise read every Sunday slot against the previous
 * Monday and mark the wrong day closed.
 */
export function holidaysBlockingSlot(
  slot: {
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    timezone?: string | null;
    tutorId?: string | null;
    isActive?: boolean;
  },
  weekStartDate: string,
  holidays: readonly Holiday[],
): Holiday[] {
  // A retired slot is not available in the first place, so a holiday on top of
  // it is not a fact worth reporting.
  if (slot.isActive === false) return [];
  if (!Number.isInteger(slot.dayOfWeek) || slot.dayOfWeek < 0 || slot.dayOfWeek > 6) return [];

  const monday = calendarMs(weekStartDate);
  if (monday === null) return [];

  const offset = slot.dayOfWeek === 0 ? 6 : slot.dayOfWeek - 1;
  const window = slotWindowOn(slot, ymd(monday + offset * 86_400_000));
  if (!window) return [];

  return blockingHolidays(window, holidays);
}

/**
 * How a holiday reads on a row: "IB Gram closed — Republic Day (26 Jan, Asia/Kolkata)".
 *
 * One function so the slot row, the clash list and the action's confirmation
 * message say the same thing. The zone is always printed: without it "26 Jan"
 * is the ambiguity this whole module exists to remove.
 */
export function describeHoliday(holiday: Holiday): string {
  const span =
    holiday.startDate === holiday.endDate
      ? holiday.startDate
      : `${holiday.startDate} → ${holiday.endDate}`;
  const hours =
    holiday.startTime?.trim() && holiday.endTime?.trim()
      ? ` ${holiday.startTime}–${holiday.endTime}`
      : "";
  const scope = isHolidayScope(holiday.scope) ? HOLIDAY_SCOPE_LABELS[holiday.scope] : holiday.scope;
  return `${scope} — ${holiday.name} (${span}${hours}, ${holiday.timezone})`;
}

/**
 * The row's natural key, so the database refuses a double submit.
 *
 * ## Why a column and not `@@unique([scope, tutorId, studentId, startDate, endDate])`
 *
 * Because Postgres treats NULLs in a unique index as distinct, and a platform
 * closure has NULL in both id columns. That composite index would guard a
 * tutor's leave and a family's absence and quietly let the business be closed
 * twice over for the same week — which is exactly the shape of bug that looks
 * tested because two of the three cases pass.
 *
 * Collapsing the nulls into `""` here makes the key non-null for all three
 * scopes, so one `@unique` is a real constraint. The guard is therefore in the
 * database, under the row lock, and not in an `if` two concurrent submits can
 * both pass.
 */
export function holidayKey(holiday: Holiday): string {
  return [
    holiday.scope,
    holiday.tutorId?.trim() ?? "",
    holiday.studentId?.trim() ?? "",
    holiday.startDate,
    holiday.endDate,
    holiday.startTime?.trim() ?? "",
    holiday.endTime?.trim() ?? "",
  ].join("|");
}
