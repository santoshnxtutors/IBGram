import { type Money, multiply, round, toMoney, zero } from "@/lib/money/decimal";

/**
 * What marking attendance actually means.
 *
 * The plan's "Done when" says *attendance updates three things at once*: the
 * sessions remaining on the package, the tutor's earnings, and the parent's
 * notification. Those three must agree, and the only way to guarantee that is
 * for one function to decide all three and for the caller to apply the result
 * in a single transaction.
 *
 * Pure, so every combination can be tested. The combinations are the point:
 * "tutor present, student absent" is not the same as "both absent", and
 * neither is the same as "tutor absent" — and each pays, consumes and notifies
 * differently.
 */

export type AttendanceStatus = "present" | "absent" | "late" | "excused";

export const ATTENDANCE_STATUSES: readonly AttendanceStatus[] = [
  "present",
  "absent",
  "late",
  "excused",
];

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === "string" && (ATTENDANCE_STATUSES as readonly string[]).includes(value);
}

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  present: "Present",
  absent: "Absent",
  late: "Late",
  excused: "Excused",
};

export type AttendancePolicy = {
  /**
   * Does a student who simply did not turn up still consume the session?
   *
   * Yes by default, and it is the fair answer: the tutor was there, the hour
   * was held, and the alternative is a family who can no-show indefinitely at
   * no cost while the tutor is paid nothing for the time they reserved.
   */
  absentStudentConsumesSession: boolean;
  /** And is the tutor still paid for it? */
  absentStudentPaysTutor: boolean;
  /**
   * An EXCUSED absence — illness, a bereavement, something operations
   * accepted. Neither consumed nor charged by default: that is what makes it
   * different from an absence, and a system that cannot express the
   * difference forces staff to choose between a lie and an injustice.
   */
  excusedConsumesSession: boolean;
  excusedPaysTutor: boolean;
};

export const DEFAULT_ATTENDANCE_POLICY: AttendancePolicy = {
  absentStudentConsumesSession: true,
  absentStudentPaysTutor: true,
  excusedConsumesSession: false,
  excusedPaysTutor: false,
};

export type AttendanceOutcome = {
  /** Should the package's `sessionsUsed` go up by one? */
  consumesSession: boolean;
  /** What the tutor earns for this class. Always a Decimal. */
  tutorEarns: Money;
  /** Should the family be told? */
  notifyParent: boolean;
  /** The notification's wording, or null when there is nothing to send. */
  parentMessage: string | null;
  /** The status the session itself should end up in. */
  sessionStatus: "completed" | "no_show" | "cancelled";
  /** A sentence for the audit row, so a correction has a stated reason. */
  explanation: string;
};

/**
 * Decide everything that follows from one set of marks.
 *
 * `tutorRate` is what the tutor earns for a delivered class, in the business's
 * own currency. Passed in rather than looked up, so this stays pure and the
 * caller — which already has the package and the commission rule in hand —
 * does not pay a second query.
 */
