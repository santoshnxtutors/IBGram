import "server-only";

import { prisma } from "@/lib/db";
import { holidaysBlockingSession, describeHoliday, isHolidayScope, type Holiday } from "@/lib/sessions/holidays";
import { inZone } from "@/lib/sessions/timezone";
import { isMissingTableError } from "./access";

/**
 * The holidays that could touch this tutor's week.
 *
 * Shared by the timetable page and every admin booking path (one class, a
 * package schedule, a demo), so a closure blocks a booking the same way it
 * shows on the calendar.
 *
 * ## Why the date window is padded by a day at each end
 *
 * The rows store `YYYY-MM-DD` plus a zone, and the week is a pair of instants.
 * A holiday dated the 25th in Pacific/Kiritimati (+14) and one dated the 26th
 * in Pacific/Midway (-11) can both cover the same hour, so a SQL range over
 * the bare week would miss a holiday at either edge. One day of slack covers
 * the whole 26-hour spread of real offsets, and `blockingHolidays` then does
 * the exact comparison in the holiday's own zone. Widen in SQL, narrow in the
 * pure module — the alternative is re-deriving zone maths in a query.
 *
 * ISO dates sort lexicographically, which is why a TEXT column takes a range
 * query at all.
 */
export async function loadHolidays(
  tutorId: string,
  studentIds: readonly string[],
  weekStart: Date,
  weekEnd: Date,
): Promise<{ holidays: Holiday[]; error: string | null }> {
  const asDate = (at: Date): string => at.toISOString().slice(0, 10);
  const from = asDate(new Date(weekStart.getTime() - 86_400_000));
  const to = asDate(new Date(weekEnd.getTime() + 86_400_000));

  try {
    const rows = await prisma.teachingHoliday.findMany({
      where: {
        isActive: true,
        endDate: { gte: from },
        startDate: { lte: to },
        // Scoped in the query as well as in `holidayApplies`, so a platform
        // with a thousand tutors on leave does not read all of them to render
        // one week.
        OR: [
          { scope: "platform" },
          { scope: "tutor", tutorId },
          { scope: "student", studentId: { in: [...studentIds] } },
        ],
      },
      orderBy: [{ startDate: "asc" }, { name: "asc" }],
      take: 200,
      select: {
        id: true,
        scope: true,
        tutorId: true,
        studentId: true,
        name: true,
        startDate: true,
        endDate: true,
        timezone: true,
        startTime: true,
        endTime: true,
        isActive: true,
      },
    });

    return {
      // `scope` is a TEXT column with a CHECK, not an enum, so it is narrowed
      // here rather than asserted. A row that somehow holds something else is
      // dropped: `holidayApplies` would return false for it anyway, and a
      // holiday that silently applies to nobody is better read as absent.
      //
      // `flatMap` rather than a `row is Holiday` predicate, which TypeScript
      // refuses: `Holiday`'s id columns are optional and the row's are not, so
      // the predicate type is not assignable to the parameter type. Re-spreading
      // with the narrowed `scope` is the honest version of the same narrowing.
      holidays: rows.flatMap((row) => (isHolidayScope(row.scope) ? [{ ...row, scope: row.scope }] : [])),
      error: null,
    };
  } catch (error) {
    // Rule 12: P2021 by CODE, never by message. Until
    // database/migrations/phase8/004-holidays.sql is applied this is the
    // expected state, and the slots, conflicts and uncovered classes above
    // must keep working.
    if (isMissingTableError(error)) {
      return {
        holidays: [],
        error:
          "Holidays are not available on this environment yet — " +
          "database/migrations/phase8/004-holidays.sql has not been run. " +
          "Everything else on this page is unaffected.",
      };
    }
    return { holidays: [], error: "Could not load holidays for this week." };
  }
}

/**
 * Why a class at `at` cannot be booked, or null. Holidays that cannot be read
 * because the table is not migrated block nothing (the loader already says so).
 */
export async function closureProblem(input: {
  tutorId: string;
  studentId: string | null;
  at: Date;
  durationMinutes: number;
  zone: string;
}): Promise<string | null> {
  const end = new Date(input.at.getTime() + input.durationMinutes * 60_000);
  const { holidays } = await loadHolidays(input.tutorId, input.studentId ? [input.studentId] : [], input.at, end);
  const blocking = holidaysBlockingSession(
    { id: "candidate", scheduledAt: input.at, durationMinutes: input.durationMinutes, tutorId: input.tutorId, studentId: input.studentId },
    holidays,
  );
  if (blocking.length === 0) return null;
  return `${inZone(input.at, input.zone).label} (${input.zone}) falls inside a closure — ${describeHoliday(blocking[0]!)}`;
}
