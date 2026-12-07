/**
 * Assigning a tutor to a student, for a period.
 *
 * ## Why this is not a new table
 *
 * `/admin/accounts` used to do two things: create a login, and "pair" two
 * people into a chat. Neither is an assignment. A pairing says *these two may
 * message each other*; it carries no subject, no session count, no rate and no
 * end date, so nothing downstream can answer "how many lessons does this
 * student have left with this tutor, and until when" — which is the only
 * question an operator actually asks.
 *
 * `TuitionPackage` already holds exactly that: a student, a tutor, a subject,
 * a session count, a rate, a start and an expiry, with
 * `TeachingSession.packageId` pointing at it. So an assignment IS a
 * `TuitionPackage`, with `assignedById` / `assignedAt` / `assignmentNote` set
 * to record that an operator made it rather than a student buying it. A second
 * `Assignment` model would be the same five columns under a different name,
 * and then every balance in the product would have two places to read it from.
 *
 * ## Pure, and it never throws
 *
 * Every refusal comes back from `assignmentProblems()` as a sentence an
 * operator can act on, because a half-built draft is the NORMAL state of a
 * form somebody is still filling in — throwing on it would mean the quote
 * preview could not be rendered until the form was already valid.
 *
 * The money is never computed here. `quotePlan()` prices a catalogue plan and
 * `packageQuote()` prices a custom shape; this module only decides which to
 * ask and what to do with the answer.
 */

import { hasUsableRate, planById, quotePlan, type Plan, type TutorRate } from "@/lib/booking/plans";
import { packageQuote, type PackageQuote } from "@/lib/student/checkout";

/**
 * The shortest note that can explain anything, and the same floor
 * `requireConfirmed` holds in `src/app/admin/_lib/access.ts` — the note IS the
 * audit reason, so one bar rather than two that drift.
 */
export const MIN_NOTE_LENGTH = 8;

/** Same figure as `plans.ts` uses to turn `validDays` into an expiry. */
const DAY_MS = 24 * 60 * 60_000;

/** `Tutor.status` values an assignment is allowed against. */
const ASSIGNABLE_STATUS = "active";

export type AssignmentStudent = {
  /** `User.id`. This is what `TuitionPackage.studentId` points at. */
  id: string;
  name: string;
};

export type AssignmentTutor = {
  /** `Tutor.id` — what `TuitionPackage.tutorId` points at, NOT a `User.id`. */
  id: string;
  /**
   * `Tutor.userId`: their login, needed to open the thread and to notice that
   * somebody has picked the same person on both sides. Null when the profile
   * has no login yet.
   */
  userId: string | null;
  name: string;
  /** `Tutor.status`: draft | active | paused | archived. */
  status: string;
  approved: boolean;
  /** `Tutor.hourlyRate`, already `.toString()`d at the loader. Never a float. */
  hourlyRate: string | null;
  /** `Tutor.currency`. The assignment is written in the tutor's own currency. */
  currency: string;
};

export type AssignmentInput = {
  student: AssignmentStudent | null;
  tutor: AssignmentTutor | null;
  subject?: string | null;
  /** A catalogue plan id. Absent or unknown means the custom shape below. */
  planId?: string | null;
  /** Custom shape: how many sessions. Ignored when a plan is chosen. */
  sessions?: number | string | null;
  /** Overrides the tutor's own rate. Absent means use the tutor's rate. */
  ratePerSession?: string | number | null;
  /** Only ever the tutor's own currency. Anything else is refused, not converted. */
  currency?: string | null;
  startsAt: Date;
  /** Custom shape: how long the sessions stay usable. Ignored when a plan is chosen. */
  validDays?: number | string | null;
  /** The staff member's `User.id`. An assignment always records who made it. */
  assignedById: string | null;
  /** Defaults to now. Passed explicitly so the rules stay testable. */
  assignedAt?: Date;
  /** Required. Stored on the row AND written onto the audit entry. */
  assignmentNote?: string | null;
};

/** Exactly the columns handed to `tuitionPackage.create`. */
export type AssignmentRow = {
  studentId: string | null;
  tutorId: string | null;
  subject: string | null;
  sessionsTotal: number;
  /** An assignment starts with nothing delivered. */
  sessionsUsed: 0;
  /**
   * Exact, at the currency's scale, as a string. Empty when no rate could be
   * derived — which `assignmentProblems` refuses, so an empty string never
   * reaches Prisma.
   */
  ratePerSession: string;
  currency: string;
  status: "active";
  startsAt: Date;
  expiresAt: Date | null;
  assignedById: string | null;
  assignedAt: Date;
  assignmentNote: string;
};

