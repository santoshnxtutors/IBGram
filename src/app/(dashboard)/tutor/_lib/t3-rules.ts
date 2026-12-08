/**
 * T3 — the tutor's half of the teaching rules.
 *
 * Pure. No prisma, no `server-only`, no clock of its own — so the client
 * components under `/tutor/attendance` and `/tutor/schedule` can import it and
 * the tests can run it without a database.
 *
 * ## What is NOT here
 *
 * The rules themselves. `resolveAttendance`, `quoteCancellation`,
 * `findConflicts`, `checkBooking` and `windowsOn` already exist and are already
 * tested; nothing in this file re-derives any of them. What is here is the
 * tutor-side *shape* around them:
 *
 *   - `ownedSessionWhere` — the isolation rule, stated once (rule 6).
 *   - `attendanceChange`  — the DELTA that makes a double tap free (admin's
 *     `markAttendanceAction` computes the same delta inline; this is the same
 *     arithmetic over the same `resolveAttendance`, extracted so a thumb
 *     interaction can be tested).
 *   - `planBulkAttendance` — which rows a group mark actually touches.
 *   - `payEffect` — the sentence shown BEFORE a cancel is confirmed.
 *   - `buildParentReport` — the weekly summary, built from named fields only.
 */

import { type Money, round, toMoney, zero } from "@/lib/money/decimal";
import {
  ATTENDANCE_LABELS,
  resolveAttendance,
  type AttendanceOutcome,
  type AttendanceStatus,
} from "@/lib/sessions/attendance";
import type { CancellationQuote } from "@/lib/sessions/cancellation";
import { inZone, isValidTimeZone } from "@/lib/sessions/timezone";

/* -------------------------------------------------------------------------- */
/* 0 — the student's clock                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The class in the student's own zone, as a line under the tutor's (§8):
 * `"Their time 11:00–12:00 · London"`, with the day named when it differs.
 *
 * Null when the student has told us no zone (`StudentProfile.contactTimezone`
 * is the only student zone the schema has) or when theirs reads the same as
 * the tutor's at that instant. Offsets are asked per instant, never cached per
 * zone, so a class either side of a clock change moves by the hour it should.
 */
export function theirTime(
  startsAt: Date,
  endsAt: Date,
  tutorZone: string,
  studentZone: string | null | undefined,
): string | null {
  if (!studentZone || !isValidTimeZone(studentZone)) return null;
  const mine = inZone(startsAt, tutorZone);
  const start = inZone(startsAt, studentZone);
  if (start.offsetMinutes === mine.offsetMinutes) return null;

  const end = inZone(endsAt, studentZone);
  const place = studentZone.split("/").at(-1)?.replace(/_/g, " ") ?? studentZone;
  const day = start.date === mine.date ? "" : start.date > mine.date ? ", next day" : ", previous day";
  return `Their time ${start.time}–${end.time} · ${place}${day}`;
}

/* -------------------------------------------------------------------------- */
/* 0b — what needs the tutor (§4.6)                                           */
/* -------------------------------------------------------------------------- */

/** Each count as its own page reads it; null when that page could not be read. */
export type NeedsYouCounts = {
  registers: number | null;
  notes: number | null;
  homework: number | null;
  demos: number | null;
  verification: number | null;
};

export type NeedsYouItem = { key: keyof NeedsYouCounts; label: string; count: number; href: string };

const NEEDS_YOU: Array<{ key: keyof NeedsYouCounts; one: string; many: string; href: string }> = [
  { key: "demos", one: "family waiting for a demo answer", many: "families waiting for a demo answer", href: "/tutor/work" },
  { key: "registers", one: "class to mark attendance for", many: "classes to mark attendance for", href: "/tutor/attendance" },
  { key: "notes", one: "lesson note to write", many: "lesson notes to write", href: "/tutor/notes" },
  { key: "homework", one: "piece of homework to mark", many: "pieces of homework to mark", href: "/tutor/homework" },
  { key: "verification", one: "verification item needs you", many: "verification items need you", href: "/tutor/verification" },
];

/**
 * The work waiting on the tutor, most time-sensitive first: a family waiting
 * on an answer, then the register that moves money, then the write-ups. Only
 * what is actually waiting is listed; an unreadable count is left out rather
 * than shown as a confident zero.
 */
