/**
 * What the room saw, turned into an attendance proposal.
 *
 * Pure. Takes a room's event timeline and returns what it suggests each person
 * was — never writes anything, never decides anything final.
 *
 * ## The room proposes; a human disposes
 *
 * This is the single most important rule in the file and it is a deliberate
 * limit, not a missing feature. Phase 8's `markAttendanceAction` writes three
 * things in one transaction: the package's `sessionsUsed`, a tutor earnings
 * row in the ledger, and a notification to the family. So attendance that
 * wrote itself from presence data would **move money on an inference**.
 *
 * And the inference is genuinely unreliable. A student who joins, loses their
 * connection for forty minutes and rejoins for the last two has a join event,
 * a leave event and a rejoin — and did not have a lesson. A tutor whose
 * laptop dies at minute three looks, from the events alone, much like one who
 * taught the whole hour from a phone.
 *
 * So this module produces a **proposal with its evidence attached**, the
 * surface pre-fills the marks and shows the evidence, and a person confirms.
 * The one-tap interaction teacherplan §T3 asks for is preserved — it just
 * starts from the truth instead of a blank form.
 */

export type StudioAttendanceStatus = "present" | "absent" | "late" | "partial";

/** One person's presence, as the event stream recorded it. */
export type PresenceRecord = {
  userId: string;
  role: string;
  joinedAt?: Date | null;
  leftAt?: Date | null;
  rejoinCount?: number | null;
  /** Total seconds actually connected, summed across reconnects. */
  connectedSeconds?: number | null;
};

export type AttendanceProposal = {
  userId: string;
  role: string;
  status: StudioAttendanceStatus;
  /** 0-100. How much of the scheduled class this person was connected for. */
  coveragePercent: number;
  minutesLate: number;
  rejoins: number;
  /**
   * Why this proposal says what it says, in plain sentences.
   *
   * Shown next to the pre-filled mark, because an operator confirming a
   * money-moving decision needs to see what it was inferred from. A
   * pre-filled form with no evidence is just a default nobody reads.
   */
  evidence: string[];
  /**
   * True when the events are too thin or too contradictory to propose from.
   *
   * The surface must NOT pre-fill these — a blank is honest where a guess is
   * not. This is the case that exists because presence is unreliable.
   */
  uncertain: boolean;
};

/** Minutes after the start beyond which somebody counts as late. */
export const LATE_AFTER_MINUTES = 5;

/**
 * Coverage below which a join is "partial" rather than "present".
 *
 * Seventy per cent: a student who was there for forty of sixty minutes had
 * most of a lesson; one there for ten did not. The number is exported so it
 * can move without editing the rule — it is a judgement about teaching, not a
 * law, and the right value is whatever stops producing arguments.
 */
export const PRESENT_COVERAGE_PERCENT = 70;

/** Below this, a join is so brief it reads as absent with a blip. */
export const ABSENT_COVERAGE_PERCENT = 10;

/**
 * Reconnects beyond which the timeline is too fragmented to trust.
 *
 * Four separate drops is not a lesson with a hiccup, it is a connection that
 * never held — and the total-connected figure stops meaning "attended" once
 * the gaps outnumber the teaching.
 */
export const UNCERTAIN_ABOVE_REJOINS = 3;

