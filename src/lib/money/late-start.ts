/**
 * Late starts against a payout statement. Pay is never changed automatically:
 * a draft payout whose period holds classes the tutor joined late is shown as
 * needing review, and the approver decides.
 */
export type LateStart = { tutorId: string; scheduledAt: Date; lateStartMinutes: number };

export function lateStartsFor(
  payout: { tutorId: string; periodStart: Date; periodEnd: Date },
  sessions: readonly LateStart[],
): LateStart[] {
  return sessions.filter(
    (s) =>
      s.tutorId === payout.tutorId &&
      s.lateStartMinutes > 0 &&
      s.scheduledAt.getTime() >= payout.periodStart.getTime() &&
      s.scheduledAt.getTime() <= payout.periodEnd.getTime(),
  );
}

/** "" when nothing to flag, so it can be appended to an existing line. */
export function lateStartNote(late: readonly LateStart[]): string {
  if (late.length === 0) return "";
  const minutes = late.reduce((sum, s) => sum + s.lateStartMinutes, 0);
  return ` · REVIEW: ${late.length} late start${late.length === 1 ? "" : "s"} (${minutes} min total)`;
}
