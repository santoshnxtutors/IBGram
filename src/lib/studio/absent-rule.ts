/**
 * Who counts as "the tutor has not joined". Pure, so it is tested without a
 * database; `absent-tutor.ts` applies it to the rows the scheduler reads.
 */

/** The waiting room tells the student the same thing at the same moment. */
export const ABSENT_AFTER_MINUTES = 5;
/** Past this, the class is history, not an emergency. */
export const ABSENT_LOOKBACK_MINUTES = 60;

export type AbsentCandidate = {
  status: string;
  mode: string;
  scheduledAt: Date;
  /** When the tutor was last in the Studio room, or null if never (`lastSeenByRoom`). */
  tutorSeenAt: Date | null;
};

export function tutorIsAbsent(session: AbsentCandidate, now: Date): boolean {
  if (session.status !== "scheduled" || session.mode !== "online") return false;
  // Since the start, not ever: a tutor can be in early and gone again by then,
  // and a class that was moved keeps the room of its first time.
  if (session.tutorSeenAt && session.tutorSeenAt >= session.scheduledAt) return false;
  const late = now.getTime() - session.scheduledAt.getTime();
  return late >= ABSENT_AFTER_MINUTES * 60_000 && late <= ABSENT_LOOKBACK_MINUTES * 60_000;
}
