import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import type { SessionWindow } from "@/lib/sessions/conflicts";
import { isHolidayScope } from "@/lib/sessions/holidays";
import { inZone, safeZone } from "@/lib/sessions/timezone";
import { DEMO_MINUTES } from "@/lib/studio/demo-booking";
import { isMissingSchema } from "@/lib/student/payments";
import type { AvailabilityInput, GridSlot } from "@/lib/tutor/availability";

/**
 * A tutor's real hours and what already holds them, as `checkBooking` reads
 * them. Shared by `bookDemo` (one instant) and the student's self-serve
 * reschedule (the next fortnight), so both book against the same rules.
 *
 * Not in a `"use server"` file on purpose: every export there is a public
 * endpoint, and these take ids that must come from the session.
 */

/**
 * The weekly grid as stored, the exceptions written for the local dates
 * between `from` and `to` (in the tutor's zone), and every closure that
 * applies — the platform's, the tutor's own leave and this family's time
 * away. `windowsOn` cuts the closures out, so leaving them off reads a closed
 * day as open. Read outside any transaction: none of it is what two families
 * race for.
 */
export async function openHoursBetween(
  tutorId: string,
  studentId: string,
  from: Date,
  to: Date,
): Promise<AvailabilityInput & { timezone: string; grid: GridSlot[] }> {
  const grid = await prisma.tutorAvailability.findMany({
    where: { tutorId, isActive: true },
    orderBy: { createdAt: "asc" },
    select: {
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      timezone: true,
      isActive: true,
      effectiveFrom: true,
      effectiveTo: true,
    },
  });

  // The tutor's zone, from the row `tutorScope` derives it from.
  const timezone = safeZone(grid[0]?.timezone);
  const fromDate = inZone(from, timezone).date;
  const toDate = inZone(to, timezone).date;

  const [exceptions, holidays] = await Promise.all([
    prisma.tutorAvailabilityException
      .findMany({
        where: {
          tutorId,
          date: { gte: new Date(`${fromDate}T00:00:00.000Z`), lte: new Date(`${toDate}T00:00:00.000Z`) },
        },
        select: { id: true, date: true, kind: true, startTime: true, endTime: true, timezone: true },
      })
      // An unmigrated table holds no rows, which is an answer, not a fault.
      .catch((error: unknown) => (isMissingSchema(error) ? [] : Promise.reject(error))),
    prisma.teachingHoliday
      .findMany({
        where: {
          isActive: true,
          OR: [{ scope: "platform" }, { scope: "tutor", tutorId }, { scope: "student", studentId }],
          startDate: { lte: toDate },
          endDate: { gte: fromDate },
        },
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
      })
      .catch((error: unknown) => (isMissingSchema(error) ? [] : Promise.reject(error))),
  ]);

  return {
    tutorId,
    timezone,
    grid: grid.map((slot) => ({ ...slot, timezone: safeZone(slot.timezone) })),
    exceptions: exceptions.map((row) => ({
      id: row.id,
      // `@db.Date` arrives as UTC midnight of the stored day.
      date: row.date.toISOString().slice(0, 10),
      // A CHECK holds this to open|closed. Anything else reads as closed, the
      // direction that refuses rather than books.
      kind: row.kind === "open" ? ("open" as const) : ("closed" as const),
      startTime: row.startTime,
      endTime: row.endTime,
      timezone: row.timezone,
    })),
    holidays: holidays.map((row) => ({
      ...row,
      // The `where` asks for three scopes, so this is the cast and not a rule.
      scope: isHolidayScope(row.scope) ? row.scope : ("platform" as const),
      timezone: safeZone(row.timezone),
    })),
  };
}

/**
 * Everything already holding this tutor's or this family's time in a range.
 *
 * Classes, and the confirmed demos with no class behind them — the older Meet
 * bookings, which are on the tutor's calendar as surely as a class is. A demo
 * that has a class is counted once, through the class. Pass a transaction
 * client to read it under the tutor-row lock.
 */
export async function bookedBetween(
  tx: Prisma.TransactionClient,
  ids: { tutorId: string; tutorUserId: string; studentId: string },
  range: { gte: Date; lt: Date },
): Promise<SessionWindow[]> {
  const classes = await tx.teachingSession.findMany({
    where: { scheduledAt: range, OR: [{ tutorId: ids.tutorId }, { studentId: ids.studentId }] },
    select: { id: true, scheduledAt: true, durationMinutes: true, status: true, tutorId: true, studentId: true },
    take: 500,
  });
  const demos = await tx.demoBooking.findMany({
    where: {
      status: "confirmed",
      scheduledAt: range,
      teachingSessions: { none: {} },
      OR: [{ tutorId: ids.tutorUserId }, { studentId: ids.studentId }],
    },
    select: { id: true, scheduledAt: true, tutorId: true, studentId: true },
    take: 200,
  });

  return [
    ...classes,
    ...demos.map((demo) => ({
      id: demo.id,
      scheduledAt: demo.scheduledAt,
      durationMinutes: DEMO_MINUTES,
      // `DemoBooking.tutorId` is a User id and the candidate's is a Tutor id:
      // translated, or this tutor's own Meet demo would never read as a clash.
      tutorId: demo.tutorId === ids.tutorUserId ? ids.tutorId : undefined,
      studentId: demo.studentId,
    })),
  ];
}
