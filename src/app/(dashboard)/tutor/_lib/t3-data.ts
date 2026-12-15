import "server-only";

import { prisma } from "@/lib/db";
import { multiply, round, toMoney, toStored } from "@/lib/money/decimal";
import { type AttendanceStatus, isAttendanceStatus } from "@/lib/sessions/attendance";
import { endOf, findConflicts, type SessionWindow } from "@/lib/sessions/conflicts";
import type { Holiday, HolidayScope } from "@/lib/sessions/holidays";
import { savedZones, studentZones } from "@/lib/sessions/student-zones";
import { DEFAULT_TIMEZONE, inZone, safeZone } from "@/lib/sessions/timezone";
import { doubtsForSessions, homeworkFrom } from "@/lib/studio/doubts";
import { getServerUser } from "@/lib/auth/server";
import {
  exceptionFromRow,
  windowsOn,
  type AvailabilityException,
  type AvailabilityInput,
  type GridSlot,
} from "@/lib/tutor/availability";

import { theirTime, type ReportSession } from "./t3-rules";
import { phase14Ready } from "./phase14";

/**
 * Everything the T3 surfaces READ, scoped to the signed-in tutor.
 *
 * `server-only`, so a client component importing a value from here is a build
 * error rather than a route group that returns 500 for every page in it.
 *
 * ## Two rules hold across every function
 *
 * **The tutor id comes from the session, never from the URL.** `tutorScope()`
 * is the only place it is resolved, and every `where` below carries it. A
 * class belonging to another tutor is therefore not "found and rejected" — it
 * is not found, which is the only answer that does not confirm it exists.
 *
 * **A missing table is a sentence, not a 500.** T3 reads tables that an
 * environment may not have migrated yet, and the predicates match on the
 * Prisma code and the SQLSTATE only — never on message text, which is a driver
 * version away from turning a handled case into an outage.
 */

export const MIGRATION_PENDING = "migration-pending" as const;

export { isMissingTableError, isMissingColumnError } from "@/lib/db-errors";
import { isMissingTableError, isMissingColumnError } from "@/lib/db-errors";

/** True when the only thing wrong is that this environment has not migrated. */
export function isNotMigrated(error: unknown): boolean {
  return isMissingTableError(error) || isMissingColumnError(error);
}

export type TutorScope = {
  tutorId: string;
  userId: string;
  displayName: string;
  /** The zone this tutor declared their teaching hours in. */
  timezone: string;
  currency: string;
  /** Fixed-scale string or null. NEVER a number — see rule 5. */
  hourlyRate: string | null;
};

/**
 * The signed-in tutor, or null.
 *
 * The zone, in order: the one the tutor saved (`UserTimezone` — read from
 * their own browser, or picked on Settings), so a tutor teaching from Dubai
 * sees Dubai time without setting anything; then the zone of their own
 * availability rows; then the default. `zonesFor` in the console derives it
 * the same way, so the two surfaces agree about what time a class is at.
 */
export async function tutorScope(): Promise<TutorScope | null> {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return null;

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: { id: true, displayName: true, currency: true, hourlyRate: true },
  });
  if (!tutor) return null;

  const saved = (await savedZones([user.id])).get(user.id);
  let timezone = saved ?? DEFAULT_TIMEZONE;
  if (!saved) {
    try {
      const slot = await prisma.tutorAvailability.findFirst({
        where: { tutorId: tutor.id, isActive: true },
        orderBy: { createdAt: "asc" },
        select: { timezone: true },
      });
      if (slot) timezone = safeZone(slot.timezone);
    } catch (caught) {
      if (!isNotMigrated(caught)) throw caught;
    }
  }

  return {
    tutorId: tutor.id,
    userId: user.id,
    displayName: tutor.displayName,
    timezone,
    currency: tutor.currency || "INR",
    hourlyRate: tutor.hourlyRate === null ? null : toStored(tutor.hourlyRate),
  };
}

function studentNameOf(
  student: { firstName: string | null; lastName: string | null; username: string } | null,
): string {
  if (!student) return "No student attached";
  const name = [student.firstName, student.lastName].filter(Boolean).join(" ").trim();
  return name || student.username;
}

/* -------------------------------------------------------------------------- */
/* Timetable                                                                  */
/* -------------------------------------------------------------------------- */

