/**
 * The "this week" strip and the progress block on student Home (S1, §4.5).
 *
 * Pure. No Prisma, no `server-only`, no clock of its own — same three reasons
 * as `home.ts`, plus one that is specific to this file: the weekly digest
 * email has to render the same seven days for a parent in Dubai from a cron
 * job running in UTC, and a function that reads `Date.now()` or the process
 * zone cannot do that.
 *
 * ## Why the inputs are structural shapes and not Prisma types
 *
 * `StudentPackage` in `src/lib/student/payments.ts` is assignable to
 * `PackageLike` below, and a `TeachingSession` row is assignable to
 * `WeekClassInput`. Declaring the minimum each function reads, rather than
 * importing the row type, keeps this module importable from a client
 * component — `payments.ts` starts with `import "server-only"` and pulling its
 * types in would eventually pull its loader in with them.
 *
 * ## Why nothing here returns a number it cannot justify
 *
 * `attendanceRate` returns null rather than 0, and `sessionsRemaining` returns
 * null rather than `{ remaining: 0 }`, when there is nothing recorded. "0%"
 * and "no data" render identically and mean opposite things, and the one a
 * parent acts on is the wrong one. `attainmentBands` goes further and omits
 * the subject entirely.
 */

import { DEFAULT_TIMEZONE, inZone, safeZone } from "@/lib/sessions/timezone";

/* -------------------------------------------------------------------- zone */

/**
 * The zone to use when the caller has not been told the student's.
 *
 * §8 forbids hardcoding IST: overseas students are a live segment, so the
 * fallback is the viewer's OWN zone and `Asia/Kolkata` only when the runtime
 * will not say. On the server `resolvedOptions()` reports the server's zone,
 * which is why every page is still expected to pass the student's stored zone
 * explicitly — this is the last resort, not the plan.
 *
 * It lives here rather than in `src/lib/sessions/timezone.ts` because that
 * file belongs to another phase and duplicating four lines in
 * `notifications.ts` would be worse than importing them from a sibling.
 */