export function needsYou(counts: NeedsYouCounts): NeedsYouItem[] {
  return NEEDS_YOU.flatMap(({ key, one, many, href }) => {
    const count = counts[key];
    return count && count > 0 ? [{ key, count, href, label: count === 1 ? one : many }] : [];
  });
}

/* -------------------------------------------------------------------------- */
/* 1 — isolation                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The `where` for any class a tutor names from the URL or a form.
 *
 * Rule 6 in one function: a tutor must only ever see their own rows, so the
 * signed-in tutor's id is part of the lookup and never a check performed after
 * it. A foreign id and a deleted id then give the same answer — null — which
 * is the only answer that does not confirm the other class exists.
 *
 * It throws on a blank viewer rather than returning `{ id }`: a `where` that
 * quietly loses its scope matches every tutor's class, and the only safe
 * failure is a loud one.
 */
export function ownedSessionWhere(
  viewerTutorId: string,
  sessionId: string,
): { id: string; tutorId: string } {
  const tutorId = viewerTutorId?.trim() ?? "";
  if (!tutorId) throw new Error("No signed-in tutor — refusing to build an unscoped query.");
  const id = sessionId?.trim() ?? "";
  if (!id) throw new Error("No class id.");
  return { id, tutorId };
}

/* -------------------------------------------------------------------------- */
/* 2 — attendance, as a delta                                                 */
/* -------------------------------------------------------------------------- */

/** What is already recorded against a class. Null where nobody has marked. */
export type PriorMarks = {
  tutor: AttendanceStatus | null;
  student: AttendanceStatus | null;
};

export type AttendanceChange = {
  /** What the submitted marks mean. */
  outcome: AttendanceOutcome;
  /** What the previous marks meant, or null when nothing was recorded. */
  prior: AttendanceOutcome | null;
  /** −1, 0 or +1 sessions against the family's package. */
  consumeDelta: number;
  /** What to add to (or take back from) the tutor's earnings. Always Decimal. */
  earningsDelta: Money;
  /** True when a mark already existed: this is a correction, not a first mark. */
  isCorrection: boolean;
  /**
   * True when nothing at all changes.
   *
   * This is the property that makes the five-second thumb interaction safe: a
   * tutor who taps "Present" twice on a slow connection must not consume a
   * second session from the family's package or be paid twice for one hour.
   */
  noop: boolean;
};

/**
 * The difference between what is recorded and what was just tapped.
 *
 * Both readings go through `resolveAttendance`, so they cannot disagree about
 * what a pair of marks means — which is the whole reason the admin action
 * replays the prior marks rather than storing their consequences.
 *
 * `tutorHasAccount` exists because a tutor with no login has no `User` row, so
 * no `Attendance` row can point at them and their earlier status is not
 * recorded anywhere. In that case the submitted status stands in for the prior
 * one — the only assumption available, and the one that keeps a re-mark
 * idempotent.
 */
export function attendanceChange(input: {
  tutor: AttendanceStatus;
  student: AttendanceStatus;
  prior: PriorMarks;
  rate: Money | string | number;
  tutorHasAccount?: boolean;
}): AttendanceChange {
  const rate = toMoney(input.rate);
  const outcome = resolveAttendance({ tutor: input.tutor, student: input.student, tutorRate: rate });

  const priorStudent = input.prior.student;
  const priorTutor =
    input.prior.tutor ?? (input.tutorHasAccount === false ? input.tutor : null);

  const prior =
    priorStudent && priorTutor
      ? resolveAttendance({ tutor: priorTutor, student: priorStudent, tutorRate: rate })
      : null;

  const consumeDelta = (outcome.consumesSession ? 1 : 0) - (prior?.consumesSession ? 1 : 0);
  const earningsDelta = round(outcome.tutorEarns.minus(prior?.tutorEarns ?? zero()));

  return {
    outcome,
    prior,
    consumeDelta,
    earningsDelta,
    isCorrection: prior !== null,
    noop:
      prior !== null &&
      consumeDelta === 0 &&
      earningsDelta.isZero() &&
      prior.sessionStatus === outcome.sessionStatus,
  };
}