export type TimetableClass = {
  id: string;
  subject: string;
  status: string;
  mode: string;
  /** UTC instant, as an ISO string — the client renders it in the tutor's zone. */
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  /** The tutor's own local date, `YYYY-MM-DD`, for grouping into days. */
  date: string;
  /** `HH:MM`–`HH:MM` in the tutor's zone. */
  clock: string;
  studentId: string | null;
  studentName: string;
  /** The same class on the student's clock (`theirTime`), or null when it reads the same or is unknown. */
  theirTime?: string | null;
  /** The student's zone when it is known (`studentZones`), so Move can show their clock too. */
  studentZone?: string | null;
  meetLink: string | null;
  /**
   * The IB Gram classroom for this class, or null when there cannot be one.
   *
   * Null for a cancelled or rescheduled class: a stale calendar invite must
   * not open a working classroom for a lesson that was called off, leaving a
   * student sitting in it. Every other refusal -- too early, too late, not
   * your class -- is decided server-side by `decideJoin` and rendered as a
   * sentence, so the link is shown and the page explains itself rather than
   * the timetable guessing at the window.
   */
  studioHref: string | null;
  packageId: string | null;
  /** Fixed-scale strings. Rendered, never summed on the client. */
  value: string;
  currency: string;
  tutorMark: AttendanceStatus | null;
  studentMark: AttendanceStatus | null;
  hasNote: boolean;
  /** Sentences naming every class this one overlaps. Empty when it is clear. */
  clashes: string[];
  /** Whose cancellation it was (`TeachingSession.cancelledBy`), once recorded. */
  cancelledBy?: string | null;
};

export type Timetable = {
  zone: string;
  from: string;
  to: string;
  classes: TimetableClass[];
  /** Ids of the classes with at least one clash, so a count is one lookup. */
  clashing: string[];
};

const SESSION_SELECT = {
  id: true,
  subject: true,
  status: true,
  mode: true,
  scheduledAt: true,
  durationMinutes: true,
  studentId: true,
  meetLink: true,
  packageId: true,
  bookingId: true,
  student: {
    select: { firstName: true, lastName: true, username: true, studentProfile: { select: { contactTimezone: true } } },
  },
  tutor: { select: { hourlyRate: true, currency: true } },
  package: { select: { ratePerSession: true, currency: true } },
  attendance: { select: { role: true, status: true } },
  lessonNotes: { select: { id: true } },
} as const;

type SessionRow = {
  id: string;
  subject: string;
  status: string;
  mode: string;
  scheduledAt: Date;
  durationMinutes: number;
  studentId: string | null;
  meetLink: string | null;
  packageId: string | null;
  /** Set when the class is a demo — see `valueOf`. */
  bookingId: string | null;
  student: {
    firstName: string | null;
    lastName: string | null;
    username: string;
    /** Absent where a caller's own select leaves it out (the note desk). */
    studentProfile?: { contactTimezone: string | null } | null;
  } | null;
  tutor: { hourlyRate: unknown; currency: string } | null;
  package: { ratePerSession: unknown; currency: string } | null;
  attendance: Array<{ role: string; status: string }>;
  lessonNotes: Array<{ id: string }>;
};

/**
 * What a class is worth.
 *
 * The package rate when it came from a package, nothing for a demo, otherwise
 * the tutor's hourly rate scaled by the lesson's length — the console's
 * `sessionValueOf` resolution apart from the demo, and computed in `Decimal`
 * for the same reason: a figure that drifts from what was charged is a
 * dispute with a parent.
 */
function valueOf(row: SessionRow): { value: string; currency: string } {
  const currency = row.package?.currency ?? row.tutor?.currency ?? "INR";
  if (row.package?.ratePerSession !== null && row.package?.ratePerSession !== undefined) {
    return { value: toStored(round(toMoney(row.package.ratePerSession))), currency };
  }
  /**
   * A demo is free, and no `Payment` stands behind one, so the tutor's ledger
   * has nothing to credit for it (t4-data.ts). Priced at the hourly rate the
   * timetable would promise money no statement pays — the reason the
   * student's loader prices a demo at zero too.
   */
  if (row.bookingId) return { value: "0.00", currency };
  if (row.tutor?.hourlyRate === null || row.tutor?.hourlyRate === undefined) {
    return { value: "0.00", currency };
  }
  const minutes = Number.isFinite(row.durationMinutes) ? Math.max(0, row.durationMinutes) : 0;
  return {
    value: toStored(round(multiply(toMoney(row.tutor.hourlyRate), minutes).dividedBy(60))),
    currency,
  };
}