function minutesBetween(a: Date, b: Date): number {
  return (b.getTime() - a.getTime()) / 60_000;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * What the room suggests this person was.
 *
 * `scheduledAt` and `durationMinutes` come from the class, not the room, so a
 * room that opened late does not make everybody late.
 */
export function proposeAttendance(
  record: PresenceRecord,
  session: { scheduledAt: Date; durationMinutes: number },
  now: Date,
): AttendanceProposal {
  const evidence: string[] = [];
  const rejoins = Math.max(0, record.rejoinCount ?? 0);
  const scheduledMinutes = Number.isFinite(session.durationMinutes)
    ? Math.max(1, session.durationMinutes)
    : 60;

  if (!record.joinedAt) {
    /**
     * Never joined. The one proposal that is nearly always right — and still
     * only a proposal, because "the room never saw them" and "they were not
     * there" differ when a browser fails to connect at all.
     */
    return {
      userId: record.userId,
      role: record.role,
      status: "absent",
      coveragePercent: 0,
      minutesLate: 0,
      rejoins: 0,
      evidence: ["The room never saw this person join."],
      uncertain: false,
    };
  }

  const minutesLate = Math.max(0, Math.round(minutesBetween(session.scheduledAt, record.joinedAt)));
  if (minutesLate > 0) evidence.push(`Joined ${minutesLate} minute(s) after the start.`);
  else evidence.push("Joined on time.");

  /**
   * Connected time, preferring what the client measured.
   *
   * `connectedSeconds` is summed across reconnects, so it is the only figure
   * that is right for a fragmented session. Falling back to join→leave would
   * count a forty-minute dropout as attendance, which is the exact failure
   * this module exists to avoid — so when it is missing the proposal is
   * marked uncertain rather than computed from the wrong number.
   */
  const measured = record.connectedSeconds != null && Number.isFinite(record.connectedSeconds);
  const endBoundary = record.leftAt ?? now;
  const spanMinutes = Math.max(0, minutesBetween(record.joinedAt, endBoundary));
  const connectedMinutes = measured ? Math.max(0, (record.connectedSeconds as number) / 60) : spanMinutes;

  const coveragePercent = clampPercent((connectedMinutes / scheduledMinutes) * 100);
  evidence.push(
    measured
      ? `Connected for about ${Math.round(connectedMinutes)} of ${scheduledMinutes} scheduled minutes (${coveragePercent}%).`
      : `In the room from join to leave for about ${Math.round(spanMinutes)} minutes — actual connected time was not measured.`,
  );

  if (rejoins > 0) evidence.push(`Reconnected ${rejoins} time(s).`);
  if (!record.leftAt) evidence.push("Never left — the room ended while they were still in it.");

  /**
   * Uncertain, and therefore not pre-filled.
   *
   * Two independent reasons: too many reconnects to call it a lesson, or no
   * measured connected time on a session that clearly had gaps. Both produce
   * a blank for a human to fill, which is honest; a confident wrong mark is
   * not, and it moves money.
   */
  const uncertain = rejoins > UNCERTAIN_ABOVE_REJOINS || (!measured && rejoins > 0);
  if (uncertain) {
    evidence.push(
      rejoins > UNCERTAIN_ABOVE_REJOINS
        ? "Too many reconnections to tell a lesson from a bad line — mark this one by hand."
        : "The connection dropped and total connected time was not recorded — mark this one by hand.",
    );
  }

  let status: StudioAttendanceStatus;
  if (coveragePercent < ABSENT_COVERAGE_PERCENT) status = "absent";
  else if (coveragePercent < PRESENT_COVERAGE_PERCENT) status = "partial";
  else if (minutesLate > LATE_AFTER_MINUTES) status = "late";
  else status = "present";

  return {
    userId: record.userId,
    role: record.role,
    status,
    coveragePercent,
    minutesLate,
    rejoins,
    evidence,
    uncertain,
  };
}

/**
 * Everybody in the room, proposed at once.
 *
 * Invisible observers are dropped entirely: an ops member watching a lesson is
 * not an attendee, and proposing a mark for them would put a staff member in a
 * family's attendance record.
 */
export function proposeRoomAttendance(
  records: readonly PresenceRecord[],
  session: { scheduledAt: Date; durationMinutes: number },
  now: Date,
  options: { invisibleUserIds?: readonly string[] } = {},
): AttendanceProposal[] {
  const hidden = new Set(options.invisibleUserIds ?? []);
  return records
    .filter((record) => !hidden.has(record.userId))
    .filter((record) => record.role === "tutor" || record.role === "student")
    .map((record) => proposeAttendance(record, session, now));
}

/**
 * Did this class happen at all?
 *
 * Used by the admin wall and by the Phase 6 escalation ("tutor has not joined
 * five minutes after the start"). Deliberately conservative: a class is only
 * "did not happen" when the room saw nobody, because the cost of saying a real
 * lesson never occurred is an argument with a family who were there.
 */
export function classDidNotHappen(records: readonly PresenceRecord[]): boolean {
  return records.every((record) => !record.joinedAt);
}

/**
 * How late the class actually started, in whole minutes, from the tutor's
 * first join. Never negative: a tutor in the room early is an on-time start.
 *
 * Recorded on `TeachingSession.lateStartMinutes` and read by the payout review
 * queue as a flag. It changes no pay by itself — a human decides that.
 */
export function lateStartMinutes(scheduledAt: Date, tutorJoinedAt: Date): number {
  return Math.max(0, Math.floor(minutesBetween(scheduledAt, tutorJoinedAt)));
}
