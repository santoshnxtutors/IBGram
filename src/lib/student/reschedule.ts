/**
 * The free times a student can move a class to, from the tutor's real hours.
 *
 * Pure, so the rule can be tested without a database: a slot is offered only
 * if `checkBooking` — the same check `bookDemo` and the confirm step run —
 * passes for it, with the class being moved left out of the clash list (it
 * cannot clash with itself).
 */
import type { SessionWindow } from "@/lib/sessions/conflicts";
import { inZone } from "@/lib/sessions/timezone";
import { checkBooking, windowsOn, type AvailabilityInput } from "@/lib/tutor/availability";

const DAY_MS = 86_400_000;

export const RESCHEDULE_DAYS = 14;
/** Starts are offered on the half hour inside each open window. */
const STEP_MS = 30 * 60_000;
/** No slot sooner than this: nobody can be told about a class in ten minutes. */
const LEAD_MS = 2 * 3_600_000;
const MAX_SLOTS = 60;

export function freeSlots(input: {
  hours: AvailabilityInput;
  booked: readonly SessionWindow[];
  /** The class being moved. */
  klass: { id: string; durationMinutes: number; tutorId: string; studentId: string };
  now: Date;
  days?: number;
}): Date[] {
  const { hours, klass, now } = input;
  const days = input.days ?? RESCHEDULE_DAYS;
  const earliest = now.getTime() + LEAD_MS;
  const latest = now.getTime() + days * DAY_MS;
  const booked = input.booked.filter((row) => row.id !== klass.id);
  const length = klass.durationMinutes * 60_000;

  const seen = new Set<number>();
  const out: Date[] = [];
  let date = inZone(now, hours.timezone).date;
  for (let day = 0; day <= days && out.length < MAX_SLOTS; day += 1) {
    for (const open of windowsOn(hours, date)) {
      for (let start = open.start.getTime(); start + length <= open.end.getTime(); start += STEP_MS) {
        if (start < earliest || start > latest || seen.has(start)) continue;
        seen.add(start);
        const candidate: SessionWindow = {
          id: klass.id,
          scheduledAt: new Date(start),
          durationMinutes: klass.durationMinutes,
          tutorId: klass.tutorId,
          studentId: klass.studentId,
        };
        if (checkBooking(candidate, hours, { booked }).ok) out.push(candidate.scheduledAt);
      }
    }
    date = new Date(Date.parse(`${date}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);
  }
  return out.sort((a, b) => a.getTime() - b.getTime()).slice(0, MAX_SLOTS);
}
