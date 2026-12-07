import {
  type SessionWindow,
  type WeeklySlot,
  endOf,
  findConflicts,
  slotCovers,
} from "./conflicts";
import { fromZone, inZone, safeZone } from "./timezone";

/**
 * Turn a paid package into a calendar.
 *
 * The plan's first "Done when" for Phase 8: *a paid package auto-generates
 * conflict-free sessions*. A family buys twelve lessons; somebody has to put
 * twelve classes on a calendar without double-booking the tutor, without
 * landing outside the tutor's declared hours, and without silently producing
 * eleven and calling it done.
 *
 * Pure: takes the slots and the existing sessions, returns the proposal. No
 * database, so every edge can be tested — and the edges are where this gets
 * expensive, because a wrong class is a family turning up to an empty room.
 */

export type SlotCandidate = WeeklySlot & { durationMinutes?: number };

export type ProposedSession = {
  /** UTC, like every stored session time. */
  scheduledAt: Date;
  durationMinutes: number;
  /** Rendered in the tutor's own zone, for the confirmation screen. */
  tutorLocal: string;
  /** And in the student's, which is usually a different clock time. */
  studentLocal: string;
};

export type SchedulePlan = {
  sessions: ProposedSession[];
  /**
   * How many of the requested sessions could NOT be placed.
   *
   * Reported rather than quietly producing a short plan. "You asked for 12 and
   * I found 9" is actionable; silently scheduling 9 is discovered weeks later
   * when a family asks where their last three lessons went.
   */
  unplaced: number;
  /** Why, in a sentence an operator can act on. */
  note: string | null;
};

/** How far ahead to look before giving up. */
const MAX_WEEKS = 26;

/**
 * Build a conflict-free schedule for `count` sessions.
 *
 * Walks forward week by week through the tutor's active slots, taking the
 * first time in each that collides with nothing. Each accepted session is
 * added to the set the next one is checked against — otherwise the plan would
 * happily schedule all twelve classes into the same Tuesday slot, each one
 * individually free of the *existing* calendar and all of them on top of each
 * other.
 */
export function planPackageSessions(input: {
  count: number;
  tutorId: string;
  studentId: string | null;
  /** The tutor's weekly availability. */
  slots: readonly SlotCandidate[];
  /** Everything already on the calendar for this tutor and student. */
  existing: readonly SessionWindow[];
  /** Start looking from here. */
  from: Date;
  defaultDurationMinutes?: number;
  bufferMinutes?: number;
  /** For rendering the preview. */
  tutorTimezone?: string | null;
  studentTimezone?: string | null;
}): SchedulePlan {
  const wanted = Math.floor(input.count);
  if (!Number.isFinite(wanted) || wanted <= 0) {
    return { sessions: [], unplaced: 0, note: "This package has no sessions to schedule." };
  }

  const active = input.slots.filter((slot) => slot.isActive !== false);
  if (active.length === 0) {
    return {
      sessions: [],
      unplaced: wanted,
      note: "This tutor has no availability set, so nothing can be scheduled. Add weekly slots first.",
    };
  }

  const duration = input.defaultDurationMinutes ?? 60;
  const buffer = input.bufferMinutes ?? 0;
  const tutorZone = safeZone(input.tutorTimezone);
  const studentZone = safeZone(input.studentTimezone ?? input.tutorTimezone);

  const placed: ProposedSession[] = [];
  // Accepted proposals join the set the next candidate is tested against.
  const taken: SessionWindow[] = [...input.existing];

  // Start from the day AFTER `from`, so a package bought at 3pm does not try
  // to schedule its first class at 2pm the same day.
  const cursor = new Date(input.from.getTime());
  cursor.setUTCHours(0, 0, 0, 0);
  cursor.setUTCDate(cursor.getUTCDate() + 1);

  for (let day = 0; day < MAX_WEEKS * 7 && placed.length < wanted; day += 1) {
    const dayStart = new Date(cursor.getTime() + day * 86_400_000);

    for (const slot of active) {
      if (placed.length >= wanted) break;

      // The slot's weekday is in the slot's OWN zone, so the candidate date
      // has to be read there too. A Delhi tutor's "Wednesday" is not the same
      // set of instants as Wednesday in UTC.
      const local = inZone(dayStart, slot.timezone ?? tutorZone);
      const [y, m, d] = local.date.split("-").map(Number);
      const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
      if (weekday !== slot.dayOfWeek) continue;

      const startsAt = fromZone({ date: local.date, time: slot.startTime }, slot.timezone ?? tutorZone);
      // A local time that does not exist — the hour a spring-forward skips.
      if (!startsAt) continue;
      if (startsAt <= input.from) continue;

      const candidate: SessionWindow = {
        id: `proposed-${placed.length}`,
        scheduledAt: startsAt,
        durationMinutes: slot.durationMinutes ?? duration,
        tutorId: input.tutorId,
        studentId: input.studentId,
        status: "scheduled",
      };

      // Must sit inside the declared slot, not merely start in it.
      if (!slotCovers(slot, candidate, (instant, zone) => inZone(instant, zone))) continue;

      if (findConflicts(candidate, taken, { bufferMinutes: buffer }).length > 0) continue;

      taken.push(candidate);
      placed.push({
        scheduledAt: startsAt,
        durationMinutes: candidate.durationMinutes,
        tutorLocal: inZone(startsAt, tutorZone).label,
        studentLocal: inZone(startsAt, studentZone).label,
      });
    }
  }

  const unplaced = wanted - placed.length;

  return {
    sessions: placed,
    unplaced,
    note:
      unplaced > 0
        ? `Only ${placed.length} of ${wanted} sessions could be placed in the next ${MAX_WEEKS} weeks. ` +
          `The tutor's availability is too narrow or too full — widen it, or schedule the rest by hand.`
        : null,
  };
}

/**
 * Does this proposal still hold?
 *
 * Between previewing a schedule and confirming it, somebody else may have
 * booked the tutor. Re-checking at save time against the live calendar is the
 * difference between a race and a refusal — and a preview that was correct
 * when it was drawn is not a promise that it is correct when it is pressed.
 */
export function stillFree(
  proposals: readonly ProposedSession[],
  tutorId: string,
  studentId: string | null,
  existing: readonly SessionWindow[],
  bufferMinutes = 0,
): { ok: boolean; clashes: ProposedSession[] } {
  const clashes: ProposedSession[] = [];
  const taken = [...existing];

  for (const [index, proposal] of proposals.entries()) {
    const candidate: SessionWindow = {
      id: `check-${index}`,
      scheduledAt: proposal.scheduledAt,
      durationMinutes: proposal.durationMinutes,
      tutorId,
      studentId,
      status: "scheduled",
    };
    if (findConflicts(candidate, taken, { bufferMinutes }).length > 0) {
      clashes.push(proposal);
      continue;
    }
    taken.push(candidate);
  }

  return { ok: clashes.length === 0, clashes };
}

/** The last instant a plan covers, for "this package runs until…". */
export function planEndsAt(plan: SchedulePlan): Date | null {
  const last = plan.sessions.at(-1);
  if (!last) return null;
  return endOf({
    id: "last",
    scheduledAt: last.scheduledAt,
    durationMinutes: last.durationMinutes,
  });
}