/* -------------------------------------------------------------------------- */
/* 3 — bulk attendance for a group class                                      */
/* -------------------------------------------------------------------------- */

export type BulkTarget = {
  id: string;
  studentName: string;
  /** The session's own status. */
  status: string;
  /** What the student is already marked as, if anything. */
  currentStudentMark: AttendanceStatus | null;
};

export type BulkPlan = {
  /** Rows the submit will actually write. */
  mark: BulkTarget[];
  /** Rows left alone, each with the sentence explaining why. */
  skip: Array<{ id: string; studentName: string; reason: string }>;
};

/**
 * Which of a group's classes one tap should change.
 *
 * Rows already carrying the submitted mark are skipped rather than rewritten,
 * so "mark all present" is idempotent at the set level the same way
 * `attendanceChange` is at the row level — a tutor who taps it twice because
 * the first tap looked slow does not file twenty corrections.
 *
 * A moved class is skipped with its reason stated. Silently dropping it would
 * leave the tutor believing they had marked a register they had not.
 */
export function planBulkAttendance(
  targets: readonly BulkTarget[],
  status: AttendanceStatus,
): BulkPlan {
  const plan: BulkPlan = { mark: [], skip: [] };

  for (const target of targets) {
    if (target.status === "rescheduled") {
      plan.skip.push({
        id: target.id,
        studentName: target.studentName,
        reason: "This class was moved — mark the class that replaced it.",
      });
      continue;
    }
    if (target.currentStudentMark === status) {
      plan.skip.push({
        id: target.id,
        studentName: target.studentName,
        reason: `Already ${ATTENDANCE_LABELS[status].toLowerCase()}.`,
      });
      continue;
    }
    plan.mark.push(target);
  }

  return plan;
}

/** The sentence under a bulk control, so the tutor knows what one tap will do. */
export function describeBulkPlan(plan: BulkPlan, status: AttendanceStatus): string {
  const label = ATTENDANCE_LABELS[status].toLowerCase();
  if (plan.mark.length === 0) {
    return plan.skip.length === 0
      ? "There is nobody to mark."
      : `Everybody is already ${label}.`;
  }
  const marked = `Marks ${plan.mark.length} ${plan.mark.length === 1 ? "student" : "students"} ${label}`;
  return plan.skip.length === 0
    ? `${marked}.`
    : `${marked}; ${plan.skip.length} left as ${plan.skip.length === 1 ? "it is" : "they are"}.`;
}

/* -------------------------------------------------------------------------- */
/* 4 — what cancelling does to the tutor's pay                                */
/* -------------------------------------------------------------------------- */

/** The only two reasons a tutor may give. A no-show is marked, not cancelled. */
export type TutorCancelReason = "tutor" | "student";

export type PayEffect = {
  /** What the family is charged, as a fixed-scale string. */
  familyFee: string;
  /** What the tutor is paid for the cancelled class. Always "0.00". */
  tutorPay: string;
  /**
   * What the tutor WOULD be paid by marking the class instead — i.e. the tutor
   * present and the student absent. Non-zero here is the figure a tutor gives
   * up by pressing Cancel on a class nobody joined.
   */
  insteadOfMarking: string;
  currency: string;
  /** Lines to render, in order, above the confirm button. */
  lines: string[];
};

/**
 * The effect on pay, stated before the button is pressed.
 *
 * The important sentence is the last one. A tutor who waited through an empty
 * class and then cancels it is paid nothing; the same class marked "I was
 * present, the student was absent" pays in full, because the hour was held.
 * Those two are one tap apart and the dashboard is the only thing that can say
 * so — and it has to say so BEFORE the cancel, not after it.
 *
 * The fee comes from the quote and is never recomputed here: one function
 * produces the figure shown and the figure charged, or they drift.
 */