export function resolveAttendance(input: {
  tutor: AttendanceStatus;
  student: AttendanceStatus;
  tutorRate: Money | string | number;
  policy?: AttendancePolicy;
}): AttendanceOutcome {
  const policy = input.policy ?? DEFAULT_ATTENDANCE_POLICY;
  const rate = toMoney(input.tutorRate);

  /**
   * The tutor did not turn up. Nothing else matters.
   *
   * Checked first, and separately from everything below, because a family
   * must never be charged for a class their tutor missed — and a
   * decision table that evaluates the student's status first will eventually
   * be edited into doing exactly that.
   */
  if (input.tutor === "absent") {
    return {
      consumesSession: false,
      tutorEarns: zero(),
      notifyParent: true,
      parentMessage:
        "Your tutor could not attend this class. The session has not been used and you have not been charged — we will arrange a replacement.",
      sessionStatus: "cancelled",
      explanation: "Tutor absent: session not consumed, tutor not paid, family notified.",
    };
  }

  // Tutor excused — agreed in advance. Same outcome for the family, different
  // record for the tutor's reliability score.
  if (input.tutor === "excused") {
    return {
      consumesSession: false,
      tutorEarns: zero(),
      notifyParent: true,
      parentMessage:
        "This class was cancelled by the tutor in advance. The session has not been used and you have not been charged.",
      sessionStatus: "cancelled",
      explanation: "Tutor excused: session not consumed, tutor not paid, family notified.",
    };
  }

  if (input.student === "excused") {
    return {
      consumesSession: policy.excusedConsumesSession,
      tutorEarns: policy.excusedPaysTutor ? round(rate) : zero(),
      notifyParent: false,
      parentMessage: null,
      sessionStatus: "cancelled",
      explanation: policy.excusedConsumesSession
        ? "Student excused: session consumed under the current policy."
        : "Student excused: session not consumed and not charged.",
    };
  }

  if (input.student === "absent") {
    return {
      consumesSession: policy.absentStudentConsumesSession,
      tutorEarns: policy.absentStudentPaysTutor ? round(rate) : zero(),
      notifyParent: true,
      parentMessage:
        "Your child did not join this class. The tutor was present, so the session has been used. " +
        "Please let us know if something went wrong.",
      sessionStatus: "no_show",
      explanation: "Student absent with the tutor present: session consumed, tutor paid, family notified.",
    };
  }

  /**
   * Both there. The ordinary case, and the only one that pays in full.
   *
   * `late` counts as attended: the class happened, the tutor taught it, and a
   * student arriving ten minutes in has not had a free lesson. Lateness is
   * recorded on the row and feeds the quality score — it is a signal, not a
   * refund.
   */
  const bothLate = input.tutor === "late" || input.student === "late";

  return {
    consumesSession: true,
    tutorEarns: round(rate),
    notifyParent: false,
    parentMessage: null,
    sessionStatus: "completed",
    explanation: bothLate
      ? "Class delivered with a late arrival recorded: session consumed and tutor paid in full."
      : "Class delivered: session consumed and tutor paid in full.",
  };
}

/**
 * An attendance band, for the quality score.
 *
 * Returns null below a minimum number of classes. A tutor with one absence out
 * of one class is not a 0% attender — they are a tutor nobody has enough
 * information about, and a score that cannot say so will rank them below
 * somebody genuinely worse.
 */
export function attendanceBand(input: {
  attended: number;
  total: number;
  minimumForScore?: number;
}): { rate: number; band: "excellent" | "good" | "watch" | "poor" } | null {
  const minimum = input.minimumForScore ?? 5;
  if (input.total < minimum || input.total <= 0) return null;

  const rate = Math.round((input.attended / input.total) * 100);

  if (rate >= 95) return { rate, band: "excellent" };
  if (rate >= 85) return { rate, band: "good" };
  if (rate >= 70) return { rate, band: "watch" };
  return { rate, band: "poor" };
}

/**
 * How much of a package is left, after this mark.
 *
 * Clamped at zero: `sessionsUsed` can legitimately exceed `sessionsTotal` when
 * a class is taught on credit, and a negative "remaining" renders as "-2
 * sessions left", which is not a thing anybody can act on.
 */
export function sessionsRemaining(pkg: { sessionsTotal: number; sessionsUsed: number }): number {
  return Math.max(0, pkg.sessionsTotal - pkg.sessionsUsed);
}

/** Is this the point at which the family should be warned the package is ending? */
export function isRunningLow(
  pkg: { sessionsTotal: number; sessionsUsed: number },
  threshold = 2,
): boolean {
  const left = sessionsRemaining(pkg);
  // Exactly at the threshold, not below it: warning at "2 left" gives a family
  // two classes to decide in. Warning at "1 left" gives them one.
  return left > 0 && left <= threshold;
}

/** Total earnings across a set of marks, for the tutor's statement. */
export function sumEarnings(outcomes: readonly AttendanceOutcome[]): Money {
  return outcomes.reduce((total, outcome) => round(total.plus(outcome.tutorEarns)), zero());
}

/** Apply a commission percentage to what a tutor earned. */
export function afterCommission(gross: Money, commissionPercent: Money | string | number): Money {
  const percent = toMoney(commissionPercent);
  return round(gross.minus(round(multiply(gross, percent.dividedBy(100)))));
}