export function viewerZone(): string {
  try {
    return safeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/* ------------------------------------------------------------ civil dates */

const DAY_MS = 86_400_000;
const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Noon UTC on a civil date, as ms.
 *
 * Noon, not midnight: midnight UTC plus a day is still exact, but noon leaves
 * twelve hours of slack on both sides, so this stays correct even if a future
 * caller rounds it or a zone offset is ever applied to it by mistake.
 */
function civilNoonUtc(date: string): number | null {
  const parts = CIVIL_DATE.exec(date);
  if (!parts) return null;

  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const at = Date.UTC(year, month - 1, day, 12);

  // Date.UTC rolls 2026-02-30 forward to 2026-03-02 rather than rejecting it.
  // A date that does not survive the round trip was never a real date.
  const back = new Date(at);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) {
    return null;
  }
  return at;
}

function utcCivilDate(at: number): string {
  const d = new Date(at);
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${d.getUTCFullYear()}-${month}-${day}`;
}

/**
 * The civil date `days` calendar days after `date`, or null if `date` is not a
 * civil date.
 *
 * This is the DST-safe version of the thing the strip must never do. Adding
 * 86,400,000ms to an *instant* in a zone that observes DST lands on the wrong
 * calendar date twice a year — the day the clocks go forward has 23 hours, so
 * "tomorrow at the same instant" is still today. Adding it to noon UTC is
 * exact, because UTC has no transitions, and the result is read back as a
 * civil date rather than as a time.
 */
export function addCivilDays(date: string, days: number): string | null {
  const base = civilNoonUtc(date);
  if (base === null || !Number.isInteger(days)) return null;
  return utcCivilDate(base + days * DAY_MS);
}

const toMs = (value: Date | string | number): number => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
};

/**
 * Whole calendar days from `now` to `at` in `timeZone`: 0 today, 1 tomorrow,
 * -1 yesterday. Counted on civil dates, never by dividing milliseconds, for
 * the DST reason `addCivilDays` gives. NaN when either instant will not parse.
 */
export function civilDayGap(at: Date | string | number, now: Date | string | number, timeZone: string): number {
  const atMs = toMs(at);
  const nowMs = toMs(now);
  if (!Number.isFinite(atMs) || !Number.isFinite(nowMs)) return NaN;
  const zone = safeZone(timeZone);
  const day = civilNoonUtc(inZone(new Date(atMs), zone).date);
  const today = civilNoonUtc(inZone(new Date(nowMs), zone).date);
  return day === null || today === null ? NaN : Math.round((day - today) / DAY_MS);
}

/* --------------------------------------------------------------- the strip */

/**
 * §4.5: azure in progress, orange needs you, green settled, danger cancelled.
 *
 * `muted` is the fifth, and it is the honest one: a status this module has
 * never heard of gets a neutral dot rather than being guessed into one of the
 * four. A cancelled class shown azure is a student turning up to nothing.
 */
export type ClassTone = "progress" | "attention" | "settled" | "danger" | "muted";

const TONES: Record<string, ClassTone> = {
  scheduled: "progress",
  completed: "settled",
  cancelled: "danger",
  // Not danger: the student missed it, and what it needs is a reschedule or a
  // billing correction — which is §4.5's "needs you", not a dead row.
  no_show: "attention",
  // The replacement session carries the real time; this row is history that
  // still has to be visible, or the move reads as a gap.
  rescheduled: "attention",
};

export function classTone(status: string | null | undefined): ClassTone {
  if (!status) return "muted";
  return TONES[status.trim().toLowerCase()] ?? "muted";
}

/** The minimum of a `TeachingSession` row this module reads. */
export type WeekClassInput = {
  id: string;
  subject?: string | null;
  /** A UTC instant. `TeachingSession.scheduledAt` as a Date, ISO string or ms. */
  scheduledAt: Date | string | number;
  /** `TeachingSession.status`. */
  status?: string | null;
  tutorName?: string | null;
};

export type WeekClass = {
  id: string;
  subject: string;
  /** 16:30 in the viewer's zone. */
  time: string;
  status: string;
  tone: ClassTone;
  tutorName: string | null;
  /** The instant, ms. Exposed so a caller can sort or compare without reparsing. */
  at: number;
};

export type WeekDay = {
  /** 2026-03-04, in the viewer's zone. */
  date: string;
  /** "M" — the one-letter strip label. */
  letter: string;
  /** "Wed" */
  weekday: string;
  dayOfMonth: number;
  isToday: boolean;
  /** Earliest first. */
  classes: WeekClass[];
  /** Homework due on this day (W1). */
  due: number;
};

export const WEEK_DAYS = 7;

const letterOf = (civilNoon: number): { letter: string; weekday: string } => ({
  // Formatted in UTC against the civil date's own noon, so the label can never
  // disagree with the `date` field beside it. `en-GB` narrow gives M T W T F S S.
  letter: new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "narrow" }).format(civilNoon),
  weekday: new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" }).format(civilNoon),
});

/**
 * Seven days starting today in the viewer's zone, each with the classes that
 * start on it.
 *
 * Always seven entries: the strip is structure, not data, and a week with two
 * classes in it still has seven days. A class whose `scheduledAt` will not
 * parse is dropped rather than bucketed, because `inZone` throws a RangeError
 * on an invalid Date and a timetable that throws is a blank page.
 *
 * Throws on a non-finite `now`. That is a caller bug — `Date.now()` is always
 * finite — and the alternative is a strip that silently starts in 1970.
 */
export function weekStrip(
  classes: readonly WeekClassInput[],
  now: number | Date,
  timeZone: string = viewerZone(),
  /** Homework due dates (W1), bucketed into days the same way as the classes. */
  due: readonly (Date | string | number | null)[] = [],
): WeekDay[] {
  const nowMs = toMs(now);
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("weekStrip: `now` must be a finite instant");
  }

  const zone = safeZone(timeZone);
  const today = inZone(new Date(nowMs), zone).date;

  const byDate = new Map<string, WeekClass[]>();
  for (const row of classes) {
    const at = toMs(row.scheduledAt);
    if (!Number.isFinite(at)) continue;

    const local = inZone(new Date(at), zone);
    const bucket = byDate.get(local.date) ?? [];
    bucket.push({
      id: row.id,
      subject: row.subject?.trim() || "Class",
      time: local.time,
      status: row.status?.trim().toLowerCase() ?? "",
      tone: classTone(row.status),
      tutorName: row.tutorName?.trim() || null,
      at,
    });
    byDate.set(local.date, bucket);
  }

  const dueByDate = new Map<string, number>();
  for (const value of due) {
    const at = value === null ? NaN : toMs(value);
    if (!Number.isFinite(at)) continue;
    const date = inZone(new Date(at), zone).date;
    dueByDate.set(date, (dueByDate.get(date) ?? 0) + 1);
  }

  const days: WeekDay[] = [];
  for (let offset = 0; offset < WEEK_DAYS; offset += 1) {
    const date = addCivilDays(today, offset);
    // `today` came from `inZone`, so it is always a civil date and this cannot
    // be null in practice; the guard is here so a future caller passing a
    // start date cannot produce six days and a crash.
    if (date === null) continue;

    const noon = civilNoonUtc(date) ?? 0;
    const { letter, weekday } = letterOf(noon);
    days.push({
      date,
      letter,
      weekday,
      dayOfMonth: new Date(noon).getUTCDate(),
      isToday: offset === 0,
      classes: (byDate.get(date) ?? []).sort((a, b) => a.at - b.at),
      due: dueByDate.get(date) ?? 0,
    });
  }
  return days;
}

/**
 * The strip's own totals: classes (a cancelled one, and the old row of a moved
 * one, are not classes you will have) and homework due. Home's "this week"
 * chip reads the same figure, so the two cannot disagree.
 */
export function weekCounts(days: readonly WeekDay[]): { classes: number; due: number } {
  let classes = 0;
  let due = 0;
  for (const day of days) {
    classes += day.classes.filter((row) => row.status !== "cancelled" && row.status !== "rescheduled").length;
    due += day.due;
  }
  return { classes, due };
}

/* ------------------------------------------------------------- attendance */

/** The minimum of an `Attendance` row this module reads. */
export type AttendanceLike = { status?: string | null };

/** Turned up. "late" is attendance — they were there. */
const ATTENDED = new Set(["present", "late"]);

/**
 * Counts toward the rate.
 *
 * "excused" is deliberately absent: an absence the school or tutor agreed to
 * is not a miss, and letting it drag the percentage down punishes a student
 * for a class IBGram cancelled. An unrecognised status is ignored for the same
 * reason — it is not evidence of either.
 */
const COUNTED = new Set(["present", "late", "absent"]);

/**
 * Attendance as a whole percentage, or null when nothing has been recorded.
 *
 * Null, not 0. A student who has not had a class yet has no attendance rate;
 * showing them 0% tells a parent their child has missed everything. Null is
 * also what comes back when every row is "excused", because a denominator of
 * zero is still nothing to divide.
 */
export function attendanceRate(rows: readonly AttendanceLike[]): number | null {
  let counted = 0;
  let attended = 0;

  for (const row of rows) {
    const status = row.status?.trim().toLowerCase();
    if (!status || !COUNTED.has(status)) continue;
    counted += 1;
    if (ATTENDED.has(status)) attended += 1;
  }

  if (counted === 0) return null;
  return Math.round((attended / counted) * 100);
}

/* ------------------------------------------------------- sessions remaining */

/** The minimum of a `TuitionPackage` row this module reads. */
export type PackageLike = {
  sessionsTotal?: number | null;
  sessionsUsed?: number | null;
  /** `TuitionPackage.status`: active | exhausted | expired | cancelled | transferred. */
  status?: string | null;
};

export type SessionsRemaining = {
  /** Clamped per package, then summed. Never negative. */
  remaining: number;
  /** The sessions bought across the same packages, for "4 of 12". */
  total: number;
};

const whole = (value: number | null | undefined): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0;

/**
 * Sessions left to use, or null when the student has no live package.
 *
 * ## Why the clamp is per package and not on the sum
 *
 * `sessionsUsed` is incremented as classes are delivered and is never
 * decremented, so a correction or a double-count can leave one package with
 * used > total. Summing first and clamping after lets that package's negative
 * remainder eat a different package's genuine one, and the student is told
 * they have nothing left while a paid-for package sits unused. Clamping first
 * means an over-consumed package contributes 0 and nothing else is affected.
 *
 * Only `active` packages count. An expired or cancelled package with three
 * sessions on it does not entitle anybody to three classes, and a
 * `transferred` one has been replaced by the package it points at — counting
 * both would show the same sessions twice.
 */
export function sessionsRemaining(packages: readonly PackageLike[]): SessionsRemaining | null {
  const live = packages.filter((pkg) => pkg.status?.trim().toLowerCase() === "active");
  if (live.length === 0) return null;

  let remaining = 0;
  let total = 0;
  for (const pkg of live) {
    const packageTotal = whole(pkg.sessionsTotal);
    total += packageTotal;
    remaining += Math.max(0, packageTotal - whole(pkg.sessionsUsed));
  }
  return { remaining, total };
}

/* --------------------------------------------------------- attainment band */

/**
 * How many rated lesson notes a subject needs before it gets a band.
 *
 * Three. One note is one tutor's read of one lesson, and a band built from it
 * says more about the day the student had than about their attainment; two can
 * still be a single week. Three is the smallest number that is a shape rather
 * than a mood, and below it the subject is absent from the result entirely
 * rather than shown with a caveat nobody reads.
 */
export const ATTAINMENT_MIN_NOTES = 3;

/**
 * A `LessonNote` joined to its session's subject.
 *
 * `LessonNote` has no `subject` column — the subject lives on
 * `TeachingSession`, so the loader flattens `note.session.subject` into this
 * field before calling.
 */
export type LessonNoteLike = {
  subject?: string | null;
  /** `LessonNote.topicsCovered`, free text written by the tutor. */
  topicsCovered?: string | null;
  /** `LessonNote.studentRating`, the tutor's 1-5 read. */
  studentRating?: number | null;
};

export type SyllabusTopicLike = { subject?: string | null; topic?: string | null };

export type AttainmentBand = {
  /** As the tutor spelled it, first spelling wins. */
  subject: string;
  /** 1-7, the IB scale. */
  band: number;
  topicsCovered: number;
  topicsTotal: number;
  /** How many rated notes the band is built from, so the UI can say so. */
  notes: number;
};

/**
 * Lowercased, punctuation collapsed to single spaces.
 *
 * Used both to group subjects and to match topics. Without it "Physics HL" and
 * "physics hl" are two subjects with half the notes each, and neither reaches
 * the threshold.
 */
const norm = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Per subject, an IB band 1-7 and topics covered out of the syllabus — only
 * for subjects where both halves are real.
 *
 * A subject is omitted when it has fewer than `ATTAINMENT_MIN_NOTES` rated
 * notes, or when no syllabus topics were supplied for it. "Band 5, 14 of 0
 * topics" is not a softer version of the truth, it is a different claim, and
 * §4.5's row cannot be drawn without a denominator.
 *
 * Ratings outside 1-5 are ignored rather than clamped: a 9 in that column is
 * bad data, and clamping it to 5 turns a glitch into an excellent report.
 */
export function attainmentBands(
  lessonNotes: readonly LessonNoteLike[],
  syllabusTopics: readonly SyllabusTopicLike[],
): AttainmentBand[] {
  type Bucket = { subject: string; ratings: number[]; covered: string[] };
  const bySubject = new Map<string, Bucket>();

  for (const note of lessonNotes) {
    const subject = note.subject?.trim();
    if (!subject) continue;
    const key = norm(subject);
    if (!key) continue;

    const bucket = bySubject.get(key) ?? { subject, ratings: [], covered: [] };
    const rating = note.studentRating;
    if (typeof rating === "number" && Number.isInteger(rating) && rating >= 1 && rating <= 5) {
      bucket.ratings.push(rating);
    }
    const covered = note.topicsCovered ? norm(note.topicsCovered) : "";
    if (covered) bucket.covered.push(covered);
    bySubject.set(key, bucket);
  }

  // Deduplicated per subject: the same topic listed twice must not inflate the
  // denominator, which would make a complete syllabus read as half covered.
  const syllabus = new Map<string, Map<string, true>>();
  for (const row of syllabusTopics) {
    const subject = row.subject?.trim();
    const topic = row.topic?.trim();
    if (!subject || !topic) continue;
    const key = norm(subject);
    const topicKey = norm(topic);
    if (!key || !topicKey) continue;
    const topics = syllabus.get(key) ?? new Map<string, true>();
    topics.set(topicKey, true);
    syllabus.set(key, topics);
  }

  const bands: AttainmentBand[] = [];
  for (const [key, bucket] of bySubject) {
    if (bucket.ratings.length < ATTAINMENT_MIN_NOTES) continue;

    const topics = syllabus.get(key);
    if (!topics || topics.size === 0) continue;

    const mean = bucket.ratings.reduce((sum, r) => sum + r, 0) / bucket.ratings.length;
    // 1-5 onto 1-7 linearly: 1 maps to 1, 3 to 4, 5 to 7. The mean is not
    // rounded before scaling, or 3.4 and 3.6 would collapse to the same band.
    const band = Math.min(7, Math.max(1, Math.round(1 + (mean - 1) * 1.5)));

    // Substring match per note, not against the notes joined together: joining
    // lets a topic match across the boundary between two notes and credits a
    // topic nobody taught.
    let covered = 0;
    for (const topicKey of topics.keys()) {
      if (bucket.covered.some((text) => text.includes(topicKey))) covered += 1;
    }

    bands.push({
      subject: bucket.subject,
      band,
      topicsCovered: covered,
      topicsTotal: topics.size,
      notes: bucket.ratings.length,
    });
  }

  // Alphabetical, so the block does not reorder itself between two renders of
  // the same data just because a note was written.
  return bands.sort((a, b) => a.subject.localeCompare(b.subject));
}