export type AssignmentDraft = {
  row: AssignmentRow;
  /** The tutor's login, so the caller can open their thread with the student. */
  tutorUserId: string | null;
  tutorName: string | null;
  tutorStatus: string | null;
  tutorApproved: boolean;
  studentName: string | null;
  /** The catalogue plan, or null for a custom shape. */
  plan: Plan | null;
  /** How long the sessions stay usable. Null when nobody has said. */
  validDays: number | null;
  /**
   * The money, from the pricing contract. Null when it could not be priced —
   * which is an honest absence, never a zero.
   */
  quote: PackageQuote | null;
  /** Why the rate itself is unusable, in the contract's own words. */
  rateError: string | null;
  /** Why the package could not be priced, when the rate was fine. */
  quoteError: string | null;
  /** A currency somebody asked for that this tutor does not charge in. */
  currencyMismatch: string | null;
};

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * A whole number from a form field, or null for "nobody said".
 *
 * Validated as TEXT first, the same way `package-actions.ts` guards its own
 * counts: `Number("1e4")` is ten thousand sessions and `Number(" 7 ")` is 7,
 * so a count has to look like a count before it becomes one. Negatives are
 * kept rather than rejected, so "an expiry before the start" surfaces as that
 * sentence instead of as a vaguer one about a missing field.
 */
function wholeOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^-?\d{1,6}$/.test(raw)) return null;
  return Number.parseInt(raw, 10);
}

function isRealDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

const STATUS_WORD: Record<string, string> = {
  draft: "still a draft",
  paused: "paused",
  archived: "archived",
};

/**
 * Build the row an assignment would create, and everything needed to explain
 * it. Never throws: an incomplete draft is the normal state of a form.
 */
export function assignmentDraft(input: AssignmentInput): AssignmentDraft {
  const tutor = input.tutor ?? null;
  const student = input.student ?? null;
  const plan = typeof input.planId === "string" && input.planId ? planById(input.planId) : null;

  /**
   * The tutor's currency wins, always. Converting here would mean inventing an
   * exchange rate, and a rate nobody agreed to is the one thing a tutor will
   * dispute on their first payout.
   */
  const currency = tutor?.currency ?? "INR";
  const asked = typeof input.currency === "string" ? input.currency.trim() : "";
  const currencyMismatch = tutor && asked && asked !== tutor.currency ? asked : null;

  const rate: TutorRate = {
    hourlyRate: input.ratePerSession ?? tutor?.hourlyRate ?? null,
    currency,
  };

  const startsAtOk = isRealDate(input.startsAt);
  const startsAt = startsAtOk ? input.startsAt : new Date(Number.NaN);

  const sessions = plan ? plan.sessions : wholeOrNull(input.sessions);
  const validDays = plan ? plan.validDays : wholeOrNull(input.validDays);
  const expiresAt =
    validDays !== null && startsAtOk ? new Date(startsAt.getTime() + validDays * DAY_MS) : null;

  /**
   * The rate is judged on its own first, with a one-session quote.
   *
   * Not because anybody is buying one session, but so a draft that is only
   * missing its session count does not report a missing RATE — the operator
   * would go and edit the tutor's profile for no reason. A one-session quote
   * is also the rate as the pricing contract would store it, which is the
   * string that goes on the row: it refuses a rate finer than the currency can
   * be charged rather than rounding it away behind everyone's back.
   */
  let baseRate = "";
  let rateError: string | null = null;
  if (tutor) {
    if (!hasUsableRate(rate)) {
      rateError =
        `${tutor.name} has no hourly rate set, so there is no rate to write on the assignment. ` +
        `Set one on their profile first — an assignment at a rate nobody chose is one nobody can invoice.`;
    } else {
      try {
        baseRate = packageQuote({
          sessions: 1,
          ratePerSession: rate.hourlyRate as string | number,
          currency,
        }).total;
      } catch (caught) {
        rateError = messageOf(caught);
      }
    }
  }

  let quote: PackageQuote | null = null;
  let quoteError: string | null = null;
  let ratePerSession = baseRate;

  if (tutor && rateError === null && startsAtOk) {
    try {
      if (plan) {
        const quoted = quotePlan(rate, plan, startsAt);
        quote = quoted.quote;
        // The DISCOUNTED per-lesson figure, so `sessionsTotal x ratePerSession`
        // never exceeds what was actually agreed. `quotePlan` derives it from
        // the total for that exact reason.
        ratePerSession = quoted.perSession;
      } else if (sessions !== null && sessions >= 1) {
        // No discount on a custom shape: a catalogue discount is a published
        // offer, and an operator inventing one by hand is a price nobody can
        // point at later.
        quote = packageQuote({
          sessions,
          ratePerSession: rate.hourlyRate as string | number,
          currency,
        });
      }
    } catch (caught) {
      quoteError = messageOf(caught);
    }
  }

  return {
    row: {
      studentId: student?.id ?? null,
      tutorId: tutor?.id ?? null,
      subject: typeof input.subject === "string" && input.subject.trim() ? input.subject.trim() : null,
      sessionsTotal: sessions !== null && sessions > 0 ? sessions : 0,
      sessionsUsed: 0,
      ratePerSession,
      currency,
      status: "active",
      startsAt,
      expiresAt,
      assignedById: input.assignedById || null,
      assignedAt: isRealDate(input.assignedAt) ? input.assignedAt : new Date(),
      assignmentNote: (input.assignmentNote ?? "").trim(),
    },
    tutorUserId: tutor?.userId ?? null,
    tutorName: tutor?.name ?? null,
    tutorStatus: tutor?.status ?? null,
    tutorApproved: tutor?.approved ?? false,
    studentName: student?.name ?? null,
    plan,
    validDays,
    quote,
    rateError,
    quoteError,
    currencyMismatch,
  };
}