export function payEffect(input: {
  quote: CancellationQuote;
  sessionValue: Money | string | number;
  currency: string;
  reason: TutorCancelReason;
}): PayEffect {
  const fee = round(toMoney(input.quote.fee));
  // The same rule the attendance control uses, so the two screens cannot quote
  // different figures for the same hour.
  const ifMarked = resolveAttendance({
    tutor: "present",
    student: "absent",
    tutorRate: input.sessionValue,
  }).tutorEarns;

  const lines = ["You are not paid for a class that does not happen."];

  lines.push(
    fee.isZero()
      ? `The family is not charged. ${input.quote.explanation}`
      : `The family is charged ${input.currency} ${fee.toFixed(2)}. ${input.quote.explanation}`,
  );

  if (input.reason === "student" && !ifMarked.isZero()) {
    lines.push(
      `If you were ready and nobody joined, close this and mark the class instead — present for you, absent for them pays you ${input.currency} ${ifMarked.toFixed(2)}.`,
    );
  }

  return {
    familyFee: fee.toFixed(2),
    tutorPay: zero().toFixed(2),
    insteadOfMarking: ifMarked.toFixed(2),
    currency: input.currency,
    lines,
  };
}

/* -------------------------------------------------------------------------- */
/* 5 — the parent report                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One class, as the parent report sees it.
 *
 * There is deliberately **no `privateNote` field on this type**. The report is
 * the one payload in T3 that leaves the tutor's own screens, and the schema
 * keeps the private half in its own column precisely so a parent-facing body
 * can be *built from named fields* rather than *filtered of* a spread. Adding
 * the field here, even unused, is the first half of the leak.
 */
export type ReportSession = {
  /** `YYYY-MM-DD` in the tutor's zone, for ordering and display. */
  date: string;
  subject: string;
  studentMark: AttendanceStatus | null;
  topicsCovered: string | null;
  homework: string | null;
  studentRating: number | null;
};

export type ParentReport = {
  headline: string;
  /** "Attended 3 of 4 classes." */
  attendanceLine: string;
  /** Topics, one line per class that has them. */
  topics: string[];
  /** Outstanding homework, one line each. */
  homework: string[];
  /** The average of the ratings given, to one decimal, or null. */
  averageRating: number | null;
  /** The whole thing as editable text. This is what is sent. */
  body: string;
};

const ATTENDED: ReadonlySet<AttendanceStatus> = new Set<AttendanceStatus>(["present", "late"]);

/**
 * The week, written up for a parent.
 *
 * Generated so the tutor edits rather than composes — a weekly report nobody
 * has to start from a blank box is a report that actually gets sent. Every
 * line is assembled from a named field; nothing is spread, and nothing reads a
 * property this module has not declared.
 */
export function buildParentReport(input: {
  studentName: string;
  from: string;
  to: string;
  sessions: readonly ReportSession[];
}): ParentReport {
  const taught = input.sessions.filter((s) => s.studentMark !== null);
  const attended = taught.filter((s) => ATTENDED.has(s.studentMark as AttendanceStatus));

  const headline = `${input.studentName} — ${input.from} to ${input.to}`;

  const attendanceLine =
    taught.length === 0
      ? "No classes have been marked for this week yet."
      : `Attended ${attended.length} of ${taught.length} ${taught.length === 1 ? "class" : "classes"}.`;

  const topics: string[] = [];
  const homework: string[] = [];
  const ratings: number[] = [];

  for (const session of input.sessions) {
    if (session.topicsCovered) topics.push(`${session.date} · ${session.subject}: ${session.topicsCovered}`);
    if (session.homework) homework.push(`${session.date}: ${session.homework}`);
    if (typeof session.studentRating === "number" && Number.isFinite(session.studentRating)) {
      ratings.push(session.studentRating);
    }
  }

  const averageRating =
    ratings.length === 0
      ? null
      : Math.round((ratings.reduce((sum, value) => sum + value, 0) / ratings.length) * 10) / 10;

  const body = [
    headline,
    "",
    attendanceLine,
    topics.length > 0 ? ["", "What we covered:", ...topics.map((line) => `- ${line}`)].join("\n") : "",
    homework.length > 0 ? ["", "Homework set:", ...homework.map((line) => `- ${line}`)].join("\n") : "",
    averageRating !== null ? `\nHow the week went, out of 5: ${averageRating}` : "",
  ]
    .filter((block) => block !== "")
    .join("\n")
    .trim();

  return { headline, attendanceLine, topics, homework, averageRating, body };
}
