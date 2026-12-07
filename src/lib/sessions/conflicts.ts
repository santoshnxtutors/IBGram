/**
 * Does this class collide with one already booked?
 *
 * Pure. Takes the sessions, returns the clashes — no database, so the rule can
 * be tested exhaustively instead of being trusted.
 *
 * ## What counts as a conflict
 *
 * Two classes conflict when their time ranges OVERLAP. Back-to-back does not:
 * a 16:00-17:00 followed by a 17:00-18:00 is a normal teaching day and
 * refusing it would make the calendar unusable. The boundary is therefore
 * half-open — `[start, end)` — and that single decision is what separates
 * "overlapping" from "adjacent".
 *
 * A **buffer** widens each existing class by a few minutes on both sides, for
 * the travel or the break between them. With a buffer, back-to-back becomes a
 * conflict by design — which is correct for in-person teaching across a city
 * and wrong for online, so it is a parameter rather than a constant.
 */

export type SessionWindow = {
  id: string;
  /** UTC. Always UTC: see `./timezone.ts` for why that is not negotiable. */
  scheduledAt: Date;
  durationMinutes: number;
  /** A cancelled class does not hold its slot. */
  status?: string;
  tutorId?: string;
  studentId?: string | null;
};

/**
 * Statuses that RELEASE the slot. Everything else holds it.
 *
 * An allow-list of the free states, not of the busy ones. Those are the only
 * two statuses that mean "this time is available again" — a cancelled class
 * and one that has been moved elsewhere.
 *
 * The direction matters. Listing the BLOCKING statuses instead means any
 * status this module has not been taught about reads as free, so the day
 * somebody adds "pending-confirmation" the calendar starts quietly
 * double-booking tutors. Listing the free ones means a new status is treated
 * as busy until somebody decides otherwise — which is the safe way to be
 * wrong, because refusing a booking is recoverable in a click and
 * double-booking a tutor is discovered by two families at once.
 */
const RELEASES_SLOT = new Set(["cancelled", "rescheduled"]);

export function holdsItsSlot(session: { status?: string }): boolean {
  if (session.status === undefined) return true;
  return !RELEASES_SLOT.has(session.status);
}

export function endOf(session: SessionWindow): Date {
  return new Date(session.scheduledAt.getTime() + session.durationMinutes * 60_000);
}

/**
 * Do two windows overlap, given a buffer in minutes?
 *
 * Half-open comparison: `aStart < bEnd && bStart < aEnd`. With `<=` on either
 * side, two classes that merely touch would be reported as clashing, and a
 * tutor could not teach two lessons in a row.
 */
export function overlaps(a: SessionWindow, b: SessionWindow, bufferMinutes = 0): boolean {
  const pad = Math.max(0, bufferMinutes) * 60_000;

  const aStart = a.scheduledAt.getTime();
  const aEnd = endOf(a).getTime();
  const bStart = b.scheduledAt.getTime() - pad;
  const bEnd = endOf(b).getTime() + pad;

  return aStart < bEnd && bStart < aEnd;
}

export type Conflict = {
  /** The already-booked session that blocks this one. */
  with: SessionWindow;
  /** "tutor" — the same tutor is already teaching. "student" — likewise. */
  who: "tutor" | "student";
  reason: string;
};

/**
 * Every reason this session cannot be booked.
 *
 * Returns ALL of them rather than the first. A tutor rescheduling a week needs
 * to see every clash at once; reporting one, having it fixed, and then
 * reporting the next is how a five-minute job becomes twenty.
 *
 * A session never conflicts with ITSELF — the id check is what makes this
 * usable for an edit as well as a create. Without it, saving a session with
 * its time unchanged would always report a clash with the row being saved.
 */
export function findConflicts(
  candidate: SessionWindow,
  existing: readonly SessionWindow[],
  options: { bufferMinutes?: number } = {},
): Conflict[] {
  const buffer = options.bufferMinutes ?? 0;
  const out: Conflict[] = [];

  if (!Number.isFinite(candidate.durationMinutes) || candidate.durationMinutes <= 0) {
    return out;
  }

  for (const other of existing) {
    if (other.id === candidate.id) continue;
    if (!holdsItsSlot(other)) continue;
    if (!overlaps(candidate, other, buffer)) continue;

    const sameTutor = Boolean(candidate.tutorId) && candidate.tutorId === other.tutorId;
    const sameStudent = Boolean(candidate.studentId) && candidate.studentId === other.studentId;
    if (!sameTutor && !sameStudent) continue;

    out.push({
      with: other,
      who: sameTutor ? "tutor" : "student",
      reason: sameTutor
        ? "This tutor is already teaching then."
        : "This student already has a class then.",
    });
  }

  return out;
}

export type WeeklySlot = {
  /** 0 = Sunday, matching `Date.getUTCDay()` and `TutorAvailability.dayOfWeek`. */
  dayOfWeek: number;
  /** "16:00" */
  startTime: string;
  /** "18:00" */
  endTime: string;
  timezone?: string;
  isActive?: boolean;
  /** The slot applies from this date, and until the other if set. */
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
};

function minutesOf(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Does a weekly availability slot actually cover this session?
 *
 * Compared in the SLOT'S OWN zone, which is the part that is easy to get
 * wrong. A tutor in Delhi declaring "Tuesday 16:00-18:00" means Tuesday in
 * Delhi — and for a late-evening Gulf class, the same instant is already
 * Wednesday in UTC. Comparing UTC weekdays against an IST slot silently
 * reports every such class as outside the tutor's availability.
 */
export function slotCovers(
  slot: WeeklySlot,
  session: SessionWindow,
  localise: (instant: Date, zone: string | null | undefined) => { date: string; time: string },
): boolean {
  if (slot.isActive === false) return false;

  const start = minutesOf(slot.startTime);
  const end = minutesOf(slot.endTime);
  if (start === null || end === null || end <= start) return false;

  const sessionEnd = endOf(session);

  if (slot.effectiveFrom && session.scheduledAt < slot.effectiveFrom) return false;
  if (slot.effectiveTo && sessionEnd > slot.effectiveTo) return false;

  const localStart = localise(session.scheduledAt, slot.timezone);
  const localEnd = localise(sessionEnd, slot.timezone);

  // A class that runs past midnight local time leaves the slot's day entirely.
  if (localStart.date !== localEnd.date) return false;

  const [y, m, d] = localStart.date.split("-").map(Number);
  // `Date.UTC` on the LOCAL calendar date gives the local weekday — the point
  // is the date string, which is already in the slot's zone.
  const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  if (weekday !== slot.dayOfWeek) return false;

  const begin = minutesOf(localStart.time);
  const finish = minutesOf(localEnd.time);
  if (begin === null || finish === null) return false;

  return begin >= start && finish <= end;
}
