import {
  endOf,
  findConflicts,
  type Conflict,
  type SessionWindow,
  type WeeklySlot,
} from "@/lib/sessions/conflicts";
import {
  blockingHolidays,
  holidayApplies,
  holidayWindows,
  slotWindowOn,
  startOfLocalDay,
  type Holiday,
} from "@/lib/sessions/holidays";
import { inZone, safeZone } from "@/lib/sessions/timezone";

/**
 * When is this tutor actually free?
 *
 * Pure. No Prisma, no `server-only`, no clock — the availability editor, the
 * timetable and the student's self-booking screen all need the same answer, and
 * two of those are client components.
 *
 * ## What this file is, and what it deliberately is not
 *
 * The overlap maths, the zone maths and the holiday maths are already built and
 * tested in `src/lib/sessions/{conflicts,timezone,holidays}.ts`. None of it is
 * re-derived here. This file adds the one rule those three do not have: a tutor
 * states a **weekly grid** ("Tuesday 16:00-18:00") and then **exceptions** to
 * it ("not this Tuesday", "this Saturday only, 09:00-11:00") — and the
 * exceptions win.
 *
 * ## The model, in one paragraph
 *
 * For a given local date: if the tutor wrote any `open` exception for that
 * date, those windows REPLACE the grid for that date; otherwise the grid's
 * slots for that weekday apply. Whatever that leaves is then CUT by the
 * `closed` exceptions and by every holiday that applies to this tutor. Cutting
 * rather than discarding is the part that matters — a tutor who blocks
 * 14:00-16:00 out of a 10:00-18:00 slot should lose two hours, not the day, and
 * not nothing.
 *
 * ## An `open` exception replaces the day even if it resolves to nothing
 *
 * A malformed exception row ("18:00-09:00") therefore blanks the date rather
 * than falling back to the normal grid. That is the safe direction: the cost of
 * blanking is a tutor who takes no bookings that day and can see why
 * (`exceptionProblem` says so); the cost of falling back is a student booking
 * 16:00 on a day the tutor told us they were working 09:00-11:00, and nobody
 * finding out until the class.
 */

export type AvailabilityExceptionKind = "open" | "closed";

/**
 * One day where the weekly grid does not apply.
 *
 * The date is a LOCAL calendar date in the exception's own zone, never an
 * instant — "the 14th" is a different 24 hours in Delhi and in Dubai, and the
 * whole reason `src/lib/sessions/timezone.ts` exists is that this distinction
 * cannot be papered over.
 */
export type AvailabilityException = {
  id: string;
  /** `YYYY-MM-DD`, in `timezone`. */
  date: string;
  kind: AvailabilityExceptionKind;
  /** "09:00". Required for `open`; absent on a `closed` means the whole day. */
  startTime?: string | null;
  endTime?: string | null;
  timezone?: string | null;
  /** Shown to the tutor on the grid: "School holiday". */
  note?: string | null;
};

/**
 * A `TutorAvailabilityException` row as `windowsOn` reads it.
 *
 * One mapper for every reader of the table, so the date and the kind are read
 * one way: `@db.Date` arrives as UTC midnight of the stored day, and a kind
 * the CHECK should have refused reads as `closed`, the direction that refuses
 * a booking rather than taking one on a day the tutor never opened.
 */
export function exceptionFromRow(row: {
  id: string;
  date: Date;
  kind: string;
  startTime: string | null;
  endTime: string | null;
  timezone: string;
  note?: string | null;
}): AvailabilityException {
  return {
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    kind: row.kind === "open" ? "open" : "closed",
    startTime: row.startTime,
    endTime: row.endTime,
    timezone: row.timezone,
    note: row.note ?? null,
  };
}

export type GridSlot = WeeklySlot & { id?: string };

export type AvailabilityInput = {
  tutorId?: string | null;
  /** The tutor's own zone. Used for any slot or exception that does not state one. */
  timezone?: string | null;
  grid: readonly GridSlot[];
  exceptions?: readonly AvailabilityException[];
  /** Platform, tutor and student closures. Only the ones that apply are cut. */
  holidays?: readonly Holiday[];
};

/** A span of real instants the tutor is free. Half-open `[start, end)`. */
export type AvailabilityWindow = {
  start: Date;
  /** Exclusive, the same convention as everywhere in `src/lib/sessions`. */
  end: Date;
  /** The local date this window belongs to, for display. */
  date: string;
  source: "grid" | "exception";
  /** The grid row or exception row this came from, where it had an id. */
  sourceId: string | null;
};

type Span = { start: number; end: number };

const DAY_MS = 86_400_000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const HHMM = /^(\d{1,2}):(\d{2})$/;

