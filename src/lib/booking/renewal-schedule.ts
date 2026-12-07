import { holdsItsSlot, type SessionWindow } from "@/lib/sessions/conflicts";
import { planPackageSessions, type SlotCandidate } from "@/lib/sessions/schedule";
import { inZone, safeZone } from "@/lib/sessions/timezone";
import {
  coveredByAvailability,
  type AvailabilityException,
  type GridSlot,
} from "@/lib/tutor/availability";

/**
 * The weekly times a renewed package is taught in, and the classes they become.
 *
 * studentplan.md §S5: "buying a package immediately creates its sessions on the
 * timetable". The rule under that sentence is the one this file holds: **a
 * class is only ever created in a slot the family and the tutor have already
 * agreed.** Running the planner over the tutor's whole availability — what the
 * admin preview does, before an operator reads the result out to a parent —
 * would invent a timetable nobody agreed to, and the family finds out by being
 * marked absent from a class they never knew existed.
 *
 * So "agreed" means what the package being renewed was actually taught in: a
 * weekly time that held a class at least twice in its last four weeks. A
 * one-off make-up lesson is not an arrangement, and a pattern that stopped a
 * month ago is not one anybody is still keeping. Short of that, nothing is
 * created and the times are arranged with the tutor — an empty timetable is
 * honest, an invented one is not.
 *
 * Pure: the caller reads the rows, this decides. The placing is
 * `planPackageSessions`, the generator the admin bulk scheduler uses, fed only
 * the agreed slots — so the conflict rules are the ones already tested there.
 */

const WINDOW_DAYS = 28;
const MIN_REPEATS = 2;
const DAY_MS = 86_400_000;
const DAY_MINUTES = 24 * 60;

export type TaughtClass = {
  scheduledAt: Date;
  durationMinutes: number;
  status?: string;
};

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * The weekly slots these classes were held in, read in the tutor's zone.
 *
 * The zone is the tutor's because their availability grid is written in it: a
 * Delhi tutor's Tuesday 16:00 is the slot, whatever clock the family reads it
 * on. A class that runs past local midnight yields no slot, because
 * `slotCovers` could never place it again.
 */
export function agreedWeeklySlots(
  classes: readonly TaughtClass[],
  zone: string | null | undefined,
  now: Date,
): SlotCandidate[] {
  const tz = safeZone(zone);
  const held = classes.filter(
    (row) => holdsItsSlot(row) && Number.isFinite(row.scheduledAt.getTime()) && row.durationMinutes > 0,
  );
  if (held.length === 0) return [];

  const latest = Math.max(...held.map((row) => row.scheduledAt.getTime()));
  if (latest < now.getTime() - WINDOW_DAYS * DAY_MS) return [];

  const counted = new Map<string, { slot: SlotCandidate; count: number }>();
  for (const row of held) {
    if (row.scheduledAt.getTime() <= latest - WINDOW_DAYS * DAY_MS) continue;

    const local = inZone(row.scheduledAt, tz);
    const [hours, minutes] = local.time.split(":").map(Number);
    const start = hours! * 60 + minutes!;
    const end = start + row.durationMinutes;
    if (end >= DAY_MINUTES) continue;

    const [y, m, d] = local.date.split("-").map(Number);
    const dayOfWeek = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
    const key = `${dayOfWeek}|${local.time}|${row.durationMinutes}`;

    const entry = counted.get(key) ?? {
      slot: {
        dayOfWeek,
        startTime: local.time,
        endTime: clock(end),
        timezone: tz,
        durationMinutes: row.durationMinutes,
      },
      count: 0,
    };
    entry.count += 1;
    counted.set(key, entry);
  }

  return [...counted.values()]
    .filter((entry) => entry.count >= MIN_REPEATS)
    .map((entry) => entry.slot)
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
}

export type RenewalSchedule = {
  sessions: { scheduledAt: Date; durationMinutes: number }[];
  /** Bought and not placed. Arranged with the tutor, never dropped silently. */
  unplaced: number;
};

/**
 * The renewed package's classes, in the agreed slots and nowhere else.
 *
 * Every class must also sit inside the tutor's availability as it stands
 * today — `coveredByAvailability`, grid plus dated exceptions — because a slot
 * they taught in last month is not one they still offer if they have since
 * closed it. A tutor with no grid at all therefore gets nothing placed: their
 * hours are unknown, not open.
 *
 * ponytail: availability is checked after planning, so a week the tutor has
 * closed is reported unplaced rather than moved to the next free week, and
 * `TeachingHoliday` closures are not read — the admin bulk scheduler has the
 * same two limits. Give `planPackageSessions` a free-window predicate to fix
 * both in one place.
 */
export function renewalSchedule(input: {
  count: number;
  tutorId: string;
  studentId: string;
  agreed: readonly SlotCandidate[];
  grid: readonly GridSlot[];
  exceptions?: readonly AvailabilityException[];
  /** Everything already on the calendar for this tutor or this student. */
  existing: readonly SessionWindow[];
  from: Date;
  zone: string | null | undefined;
}): RenewalSchedule {
  const count = Math.max(0, Math.floor(input.count));
  if (count === 0 || input.agreed.length === 0) return { sessions: [], unplaced: count };

  const plan = planPackageSessions({
    count,
    tutorId: input.tutorId,
    studentId: input.studentId,
    slots: input.agreed,
    existing: input.existing,
    from: input.from,
    tutorTimezone: input.zone,
  });

  const availability = {
    tutorId: input.tutorId,
    timezone: safeZone(input.zone),
    grid: input.grid,
    exceptions: input.exceptions ?? [],
  };

  const sessions = plan.sessions
    .filter((proposed) =>
      coveredByAvailability(
        {
          id: "renewal",
          scheduledAt: proposed.scheduledAt,
          durationMinutes: proposed.durationMinutes,
          tutorId: input.tutorId,
        },
        availability,
      ),
    )
    .map((proposed) => ({ scheduledAt: proposed.scheduledAt, durationMinutes: proposed.durationMinutes }));

  return { sessions, unplaced: count - sessions.length };
}