function markOf(row: SessionRow, role: "tutor" | "student"): AttendanceStatus | null {
  const found = row.attendance.find((mark) => mark.role === role)?.status;
  return isAttendanceStatus(found) ? found : null;
}

function shapeClass(row: SessionRow, zone: string, clashes: string[], studentZone?: string | null): TimetableClass {
  const ends = endOf({ id: row.id, scheduledAt: row.scheduledAt, durationMinutes: row.durationMinutes });
  const start = inZone(row.scheduledAt, zone);
  const end = inZone(ends, zone);
  const { value, currency } = valueOf(row);

  return {
    id: row.id,
    subject: row.subject,
    status: row.status,
    mode: row.mode,
    startsAt: row.scheduledAt.toISOString(),
    endsAt: new Date(row.scheduledAt.getTime() + row.durationMinutes * 60_000).toISOString(),
    durationMinutes: row.durationMinutes,
    date: start.date,
    clock: `${start.time}–${end.time}`,
    studentId: row.studentId,
    studentName: studentNameOf(row.student),
    theirTime: theirTime(row.scheduledAt, ends, zone, studentZone ?? row.student?.studentProfile?.contactTimezone),
    studentZone: studentZone ?? null,
    meetLink: row.meetLink,
    studioHref:
      row.status === "cancelled" || row.status === "rescheduled" ? null : `/studio/${row.id}/`,
    packageId: row.packageId,
    value,
    currency,
    tutorMark: markOf(row, "tutor"),
    studentMark: markOf(row, "student"),
    hasNote: row.lessonNotes.length > 0,
    clashes,
  };
}

/**
 * Who each cancelled class was cancelled by. A second, separate read so that
 * before the phase 14 column exists the timetable renders exactly as before.
 */
async function attachCancelledBy(tutorId: string, classes: TimetableClass[]): Promise<void> {
  const ids = classes.filter((klass) => klass.status === "cancelled").map((klass) => klass.id);
  if (ids.length === 0 || !(await phase14Ready())) return;
  try {
    const rows = await prisma.teachingSession.findMany({
      where: { id: { in: ids }, tutorId, cancelledBy: { not: null } },
      select: { id: true, cancelledBy: true },
    });
    const by = new Map(rows.map((row) => [row.id, row.cancelledBy]));
    for (const klass of classes) if (by.has(klass.id)) klass.cancelledBy = by.get(klass.id) ?? null;
  } catch (caught) {
    if (!isNotMigrated(caught)) throw caught;
  }
}

/**
 * The tutor's classes between two instants, with every clash named.
 *
 * Conflicts are computed with `findConflicts` over the rows already loaded —
 * no second query and no second definition of "overlap". Back-to-back teaching
 * is not a clash; that is the half-open comparison in `conflicts.ts` and this
 * surface inherits it rather than restating it.
 *
 * Demos are here once they are classes. One booked into a free slot, accepted
 * by the tutor, or scheduled by the admin desk has a `TeachingSession` with
 * `bookingId` set (`src/lib/studio/demo-booking.ts`) and is listed like any
 * other class. A demo that is still only a `DemoBooking` — a request, or an
 * older one confirmed with a Google Meet — is not: /tutor/work and the demo
 * panel on the schedule page carry those.
 */