function calendarMs(date: string): number | null {
  const match = YMD.exec(date.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
  // Round-tripped, so "2026-02-30" is rejected rather than rolling into March.
  return ymd(ms) === date.trim() ? ms : null;
}

function ymd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 0 = Sunday, matching `Date.getUTCDay()` and `TutorAvailability.dayOfWeek`. */
function weekdayOf(date: string): number | null {
  const ms = calendarMs(date);
  return ms === null ? null : new Date(ms).getUTCDay();
}

function isTime(value: string | null | undefined): value is string {
  if (typeof value !== "string") return false;
  const match = HHMM.exec(value.trim());
  return Boolean(match) && Number(match![1]) <= 23 && Number(match![2]) <= 59;
}

/**
 * Why this exception row will not do what the tutor meant, or null.
 *
 * Returned as a sentence rather than a boolean because the editor has to say
 * what is wrong. An exception that silently does nothing is the worst outcome
 * here: the tutor believes they are off and the calendar believes they are not.
 */
export function exceptionProblem(exception: AvailabilityException): string | null {
  if (calendarMs(exception.date) === null) {
    return `"${exception.date}" is not a real date. Use YYYY-MM-DD.`;
  }
  if (exception.kind !== "open" && exception.kind !== "closed") {
    return `"${exception.kind}" is not a kind of exception.`;
  }

  const hasStart = isTime(exception.startTime);
  const hasEnd = isTime(exception.endTime);

  if (exception.kind === "open" && !(hasStart && hasEnd)) {
    return "An extra-hours exception needs a start and an end time.";
  }
  // A closed exception with neither time is a whole-day closure, which is the
  // common case and not a problem. One time without the other is a half-filled
  // form.
  if (exception.kind === "closed" && !hasStart && !hasEnd) return null;
  if (!hasStart || !hasEnd) return "Give both a start and an end time, or neither.";

  if (exception.startTime!.trim() >= exception.endTime!.trim()) {
    return "The end time must be after the start time.";
  }
  return null;
}

function exceptionSpan(exception: AvailabilityException, fallbackZone: string | null | undefined): Span | null {
  const zone = safeZone(exception.timezone ?? fallbackZone);

  if (!isTime(exception.startTime) || !isTime(exception.endTime)) {
    // A whole-day closure: local midnight to the next local midnight, in the
    // exception's own zone. `startOfLocalDay` is the same helper the holiday
    // code uses, so a tutor's own day off and a platform closure cover exactly
    // the same instants — including on a day the clocks change, when the two
    // midnights are 23 or 25 hours apart.
    const ms = calendarMs(exception.date);
    if (ms === null) return null;
    const start = startOfLocalDay(exception.date, zone);
    const end = startOfLocalDay(ymd(ms + DAY_MS), zone);
    return start && end ? { start: start.getTime(), end: end.getTime() } : null;
  }

  const window = slotWindowOn(
    { startTime: exception.startTime, endTime: exception.endTime, timezone: zone },
    exception.date,
  );
  return window ? { start: window.start.getTime(), end: window.end.getTime() } : null;
}

/** Everything cut out of `base` by `cuts`, as the remaining pieces. */
function subtractSpans(base: readonly Span[], cuts: readonly Span[]): Span[] {
  let out: Span[] = [...base];
  for (const cut of cuts) {
    const next: Span[] = [];
    for (const span of out) {
      // Half-open on both sides: a cut that ends exactly where a span starts
      // removes nothing, which is the same boundary `overlaps` uses.
      if (cut.end <= span.start || cut.start >= span.end) {
        next.push(span);
        continue;
      }
      if (cut.start > span.start) next.push({ start: span.start, end: cut.start });
      if (cut.end < span.end) next.push({ start: cut.end, end: span.end });
    }
    out = next;
  }
  return out;
}

/** Overlapping and TOUCHING spans joined, so containment never fails at a seam. */
function mergeSpans(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Span[] = [];
  for (const span of sorted) {
    const last = out.at(-1);
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      continue;
    }
    out.push({ ...span });
  }
  return out;
}

function holidayCuts(input: AvailabilityInput, studentId?: string | null): Span[] {
  const holidays = input.holidays ?? [];
  const cuts: Span[] = [];
  for (const holiday of holidays) {
    if (!holidayApplies(holiday, { tutorId: input.tutorId, studentId })) continue;
    for (const window of holidayWindows(holiday)) {
      cuts.push({ start: window.start.getTime(), end: window.end.getTime() });
    }
  }
  return cuts;
}

/**
 * The tutor's free windows on one local date.
 *
 * `date` is read in the tutor's own zone. Windows are returned with the row
 * they came from so the editor can say "your Tuesday slot, minus the morning
 * you blocked" rather than showing an unexplained gap.
 */
