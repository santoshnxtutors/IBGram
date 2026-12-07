/**
 * The attendance track and the dot grid.
 *
 * studentplan.md §S2: *"Attendance — per subject, a track plus a dot grid;
 * tutor-marked, ops-correctable."*
 *
 * Pure. Rows come in as an argument; nothing here queries. The same two
 * functions feed the dashboard, the weekly digest email and the parent view,
 * and a second implementation in a mailer is how a parent gets told 96% by
 * email and reads 92% on the page.
 *
 * ## The rule that decides whether any of this is trustworthy
 *
 * A tutor marks their own class. Operations can correct it afterwards —
 * [Attendance.markedById](../../../database/prisma/schema.prisma) exists for
 * exactly that, and the schema's own comment says why: *"the tutor said
 * present and ops changed it to absent"* is a third fact, distinct from either
 * mark alone, and it is the fact a billing dispute turns on.
 *
 * So a correction **supersedes** the original rather than replacing it. The
 * history is kept and the latest `markedAt` for a session wins. Two
 * consequences follow, and both are easy to get wrong:
 *
 *   - The caller must NOT be trusted to have deduplicated. Every function here
 *     funnels through `latestPerSession` first, so a loader that forgot a
 *     `distinct` cannot double-count an absence into the rate.
 *   - A superseded mark must not be counted at all. Counting both would make
 *     one corrected class contribute two rows, and a student with ten classes
 *     and one correction would show eleven — a total a parent can see is wrong,
 *     attached to a percentage they cannot.
 *
 * ## What is deliberately absent
 *
 * No rate when nothing is recorded: `attendanceSummary` returns `null`. An
 * invented 100% for a student whose first class has not happened is worse than
 * an empty slot, because a parent reads it as a fact about their child.
 */

import {
  addLocalDays,
  type Instant,
  localParts,
  startOfLocalWeek,
} from "@/lib/student/timezone";

/** Mirrors `Attendance.status` in the schema. */
export type AttendanceStatus = "present" | "absent" | "late" | "excused";

const STATUSES: readonly AttendanceStatus[] = ["present", "absent", "late", "excused"];

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

/**
 * One attendance mark, as the loader hands it over.
 *
 * `scheduledAt` is the CLASS's instant and `markedAt` is when somebody wrote
 * the mark. They are different times and both are needed: the grid is laid out
 * by the first, and which of two marks wins is decided by the second.
 */
export type AttendanceRecord = {
  sessionId: string;
  subject: string;
  /** The class's start, UTC. */
  scheduledAt: Instant;
  status: AttendanceStatus;
  /** When this mark was written. The latest mark for a session wins. */
  markedAt: Instant;
};

const ms = (instant: Instant): number =>
  instant instanceof Date ? instant.getTime() : Number(instant);

/**
 * One mark per class: the most recently written one.
 *
 * Ties on `markedAt` fall back to the later position in the input array, which
 * is the order the loader read them in. A tie is only possible when two marks
 * share a millisecond, and in that case *some* deterministic answer is
 * required or the rate flickers between renders for the same data.
 *
 * Rows with an unreadable `markedAt` are dropped rather than sorted to one
 * end: `NaN` comparisons are false in both directions, so a single bad row
 * left in the array makes the whole sort order undefined and can silently
 * promote a superseded mark.
 */
export function latestPerSession(rows: readonly AttendanceRecord[]): AttendanceRecord[] {
  const winner = new Map<string, { row: AttendanceRecord; at: number; index: number }>();

  rows.forEach((row, index) => {
    if (!isAttendanceStatus(row.status)) return;
    const at = ms(row.markedAt);
    if (!Number.isFinite(at)) return;

    const held = winner.get(row.sessionId);
    if (!held || at > held.at || (at === held.at && index > held.index)) {
      winner.set(row.sessionId, { row, at, index });
    }
  });

  return [...winner.values()].map((entry) => entry.row);
}

export type AttendanceSummary = {
  present: number;
  absent: number;
  late: number;
  excused: number;
  /**
   * Classes the rate is computed over: everything except excused absences.
   *
   * Excused is held out of the denominator on purpose, and it is the same
   * decision `src/lib/sessions/attendance.ts` makes about billing — an
   * excused absence is neither consumed nor charged, so counting it as a miss
   * would punish a family twice for a bereavement they already told us about.
   */
  counted: number;
  /** Attended as a whole-number percentage of `counted`. */
  rate: number;
  /** Every recorded mark, including excused. For "11 classes so far". */
  recorded: number;
};

/**
 * The track: how many, of what, and what percentage.
 *
 * Returns `null` when there is nothing to report — no rows at all, nothing in
 * this subject, or every mark excused. The third is the subtle one: a student
 * whose only two classes were both excused has a `counted` of zero, and a rate
 * computed anyway is `NaN`, which renders as "NaN%" or, worse, gets coerced to
 * 0% and tells a parent their child attends nothing.
 *
 * `late` counts as attended. The class happened, the tutor taught it, and a
 * student ten minutes in has not had a free lesson — lateness is a signal
 * carried in its own count, not a deduction from the rate.
 */