export async function loadTimetable(
  scope: TutorScope,
  from: Date,
  to: Date,
): Promise<Timetable | typeof MIGRATION_PENDING> {
  let rows: SessionRow[];
  try {
    rows = (await prisma.teachingSession.findMany({
      where: { tutorId: scope.tutorId, scheduledAt: { gte: from, lt: to } },
      orderBy: { scheduledAt: "asc" },
      select: SESSION_SELECT,
      take: 400,
    })) as unknown as SessionRow[];
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }

  const windows: SessionWindow[] = rows.map((row) => ({
    id: row.id,
    scheduledAt: row.scheduledAt,
    durationMinutes: row.durationMinutes,
    status: row.status,
    tutorId: scope.tutorId,
    studentId: row.studentId,
  }));

  // Every student's zone in one read, so "Their time" shows for a family whose
  // city is known and not only for one that set a contact window.
  const zones = await studentZones(rows.map((row) => row.studentId));

  const classes = rows.map((row, index) => {
    const candidate = windows[index]!;
    // A class that has been cancelled or moved no longer holds its slot, so it
    // cannot be the victim of a clash either — reporting one would leave an
    // unfixable warning on the calendar.
    const clashes =
      candidate.status === "cancelled" || candidate.status === "rescheduled"
        ? []
        : findConflicts(candidate, windows).map((conflict) => {
            const other = rows.find((r) => r.id === conflict.with.id);
            const when = inZone(conflict.with.scheduledAt, scope.timezone);
            return `${conflict.reason} ${other?.subject ?? "Another class"} at ${when.time}.`;
          });
    return shapeClass(row, scope.timezone, clashes, row.studentId ? zones.get(row.studentId) : null);
  });

  await attachCancelledBy(scope.tutorId, classes);

  return {
    zone: scope.timezone,
    from: inZone(from, scope.timezone).date,
    to: inZone(new Date(to.getTime() - 1), scope.timezone).date,
    classes,
    clashing: classes.filter((klass) => klass.clashes.length > 0).map((klass) => klass.id),
  };
}

/* -------------------------------------------------------------------------- */
/* Availability                                                               */
/* -------------------------------------------------------------------------- */

export type AvailabilitySlot = {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  mode: string;
  isActive: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
};

export type TimeOff = {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  timezone: string;
  startTime: string | null;
  endTime: string | null;
  isActive: boolean;
  /** A platform closure is read-only to the tutor; their own leave is not. */
  scope: HolidayScope;
};

export type AvailabilityBoard = {
  zone: string;
  slots: AvailabilitySlot[];
  timeOff: TimeOff[];
  /**
   * One-day changes from today on. Null, not empty, where the table is not
   * migrated: the editor then says the feature is off instead of offering a
   * form whose save can only fail.
   */
  changes: AvailabilityException[] | null;
  /** The next 14 local dates with the hours that survive exceptions and leave. */
  preview: Array<{ date: string; windows: Array<{ start: string; end: string }> }>;
};

const PREVIEW_DAYS = 14;

function ymdIn(instant: Date, zone: string): string {
  return inZone(instant, zone).date;
}