/**
 * Every reason this assignment is refused, as sentences.
 *
 * All of them, not the first: an operator who fixes one field and is handed
 * the next objection learns to distrust the form. An empty array means the
 * draft can be written.
 */
export function assignmentProblems(draft: AssignmentDraft): string[] {
  const problems: string[] = [];
  const { row } = draft;
  const tutorName = draft.tutorName ?? "That tutor";

  if (!row.studentId) {
    problems.push("Choose the student this tutor is being assigned to.");
  }
  if (!row.tutorId) {
    problems.push("Choose the tutor to assign.");
  }
  if (row.studentId && draft.tutorUserId && row.studentId === draft.tutorUserId) {
    problems.push(
      "That tutor and that student are the same login, so there is nobody to assign them to.",
    );
  }

  if (draft.currencyMismatch) {
    problems.push(
      `${tutorName} charges in ${row.currency}, not ${draft.currencyMismatch}. ` +
        `An assignment is written in the tutor's own currency — nothing here converts one into another.`,
    );
  }

  if (row.tutorId && draft.tutorStatus !== ASSIGNABLE_STATUS) {
    const word = STATUS_WORD[draft.tutorStatus ?? ""] ?? `marked "${draft.tutorStatus ?? "unknown"}"`;
    problems.push(
      `${tutorName}'s profile is ${word}, not active, so they cannot be given a student yet.`,
    );
  } else if (row.tutorId && !draft.tutorApproved) {
    problems.push(
      `${tutorName} has not been approved, so they cannot be given a student yet. Approve the profile first.`,
    );
  }

  if (row.sessionsTotal < 1) {
    problems.push(
      "Say how many sessions this assignment covers — at least one, as a whole number.",
    );
  }

  if (!row.ratePerSession) {
    problems.push(draft.rateError ?? "There is no rate per session to write on this assignment.");
  }
  if (draft.quoteError) {
    problems.push(draft.quoteError);
  }

  if (!Number.isFinite(row.startsAt.getTime())) {
    problems.push("That start date could not be read.");
  }

  if (row.expiresAt === null) {
    problems.push(
      "Say how long the sessions stay usable. An assignment with no end date is one nobody can close, " +
        "and the student was never told when it runs out.",
    );
  } else if (
    Number.isFinite(row.startsAt.getTime()) &&
    row.expiresAt.getTime() <= row.startsAt.getTime()
  ) {
    problems.push("This assignment would expire on or before the day it starts.");
  }

  if (!row.assignedById) {
    problems.push("An assignment has to record who made it, and no staff account was attached to this one.");
  }
  if (row.assignmentNote.length < MIN_NOTE_LENGTH) {
    problems.push(
      `Write at least ${MIN_NOTE_LENGTH} characters saying why this tutor is being assigned. ` +
        `An assignment nobody can explain later is one nobody can defend.`,
    );
  }

  return problems;
}

/** One line for the audit entry and the operator's confirmation. */
export function assignmentSummary(draft: AssignmentDraft): string {
  const { row } = draft;
  const subject = row.subject ? ` for ${row.subject}` : "";
  const total = draft.quote ? `${row.currency} ${draft.quote.total}` : "an unpriced package";
  const until = row.expiresAt ? row.expiresAt.toISOString().slice(0, 10) : "no end date";
  return (
    `${draft.tutorName ?? "A tutor"} assigned to ${draft.studentName ?? "a student"}${subject}: ` +
    `${row.sessionsTotal} session${row.sessionsTotal === 1 ? "" : "s"} at ${row.currency} ${row.ratePerSession || "—"} ` +
    `(${total}), usable until ${until}.`
  );
}