export function attendanceSummary(
  rows: readonly AttendanceRecord[],
  subject?: string,
): AttendanceSummary | null {
  const scoped = latestPerSession(rows).filter(
    (row) => subject === undefined || row.subject === subject,
  );
  if (scoped.length === 0) return null;

  const count = (status: AttendanceStatus): number =>
    scoped.filter((row) => row.status === status).length;

  const present = count("present");
  const late = count("late");
  const absent = count("absent");
  const excused = count("excused");
  const counted = present + late + absent;

  if (counted === 0) return null;

  return {
    present,
    absent,
    late,
    excused,
    counted,
    rate: Math.round(((present + late) / counted) * 100),
    recorded: scoped.length,
  };
}

/** One day in the grid. */
export type AttendanceCell = {
  /** `2026-03-04`, in the viewer's zone. */
  isoDate: string;
  /** The day's status, or null when no class was recorded that day. */
  status: AttendanceStatus | null;
  /** How many classes were recorded that day. */
  classes: number;
  /** False for a day after `now` — the rest of the current week. */
  past: boolean;
};

export type AttendanceGrid = {
  /** Oldest week first; each row is exactly seven cells, Monday to Sunday. */
  weeks: AttendanceCell[][];
  /** The zone the grid was laid out in. */
  zone: string;
  /** `2026-01-05` — the Monday the grid opens on. */
  from: string;
  /** `2026-03-08` — the Sunday it closes on. */
  to: string;
};

/**
 * The worst status of a day, which is the one the dot shows.
 *
 * Not the first, not the most recent, and not an average. A student with two
 * classes on Tuesday who attended one and missed one has missed one, and a
 * grid that shows a green dot for that day hides the only thing in it worth
 * seeing. Excused ranks below present because it is not a failure to attend;
 * it is also the only status that does not move the rate.
 */
const SEVERITY: Record<AttendanceStatus, number> = {
  absent: 3,
  late: 2,
  present: 1,
  excused: 0,
};

/**
 * The dot grid, laid out in calendar weeks in the viewer's own zone.
 *
 * ## Why the zone cannot be skipped here
 *
 * A class at 20:30 UTC on Wednesday is Thursday 00:30 in Delhi and Thursday
 * 00:30 in Dubai. Bucketing by `scheduledAt`'s UTC date puts it in Wednesday's
 * column for everybody, so a student looking at their own grid sees a dot on a
 * day they had no class and a blank on the day they did — and then disputes
 * the one that matters.
 *
 * ## Why weeks are counted back from `now`, not forward from the oldest row
 *
 * The grid is a fixed window ending this week, so its width does not change
 * when an old class is backfilled. A grid that grows a column when ops corrects
 * a mark from February is a grid whose shape nobody can learn to read.
 */
export function attendanceGrid(
  rows: readonly AttendanceRecord[],
  weeks: number,
  now: Instant,
  timeZone: string,
): AttendanceGrid {
  // At least one week, and whole weeks only: `attendanceGrid(rows, 2.5, ...)`
  // would otherwise build two and a half rows of seven and the last row would
  // be short, which the `weeks[i].length === 7` contract forbids.
  const span = Math.max(1, Math.floor(Number.isFinite(weeks) ? weeks : 1));

  const thisMonday = startOfLocalWeek(now, timeZone);
  const from = addLocalDays(thisMonday, -7 * (span - 1));
  const to = addLocalDays(thisMonday, 6);

  const today = localParts(now, timeZone);

  /** isoDate -> the day's marks, already deduplicated by session. */
  const byDay = new Map<string, AttendanceRecord[]>();
  for (const row of latestPerSession(rows)) {
    const at = ms(row.scheduledAt);
    if (!Number.isFinite(at)) continue;
    const key = localParts(at, timeZone).isoDate;
    const held = byDay.get(key);
    if (held) held.push(row);
    else byDay.set(key, [row]);
  }

  const grid: AttendanceCell[][] = [];
  for (let week = 0; week < span; week += 1) {
    const monday = addLocalDays(from, week * 7);
    const row: AttendanceCell[] = [];
    for (let day = 0; day < 7; day += 1) {
      const isoDate = addLocalDays(monday, day);
      const marks = byDay.get(isoDate) ?? [];

      const status =
        marks.length === 0
          ? null
          : marks.reduce<AttendanceStatus>(
              (worst, mark) => (SEVERITY[mark.status] > SEVERITY[worst] ? mark.status : worst),
              marks[0]!.status,
            );

      row.push({
        isoDate,
        status,
        classes: marks.length,
        // String comparison, because ISO dates sort lexicographically. Today
        // counts as past so a class earlier today is not drawn as pending.
        past: isoDate <= today.isoDate,
      });
    }
    grid.push(row);
  }

  return { weeks: grid, zone: today.zone, from, to };
}

/**
 * Every subject with recorded attendance, each with its own track.
 *
 * Sorted by subject name so two renders of the same data list them in the same
 * order — `Map` iteration order follows insertion, which follows the loader's
 * row order, which follows whatever the database felt like returning.
 */
export function attendanceBySubject(
  rows: readonly AttendanceRecord[],
): Array<{ subject: string; summary: AttendanceSummary }> {
  const subjects = [...new Set(latestPerSession(rows).map((row) => row.subject))].sort();

  return subjects
    .map((subject) => ({ subject, summary: attendanceSummary(rows, subject) }))
    .filter((entry): entry is { subject: string; summary: AttendanceSummary } =>
      entry.summary !== null,
    );
}
