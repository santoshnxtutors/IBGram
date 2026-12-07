import { JOIN_WINDOW_MS } from "@/components/student";
import type { StudentClass } from "@/lib/student/classes-loader";
import type { ClassRowStatus } from "@/components/student";

/**
 * What each class row SAYS — the four decisions, as pure functions.
 *
 * Pulled out of `ClassesBoard` because they are the only part of this phase
 * that can be wrong in a way nobody notices: a row that says *Missed* about a
 * class a student attended is a sentence a parent believes, and no typecheck
 * or render test can see it. `__tests__/row-state.test.ts` pins them.
 *
 * Every one takes `now`. None reads a clock of its own, so the page's single
 * instant decides every row and two rows cannot disagree.
 */

/**
 * How long after the start we will say nobody has turned up.
 *
 * studentplan.md §S2: *"a 'your tutor hasn't joined' state after 5 minutes"*.
 * Late enough that a tutor stuck in a lift has not been reported, early enough
 * that most of the lesson can still be rescued.
 */
export const NOBODY_JOINED_AFTER_MS = 5 * 60_000;

export const endOf = (row: StudentClass): number =>
  row.scheduledAt.getTime() + Math.max(1, row.durationMinutes) * 60_000;

/**
 * What the row says about this class.
 *
 * The ORDER is the whole content of this function:
 *
 *   1. A cancellation is a cancellation, whatever else is recorded.
 *   2. A recorded `Attendance` mark beats every inference below it, because it
 *      is the only one of these that somebody actually asserted. `late` counts
 *      as attended — the class happened and the student was in it.
 *   3. `completed` means the tutor closed the class as delivered, and a tutor
 *      who taught to an empty room marks `no_show` instead. So it is read as
 *      attended rather than guessed at.
 *   4. A class whose end has passed with NOTHING recorded says **Not
 *      confirmed**, not *Missed* and not *Attended*. Nobody has said what
 *      happened, and both of the other words would be this page inventing the
 *      answer. The row's own wording — "Not confirmed" — is exactly true.
 */
export function statusOf(row: StudentClass, now: number): ClassRowStatus {
  if (row.status === "cancelled" || row.status === "rescheduled") return "cancelled";
  if (row.attendance === "present" || row.attendance === "late") return "attended";
  if (row.attendance === "absent" || row.attendance === "excused") return "missed";
  if (row.status === "completed") return "attended";
  if (row.status === "no_show") return "missed";
  if (row.status === "requested") return "unconfirmed";

  const start = row.scheduledAt.getTime();
  if (now >= start - JOIN_WINDOW_MS && now < endOf(row)) return "live";
  if (now >= endOf(row)) return "unconfirmed";
  return "scheduled";
}

/**
 * Joinable from T−10m until the class is over, and only into the Studio.
 *
 * `JOIN_WINDOW_MS` is the component set's constant, not a second copy of ten
 * minutes: the join button here and the one on the Home hero have to open at
 * the same moment, or a student taps one and is refused by the other.
 */
export const joinable = (row: StudentClass, now: number): boolean =>
  row.studioSessionId !== null &&
  row.status !== "cancelled" &&
  now >= row.scheduledAt.getTime() - JOIN_WINDOW_MS &&
  now < endOf(row);

/**
 * Is the classroom empty, and do we actually know that?
 *
 * `hasStudioRoom` is what separates a fact from a guess. With a room we know
 * whether the tutor joined, because `StudioParticipant.joinedAt` says so, and
 * the state can be worded as the fact it is. On a Meet class there is no such
 * row, so the state still appears — the student is still sitting alone — but
 * it is worded as the clock ("this started twelve minutes ago") and never as a
 * claim about where the tutor is.
 *
 * `startedAt` is checked too: a tutor who started the class and dropped out of
 * the room has turned up, and telling the student otherwise sends them to
 * support about a class that is running.
 */
export function nobodyJoined(row: StudentClass, now: number): "known" | "unknown" | null {
  const live = row.kind === "demo" ? row.status === "confirmed" : row.status === "scheduled";
  if (!live) return null;

  const start = row.scheduledAt.getTime();
  if (now < start + NOBODY_JOINED_AFTER_MS || now >= endOf(row)) return null;
  if (row.startedAt || row.tutorJoinedAt) return null;

  return row.hasStudioRoom ? "known" : "unknown";
}