function addDays(date: string, days: number): string {
  const ms = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

export async function loadAvailability(
  scope: TutorScope,
  now: Date,
): Promise<AvailabilityBoard | typeof MIGRATION_PENDING> {
  let slotRows: Array<{
    id: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    timezone: string;
    mode: string;
    isActive: boolean;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
  }>;
  let holidayRows: Array<{
    id: string;
    scope: string;
    tutorId: string | null;
    name: string;
    startDate: string;
    endDate: string;
    timezone: string;
    startTime: string | null;
    endTime: string | null;
    isActive: boolean;
  }>;
  let exceptionRows: Array<Parameters<typeof exceptionFromRow>[0]> | null;

  try {
    [slotRows, holidayRows, exceptionRows] = await Promise.all([
      prisma.tutorAvailability.findMany({
        where: { tutorId: scope.tutorId },
        orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
        select: {
          id: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          timezone: true,
          mode: true,
          isActive: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      }),
      prisma.teachingHoliday.findMany({
        // The tutor's own leave AND every platform closure: a closure the tutor
        // cannot see is a day they keep taking bookings for.
        where: {
          OR: [{ scope: "tutor", tutorId: scope.tutorId }, { scope: "platform" }],
          endDate: { gte: ymdIn(new Date(now.getTime() - 86_400_000), scope.timezone) },
        },
        orderBy: { startDate: "asc" },
        select: {
          id: true,
          scope: true,
          tutorId: true,
          name: true,
          startDate: true,
          endDate: true,
          timezone: true,
          startTime: true,
          endTime: true,
          isActive: true,
        },
        take: 100,
      }),
      prisma.tutorAvailabilityException
        .findMany({
          // From yesterday in the tutor's zone, for the same slack the holiday
          // read takes. No `take`: a truncated list is a change that silently
          // stops applying.
          where: {
            tutorId: scope.tutorId,
            date: { gte: new Date(`${ymdIn(new Date(now.getTime() - 86_400_000), scope.timezone)}T00:00:00.000Z`) },
          },
          orderBy: [{ date: "asc" }, { startTime: "asc" }],
          select: { id: true, date: true, kind: true, startTime: true, endTime: true, timezone: true, note: true },
        })
        // Its own guard: the weekly grid still works without this table, so
        // its absence must not take the whole page to "not migrated".
        .catch((caught: unknown) => (isNotMigrated(caught) ? null : Promise.reject(caught))),
    ]);
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }

  const exceptions = (exceptionRows ?? []).map(exceptionFromRow);

  const grid: GridSlot[] = slotRows.map((slot) => ({
    id: slot.id,
    dayOfWeek: slot.dayOfWeek,
    startTime: slot.startTime,
    endTime: slot.endTime,
    timezone: safeZone(slot.timezone),
    isActive: slot.isActive,
    effectiveFrom: slot.effectiveFrom,
    effectiveTo: slot.effectiveTo,
  }));

  const holidays: Holiday[] = holidayRows
    .filter((row) => row.isActive)
    .map((row) => ({
      id: row.id,
      scope: (row.scope === "tutor" || row.scope === "platform" ? row.scope : "platform") as HolidayScope,
      tutorId: row.tutorId,
      name: row.name,
      startDate: row.startDate,
      endDate: row.endDate,
      timezone: safeZone(row.timezone),
      startTime: row.startTime,
      endTime: row.endTime,
      isActive: true,
    }));

  const input: AvailabilityInput = {
    tutorId: scope.tutorId,
    timezone: scope.timezone,
    grid,
    exceptions,
    holidays,
  };

  const today = ymdIn(now, scope.timezone);
  const preview = Array.from({ length: PREVIEW_DAYS }, (_, offset) => {
    const date = addDays(today, offset);
    return {
      date,
      windows: windowsOn(input, date).map((window) => ({
        start: inZone(window.start, scope.timezone).time,
        end: inZone(window.end, scope.timezone).time,
      })),
    };
  });

  return {
    zone: scope.timezone,
    slots: slotRows.map((slot) => ({
      id: slot.id,
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
      timezone: safeZone(slot.timezone),
      mode: slot.mode,
      isActive: slot.isActive,
      effectiveFrom: slot.effectiveFrom ? slot.effectiveFrom.toISOString().slice(0, 10) : null,
      effectiveTo: slot.effectiveTo ? slot.effectiveTo.toISOString().slice(0, 10) : null,
    })),
    timeOff: holidayRows.map((row) => ({
      id: row.id,
      name: row.name,
      startDate: row.startDate,
      endDate: row.endDate,
      timezone: safeZone(row.timezone),
      startTime: row.startTime,
      endTime: row.endTime,
      isActive: row.isActive,
      scope: (row.scope === "tutor" ? "tutor" : "platform") as HolidayScope,
    })),
    changes: exceptionRows === null ? null : exceptions.filter((change) => change.date >= today),
    preview,
  };
}

/* -------------------------------------------------------------------------- */
/* Attendance queue                                                           */
/* -------------------------------------------------------------------------- */

export type AttendanceGroup = {
  /** The local date and clock the group shares. */
  key: string;
  date: string;
  clock: string;
  subject: string;
  classes: TimetableClass[];
};

export type AttendanceQueue = {
  zone: string;
  /** Classes that have ended and carry no student mark. The thumb queue. */
  due: AttendanceGroup[];
  /** Marked in the last week, so a mistake is correctable without hunting. */
  recent: TimetableClass[];
};

/**
 * What still needs marking, grouped so a group class is one control.
 *
 * Two classes at the same local time on the same subject are a group — that is
 * the only signal in the schema, and it is the right one: `TeachingSession` is
 * one row per student, so a group of four is four rows that share a slot.
 */
export async function loadAttendanceQueue(
  scope: TutorScope,
  now: Date,
): Promise<AttendanceQueue | typeof MIGRATION_PENDING> {
  let rows: SessionRow[];
  try {
    rows = (await prisma.teachingSession.findMany({
      where: {
        tutorId: scope.tutorId,
        status: { notIn: ["rescheduled"] },
        scheduledAt: { gte: new Date(now.getTime() - 21 * 86_400_000), lt: new Date(now.getTime() + 86_400_000) },
      },
      orderBy: { scheduledAt: "desc" },
      select: SESSION_SELECT,
      take: 200,
    })) as unknown as SessionRow[];
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }

  const due = new Map<string, AttendanceGroup>();
  const recent: TimetableClass[] = [];

  for (const row of rows) {
    const shaped = shapeClass(row, scope.timezone, []);
    const ended = row.scheduledAt.getTime() + row.durationMinutes * 60_000 <= now.getTime();

    if (ended && shaped.studentMark === null && row.status === "scheduled") {
      const key = `${shaped.date}|${shaped.clock}|${row.subject}`;
      const group = due.get(key);
      if (group) group.classes.push(shaped);
      else due.set(key, { key, date: shaped.date, clock: shaped.clock, subject: row.subject, classes: [shaped] });
      continue;
    }
    if (shaped.studentMark !== null && recent.length < 20) recent.push(shaped);
  }

  return {
    zone: scope.timezone,
    // Oldest first: the class a tutor has been putting off is the one that
    // should be at the top, not the one they just finished.
    due: [...due.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
    recent,
  };
}

/* -------------------------------------------------------------------------- */
/* Lesson notes                                                               */
/* -------------------------------------------------------------------------- */

export type NoteRow = {
  session: TimetableClass;
  /**
   * What the student pinned as not understood, during the class itself.
   *
   * §5.7.7's loop: a doubt pinned in the Studio is offered here as homework,
   * in the student's own words. Empty for any class taught before the Studio
   * existed, and on a database without the Phase 11 tables —
   * `doubtsForSessions` returns an empty map rather than throwing, so this
   * screen keeps working exactly as it did.
   */
  doubts: Array<{
    id: string;
    text: string;
    at: string;
    /** What the doubt list's caption reads off — "board saved" or nothing. */
    hasBoard: boolean;
    /**
     * The `board.snapshot` event to load, for a viewer that shows the board as
     * it was when the student got lost. `hasBoard` answers whether there is
     * one; this is how it is fetched.
     */
    boardSnapshotId: string | null;
  }>;
  /** Pre-built insertion text, so the client never re-derives the wording. */
  doubtHomework: string;
  note: {
    id: string;
    topicsCovered: string;
    homework: string | null;
    studentRating: number | null;
    /** The tutor's own screen, so the private half is loaded here and nowhere else. */
    privateNote: string | null;
    sharedWithParent: boolean;
  } | null;
  /**
   * What the tutor typed into this class's note in the classroom and has not
   * saved, for the form to start from. Theirs alone, and nothing in it is sent
   * until they save. Null when there is none, or the saved note says the same.
   */
  draft?: { topicsCovered: string; homework: string; homeworkDue: string } | null;
};

/** The saved half of a note, as much of it as a classroom draft is held against. */
type SavedNote = {
  topicsCovered: string;
  homework: string | null;
  updatedAt: Date;
  homeworkRows: Array<{ dueAt: Date | null }>;
};

type ClassroomDraft = { payload: unknown; at: Date; roomEnded: boolean };

/**
 * The newest `note.draft` this tutor typed in each class's room.
 *
 * Their own rows only: a draft is not the note, and nobody else is shown one.
 * Empty where the Studio tables are not there, as the doubts are.
 */
async function classroomDrafts(scope: TutorScope, sessionIds: string[]): Promise<Map<string, ClassroomDraft>> {
  const out = new Map<string, ClassroomDraft>();
  if (sessionIds.length === 0) return out;
  try {
    const rooms = await prisma.studioRoom.findMany({
      where: { sessionId: { in: sessionIds } },
      select: { id: true, sessionId: true, endedAt: true },
    });
    if (rooms.length === 0) return out;
    const roomById = new Map(rooms.map((room) => [room.id, room]));

    const rows = await prisma.studioEvent.findMany({
      where: { roomId: { in: [...roomById.keys()] }, kind: "note.draft", actorUserId: scope.userId },
      orderBy: { at: "desc" },
      select: { roomId: true, payload: true, at: true },
      // ponytail: one row a class now. Classes from before that hold one for
      // every few seconds of typing, and past this many the oldest are missed.
      take: 500,
    });
    // Newest first, so the first one met for a class is the one to keep.
    for (const row of rows) {
      const room = roomById.get(row.roomId);
      if (!room || out.has(room.sessionId)) continue;
      out.set(room.sessionId, { payload: row.payload, at: row.at, roomEnded: room.endedAt !== null });
    }
  } catch (caught) {
    if (!isNotMigrated(caught)) throw caught;
  }
  return out;
}

/**
 * A classroom draft as the form should start from it, or null when it is not
 * unsaved typing: the note was saved after it, or already says the same (the
 * classroom's Save can be overtaken by its own last autosave). What the draft
 * leaves blank stays as saved, which is how `loadRoomNoteAction` reads one.
 */
function unsavedDraft(typed: ClassroomDraft | undefined, note: SavedNote | null, zone: string): NoteRow["draft"] {
  if (!typed || (note && typed.at <= note.updatedAt)) return null;
  const payload = (typed.payload && typeof typed.payload === "object" ? typed.payload : {}) as Record<string, unknown>;
  const words = (value: unknown) => (typeof value === "string" ? value : "");

  const dueAt = note?.homeworkRows[0]?.dueAt;
  const saved = {
    topicsCovered: note?.topicsCovered ?? "",
    homework: note?.homework ?? "",
    // The date the tutor picked, in the zone they picked it in (`noteHomeworkAction`).
    homeworkDue: dueAt ? inZone(dueAt, zone).date : "",
  };
  const due = words(payload.homeworkDue);
  const draft = {
    topicsCovered: words(payload.topicsCovered) || saved.topicsCovered,
    homework: words(payload.homework) || saved.homework,
    homeworkDue: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : saved.homeworkDue,
  };
  const same =
    draft.topicsCovered === saved.topicsCovered &&
    draft.homework === saved.homework &&
    draft.homeworkDue === saved.homeworkDue;
  return same ? null : draft;
}

export type NoteDesk = {
  zone: string;
  /** Taught classes with no write-up yet. */
  awaiting: NoteRow[];
  /** The most recent write-ups, newest first. */
  written: NoteRow[];
};

export async function loadNoteDesk(
  scope: TutorScope,
  now: Date,
): Promise<NoteDesk | typeof MIGRATION_PENDING> {
  let rows: Array<
    SessionRow & {
      lessonNotes: Array<
        SavedNote & {
          id: string;
          tutorId: string;
          studentRating: number | null;
          privateNote: string | null;
          sharedWithParent: boolean;
        }
      >;
    }
  >;
  try {
    rows = (await prisma.teachingSession.findMany({
      where: {
        tutorId: scope.tutorId,
        status: { in: ["completed", "no_show", "scheduled"] },
        scheduledAt: { gte: new Date(now.getTime() - 60 * 86_400_000), lt: new Date(now.getTime() + 60_000) },
      },
      orderBy: { scheduledAt: "desc" },
      select: {
        ...SESSION_SELECT,
        lessonNotes: {
          where: { tutorId: scope.tutorId },
          select: {
            id: true,
            tutorId: true,
            topicsCovered: true,
            homework: true,
            studentRating: true,
            privateNote: true,
            sharedWithParent: true,
            // With the saved due date: what a classroom draft is held against.
            updatedAt: true,
            homeworkRows: {
              where: { tutorId: scope.tutorId },
              orderBy: { createdAt: "asc" },
              take: 1,
              select: { dueAt: true },
            },
          },
        },
      },
      take: 60,
    })) as unknown as typeof rows;
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }

  const awaiting: NoteRow[] = [];
  const written: NoteRow[] = [];

  // One batched read for every class on the desk, rather than one per row.
  const doubtsBySession = await doubtsForSessions(rows.map((row) => row.id));
  const typedBySession = await classroomDrafts(scope, rows.map((row) => row.id));

  for (const row of rows) {
    const note = row.lessonNotes[0] ?? null;
    const typed = typedBySession.get(row.id);
    const draft = unsavedDraft(typed, note, scope.timezone);
    const doubts = doubtsBySession.get(row.id) ?? [];
    const entry: NoteRow = {
      session: shapeClass(row as unknown as SessionRow, scope.timezone, []),
      doubts: doubts.map((doubt) => ({
        id: doubt.id,
        text: doubt.text,
        // Formatted server-side in the tutor's zone: a client locale would
        // differ and break hydration.
        at: inZone(doubt.at, scope.timezone).time,
        hasBoard: doubt.boardSnapshotId !== null,
        boardSnapshotId: doubt.boardSnapshotId,
      })),
      doubtHomework: homeworkFrom(doubts),
      note: note
        ? {
            id: note.id,
            topicsCovered: note.topicsCovered,
            homework: note.homework,
            studentRating: note.studentRating,
            privateNote: note.privateNote,
            sharedWithParent: note.sharedWithParent,
          }
        : null,
      draft,
    };
    // A class still to come has nothing to write up yet. One begun in the
    // classroom is listed as soon as that room has closed, marked taught or not.
    const ended = row.scheduledAt.getTime() + row.durationMinutes * 60_000 <= now.getTime();
    const over = ended || Boolean(draft && typed?.roomEnded);
    if (!note && over && (draft || row.status === "completed")) awaiting.push(entry);
    else if (note) written.push(entry);
  }

  return { zone: scope.timezone, awaiting, written };
}

/* -------------------------------------------------------------------------- */
/* Parent report                                                              */
/* -------------------------------------------------------------------------- */

export type ReportDraft = {
  studentId: string;
  studentName: string;
  from: string;
  to: string;
  sessions: ReportSession[];
};

/**
 * One student's week, as the ingredients of a parent report.
 *
 * **`privateNote` is not selected.** Not selected-and-dropped — not selected.
 * The column is the half the family never sees, and the cheapest way to
 * guarantee a payload cannot carry it is for the row in memory never to have
 * held it. `ReportSession` has no field for it either, so a later edit cannot
 * quietly add one.
 */
export async function loadReportDraft(
  scope: TutorScope,
  studentId: string,
  from: Date,
  to: Date,
): Promise<ReportDraft | null | typeof MIGRATION_PENDING> {
  try {
    const rows = await prisma.teachingSession.findMany({
      where: { tutorId: scope.tutorId, studentId, scheduledAt: { gte: from, lt: to } },
      orderBy: { scheduledAt: "asc" },
      select: {
        subject: true,
        scheduledAt: true,
        student: { select: { firstName: true, lastName: true, username: true } },
        attendance: { select: { role: true, status: true } },
        lessonNotes: {
          where: { tutorId: scope.tutorId },
          select: { topicsCovered: true, homework: true, studentRating: true },
        },
      },
      take: 50,
    });
    if (rows.length === 0) return null;

    return {
      studentId,
      studentName: studentNameOf(rows[0]!.student),
      from: inZone(from, scope.timezone).date,
      to: inZone(new Date(to.getTime() - 1), scope.timezone).date,
      sessions: rows.map((row) => {
        const mark = row.attendance.find((a) => a.role === "student")?.status;
        const note = row.lessonNotes[0] ?? null;
        return {
          date: inZone(row.scheduledAt, scope.timezone).date,
          subject: row.subject,
          studentMark: isAttendanceStatus(mark) ? mark : null,
          topicsCovered: note?.topicsCovered ?? null,
          homework: note?.homework ?? null,
          studentRating: note?.studentRating ?? null,
        };
      }),
    };
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}

/** Students this tutor has taught, newest contact first — for the report picker. */
export async function loadReportStudents(
  scope: TutorScope,
): Promise<Array<{ id: string; name: string }> | typeof MIGRATION_PENDING> {
  try {
    const rows = await prisma.teachingSession.findMany({
      where: { tutorId: scope.tutorId, studentId: { not: null } },
      orderBy: { scheduledAt: "desc" },
      distinct: ["studentId"],
      select: { studentId: true, student: { select: { firstName: true, lastName: true, username: true } } },
      take: 40,
    });
    return rows
      .filter((row): row is typeof row & { studentId: string } => row.studentId !== null)
      .map((row) => ({ id: row.studentId, name: studentNameOf(row.student) }));
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}