export function windowsOn(input: AvailabilityInput, date: string): AvailabilityWindow[] {
  const weekday = weekdayOf(date);
  if (weekday === null) return [];

  const zone = safeZone(input.timezone);
  const exceptions = (input.exceptions ?? []).filter((e) => e.date.trim() === date.trim());
  const opens = exceptions.filter((e) => e.kind === "open");

  type Piece = { span: Span; source: "grid" | "exception"; sourceId: string | null };
  const base: Piece[] = [];

  if (opens.length > 0) {
    // The override. Present-but-unresolvable still replaces the grid — see the
    // header: blanking the day is the safe direction.
    for (const exception of opens) {
      const span = exceptionSpan(exception, zone);
      if (span) base.push({ span, source: "exception", sourceId: exception.id });
    }
  } else {
    for (const slot of input.grid) {
      if (slot.isActive === false) continue;
      if (slot.dayOfWeek !== weekday) continue;
      const window = slotWindowOn({ ...slot, timezone: slot.timezone ?? zone }, date);
      // Null here is the hour a spring-forward skips. The slot does not exist
      // that week, which is correct — nobody can teach at a time that did not
      // happen.
      if (!window) continue;
      if (slot.effectiveFrom && window.start < slot.effectiveFrom) continue;
      if (slot.effectiveTo && window.end > slot.effectiveTo) continue;
      base.push({
        span: { start: window.start.getTime(), end: window.end.getTime() },
        source: "grid",
        sourceId: slot.id ?? null,
      });
    }
  }

  const cuts: Span[] = [
    ...exceptions
      .filter((e) => e.kind === "closed")
      .map((e) => exceptionSpan(e, zone))
      .filter((span): span is Span => span !== null),
    ...holidayCuts(input),
  ];

  const out: AvailabilityWindow[] = [];
  for (const piece of base) {
    for (const span of subtractSpans([piece.span], cuts)) {
      if (span.end <= span.start) continue;
      out.push({
        start: new Date(span.start),
        end: new Date(span.end),
        date,
        source: piece.source,
        sourceId: piece.sourceId,
      });
    }
  }

  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * Free spans around a date, merged across its neighbours.
 *
 * The neighbours are included because a class is placed by its UTC instant and
 * "which local date is that" depends on the tutor's zone: a 23:45 IST start is
 * the previous day in UTC. Merging also joins a grid slot to an adjacent
 * `open` exception, so a tutor who extends their Tuesday by an hour does not
 * find the boundary unbookable.
 */
function freeSpansAround(input: AvailabilityInput, date: string): Span[] {
  const ms = calendarMs(date);
  if (ms === null) return [];
  return mergeSpans(
    [-DAY_MS, 0, DAY_MS].flatMap((shift) =>
      windowsOn(input, ymd(ms + shift)).map((window) => ({
        start: window.start.getTime(),
        end: window.end.getTime(),
      })),
    ),
  );
}

/** Is this whole class inside the tutor's declared availability? */
export function coveredByAvailability(candidate: SessionWindow, input: AvailabilityInput): boolean {
  const start = candidate.scheduledAt.getTime();
  const end = endOf(candidate).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;

  const date = inZone(candidate.scheduledAt, input.timezone).date;
  return freeSpansAround(input, date).some((span) => span.start <= start && end <= span.end);
}

export type BookingProblem = {
  code: "invalid" | "outside-availability" | "tutor-busy" | "student-busy" | "holiday";
  /** A sentence for the tutor or the booking student, not a code to translate. */
  message: string;
  conflict?: Conflict;
  holiday?: Holiday;
};

export type BookingDecision = {
  ok: boolean;
  problems: BookingProblem[];
};

/**
 * Can this class be booked?
 *
 * Returns EVERY reason it cannot, not the first. A tutor rearranging a week
 * needs to see the clash and the holiday at once; reporting one, having it
 * fixed and then reporting the next is how a five-minute job becomes twenty —
 * the same reasoning `findConflicts` already follows, extended to the other
 * kinds of refusal.
 *
 * Back-to-back is allowed, because `overlaps` is half-open. A buffer is what
 * turns back-to-back into a clash, and it is a parameter precisely because the
 * right answer differs for an online class and a class across a city.
 */
export function checkBooking(
  candidate: SessionWindow,
  input: AvailabilityInput,
  options: { booked?: readonly SessionWindow[]; bufferMinutes?: number } = {},
): BookingDecision {
  const problems: BookingProblem[] = [];

  const start = candidate.scheduledAt.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(candidate.durationMinutes) || candidate.durationMinutes <= 0) {
    return {
      ok: false,
      problems: [{ code: "invalid", message: "A class needs a real start time and a length." }],
    };
  }

  // The tutor is the one whose grid this is, so a candidate that does not name
  // one is assumed to be theirs. Without this, `findConflicts` would compare a
  // blank tutorId and report no clashes at all.
  const subject: SessionWindow = { ...candidate, tutorId: candidate.tutorId ?? input.tutorId ?? undefined };

  const holidays = blockingHolidays(
    { start: subject.scheduledAt, end: endOf(subject), tutorId: subject.tutorId, studentId: subject.studentId },
    input.holidays ?? [],
  );
  for (const holiday of holidays) {
    problems.push({
      code: "holiday",
      message: `${holiday.name} covers this time.`,
      holiday,
    });
  }

  // A holiday already explains the gap, so the generic sentence is suppressed —
  // "you are not available then" next to "Republic Day covers this time" reads
  // as two separate faults.
  if (!coveredByAvailability(subject, input) && holidays.length === 0) {
    problems.push({
      code: "outside-availability",
      message: "That time is outside the hours you are available.",
    });
  }

  for (const conflict of findConflicts(subject, options.booked ?? [], {
    bufferMinutes: options.bufferMinutes,
  })) {
    problems.push({
      code: conflict.who === "tutor" ? "tutor-busy" : "student-busy",
      message: conflict.reason,
      conflict,
    });
  }

  return { ok: problems.length === 0, problems };
}
