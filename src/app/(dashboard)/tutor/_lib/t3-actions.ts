"use server";

import { syncDemoFromSession } from "@/lib/studio/demo-booking";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { blockersAmong } from "@/lib/chat/safety";
import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { ensureStudioRoom } from "@/lib/studio/provision";
import { tutorHasStudent } from "@/lib/tutor/relationship";
import { commissionFor } from "@/lib/money/commission";
import { toMoney, toStored, zero } from "@/lib/money/decimal";
import { recordCancellationFee, recordSessionDelivered, toStoredEntries, type EntryDraft } from "@/lib/money/ledger";
import { statusAfterDelivery } from "@/lib/packages/balance";
import { ATTENDANCE_LABELS, isAttendanceStatus, type AttendanceStatus } from "@/lib/sessions/attendance";
import { quoteCancellation } from "@/lib/sessions/cancellation";
import { activeCancellationPolicy } from "@/lib/settings/store";
import { findConflicts, type SessionWindow } from "@/lib/sessions/conflicts";
import { holidayKey, holidayProblem, startOfLocalDay, type Holiday } from "@/lib/sessions/holidays";
import { studentZones } from "@/lib/sessions/student-zones";
import { fromZone, inZone, isValidTimeZone, safeZone } from "@/lib/sessions/timezone";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";
import { homeworkFolder, parseFiles, readFiles, type HomeworkFile } from "@/lib/tutor/homework";
import { cloudinaryAccount } from "@/lib/integrations/runtime";
import { loadRules } from "@/lib/money/commission-rules";
import { emitLowBalance } from "@/lib/automation/emit";
import { cancelledByFromAttendance } from "@/lib/admin/attribution";

import {
  isNotMigrated,
  loadReportDraft,
  loadTimetable,
  MIGRATION_PENDING,
  tutorScope,
  type TutorScope,
} from "./t3-data";
import { attendanceChange, buildParentReport, ownedSessionWhere, payEffect, planBulkAttendance } from "./t3-rules";
import { phase14Ready } from "./phase14";

/**
 * Everything the T3 surfaces WRITE.
 *
 * ## The rules are not restated here
 *
 * `resolveAttendance`, `quoteCancellation`, `findConflicts` and the ledger
 * builders in `src/lib/money/ledger.ts` decide what a write means; this file
 * decides who may perform it and applies the result in one transaction. The
 * admin console's `session-actions.ts` does the same over the same functions —
 * which is why a class marked by a tutor and a class corrected by operations
 * cannot end up priced differently.
 *
 * ## Three properties every action holds
 *
 * **The tutor comes from the session.** `tutorScope()` resolves it from the
 * signed-in user, and `ownedSessionWhere` puts it in the `where`. An id from a
 * form or a URL is only ever the second half of a scoped lookup, so a class
 * belonging to someone else is not found rather than found-and-refused.
 *
 * **Attendance applies a DELTA.** `attendanceChange` replays the existing
 * marks through the same `resolveAttendance` and writes only the difference,
 * so a double tap on a slow phone costs the family nothing and pays the tutor
 * nothing twice. That property is what makes the five-second interaction safe
 * and it must survive every edit to this file.
 *
 * **Nothing throws.** A thrown server action reaches the browser as an opaque
 * digest, and a tutor who cannot tell whether their mark landed will mark
 * again. Every action returns `{ ok: true, message }` or `{ ok: false, error }`.
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no constant, no type, no schema. The zod schemas below are module locals for
 * that reason.
 */

type Result = { ok: true; message: string } | { ok: false; error: string };

/** A refusal raised INSIDE a transaction, to roll it back. */
class Refused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof Refused) return caught.message;
  if (isNotMigrated(caught)) {
    return "The teaching tables are not switched on in this environment yet — the migration has not run.";
  }
  // Anything else is a database or code fault, and its message is a Prisma
  // invocation with table names in it. The tutor gets a sentence; the log
  // gets the detail.
  console.error("[tutor t3]", caught);
  return "Something went wrong and nothing was saved. Try again in a minute.";
}

const TUTOR_PATHS = [
  "/tutor",
  "/tutor/schedule",
  "/tutor/availability",
  "/tutor/attendance",
  "/tutor/notes",
  "/tutor/homework",
];

/**
 * `Notification.actorName` — the tutor's name on what the family's bell shows —
 * once the phase 14 column exists. Spread into a notification's data; empty
 * before the migration so the write inside the transaction cannot P2022.
 */
async function actorFields(scope: TutorScope): Promise<{ actorName?: string }> {
  return (await phase14Ready()) ? { actorName: scope.displayName } : {};
}

function refreshTutorSurfaces(): void {
  for (const path of TUTOR_PATHS) revalidatePath(path);
}

/**
 * The audit row for a tutor's own write.
 *
 * The console writes one inside `mutateAs` with a staff context; a tutor has
 * none, so the actor is their own `User` id and the action name says the tutor
 * did it. Without this a correction made in the dashboard would be invisible
 * beside the same correction made in the console — and "the tutor said present
 * and ops changed it to absent" is the fact a billing dispute turns on.
 */
async function auditRow(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string | null;
    before?: unknown;
    after?: unknown;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      beforeJson: (input.before ?? null) as Prisma.InputJsonValue,
      afterJson: (input.after ?? null) as Prisma.InputJsonValue,
      metadata: { ...(input.metadata ?? {}), by: "tutor" } as Prisma.InputJsonValue,
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Schemas — a message on every rule (rule 7)                                 */
/* -------------------------------------------------------------------------- */

const idSchema = z.string({ message: "Which record?" }).trim().min(1, "Which record?");

const timeSchema = z
  .string({ message: "Pick a time." })
  .trim()
  .regex(/^\d{1,2}:\d{2}$/, "Give the time as HH:MM on a 24-hour clock.");

const dateSchema = z
  .string({ message: "Pick a date." })
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date as YYYY-MM-DD.");

const optionalDateSchema = z
  .string({ message: "A date must be text." })
  .trim()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Give the date as YYYY-MM-DD, or leave it blank.");

const zoneSchema = z.string({ message: "Which timezone are these hours in?" }).trim().min(1, "Which timezone are these hours in?");

const statusSchema = z
  .string({ message: "Say who turned up." })
  .refine(isAttendanceStatus, "Mark present, late, absent or excused.");

const slotSchema = z.object({
  slotId: z.string({ message: "Slot must be an id." }).trim(),
  dayOfWeek: z
    .string({ message: "Pick a day." })
    .trim()
    .regex(/^[0-6]$/, "A weekday is 0 (Sunday) to 6 (Saturday).")
    .transform(Number),
  startTime: timeSchema,
  endTime: timeSchema,
  timezone: zoneSchema,
  mode: z.enum(["online", "in-person"], { message: "Pick online or in-person." }),
  effectiveFrom: optionalDateSchema,
  effectiveTo: optionalDateSchema,
});

const timeOffSchema = z.object({
  name: z
    .string({ message: "What is this time off?" })
    .trim()
    .min(2, "Give it a name of at least 2 characters — it shows on your calendar.")
    .max(120, "Keep the name under 120 characters."),
  startDate: dateSchema,
  endDate: dateSchema,
  timezone: zoneSchema,
  startTime: z
    .string({ message: "A time must be text." })
    .trim()
    .regex(/^(\d{1,2}:\d{2})?$/, "Give the time as HH:MM, or leave it blank for the whole day."),
  endTime: z
    .string({ message: "A time must be text." })
    .trim()
    .regex(/^(\d{1,2}:\d{2})?$/, "Give the time as HH:MM, or leave it blank for the whole day."),
});

const markSchema = z.object({
  sessionId: idSchema,
  studentStatus: statusSchema,
  tutorStatus: statusSchema,
  note: z.string({ message: "A note must be text." }).trim().max(500, "Keep the note under 500 characters."),
});

const bulkSchema = z.object({
  sessionIds: z
    .array(idSchema, { message: "Which classes?" })
    .min(1, "Pick at least one student to mark.")
    .max(40, "Mark at most 40 students at a time."),
  studentStatus: statusSchema,
});

const noteSchema = z.object({
  sessionId: idSchema,
  topicsCovered: z
    .string({ message: "Write what the lesson covered." })
    .trim()
    .min(3, "Write at least a few words about what the lesson covered.")
    .max(4000, "Keep the topics under 4000 characters."),
  homework: z.string({ message: "Homework must be text." }).trim().max(4000, "Keep the homework under 4000 characters."),
  homeworkDue: optionalDateSchema,
  /**
   * JSON from the note form's file picker; `parseFiles` checks every entry.
   * Null from a form with no picker (the classroom's): the files stay as they are.
   */
  homeworkFiles: z.string({ message: "The homework files must be text." }).nullable(),
  studentRating: z
    .string({ message: "A rating must be text." })
    .trim()
    .regex(/^[1-5]?$/, "Rate the lesson 1 to 5, or leave it blank."),
  privateNote: z
    .string({ message: "A private note must be text." })
    .trim()
    .max(4000, "Keep the private note under 4000 characters."),
  sharedWithParent: z.string({ message: "The share choice must be text." }).trim(),
});

const rescheduleSchema = z.object({
  sessionId: idSchema,
  date: dateSchema,
  time: timeSchema,
  timezone: zoneSchema,
  reason: z
    .string({ message: "Say why it is moving." })
    .trim()
    .min(5, "Say why it is moving in at least 5 characters — the family sees the class move.")
    .max(500, "Keep the reason under 500 characters."),
});

/**
 * A cancel from the tutor's timetable is the tutor's cancellation.
 *
 * It used to be whatever the form said, so a tutor cancelling late could
 * record it as the family's: the family paid the late fee, lost a prepaid
 * lesson, and the tutor's reliability measure never heard of it. A family
 * cancels from its own schedule page (`student/schedule/actions.ts`), which
 * stamps "student" from the session there. Nothing a tutor sends picks it.
 */
const TUTOR_CANCEL = "tutor" as const;

const cancelSchema = z.object({
  sessionId: idSchema,
  quotedAt: z.string({ message: "The quote is missing. Reopen the dialog." }).trim().min(1, "The quote is missing. Reopen the dialog."),
  fee: z
    .string({ message: "The quoted fee is missing. Reopen the dialog." })
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, "The quoted fee is not a figure. Reopen the dialog."),
  reason: z
    .string({ message: "Say why it is being cancelled." })
    .trim()
    .min(5, "Say why in at least 5 characters — the family is told.")
    .max(500, "Keep the reason under 500 characters."),
});

const reviewSchema = z.object({
  submissionId: idSchema,
  /** The version the tutor was looking at, so a newer hand-in is not marked unseen. */
  submittedAt: z.string({ message: "Reload the page and mark it again." }).trim().min(1, "Reload the page and mark it again."),
  mark: z
    .string({ message: "A mark must be text." })
    .trim()
    .max(40, "Keep the mark under 40 characters — a grade, a score or a word."),
  feedback: z
    .string({ message: "Feedback must be text." })
    .trim()
    .max(4000, "Keep the feedback under 4000 characters."),
});

const reportSchema = z.object({
  studentId: idSchema,
  body: z
    .string({ message: "The report is empty." })
    .trim()
    .min(20, "A report needs at least 20 characters — the family reads this.")
    .max(6000, "Keep the report under 6000 characters."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

function isChecked(value: string): boolean {
  return value === "on" || value === "true" || value === "1";
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/**
 * The signed-in tutor, or the refusal to return.
 *
 * Typed as the FAILING half of `Result` rather than `Result` itself, so the
 * two actions that return a richer success shape can hand it straight back
 * instead of re-wrapping the same sentence.
 */
async function requireTutor(): Promise<TutorScope | { ok: false; error: string }> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "You are not signed in as a tutor." };
  return scope;
}

function isResult(value: TutorScope | { ok: false; error: string }): value is { ok: false; error: string } {
  return "ok" in value;
}

/**
 * Has this student blocked the signed-in tutor?
 *
 * A block is "a promise about the person, not about one screen"
 * (`chat/safety.ts`), and the chat, the classroom and broadcasts keep it. So
 * every notification below that carries the tutor's own words to the student
 * keeps it too: the system's fact still goes (the new time, the mark), the
 * tutor's text does not, and — as on every block path — nothing the tutor is
 * told changes. Parents did not block anybody and still hear.
 *
 * A read that fails counts as blocked: the fact still goes, and only the
 * tutor's words wait — the safe way round for a safeguarding check.
 */
async function blockedBy(scope: TutorScope, studentId: string): Promise<boolean> {
  return blockersAmong(scope.userId, [studentId]).then(
    (blockers) => blockers.has(studentId),
    () => true,
  );
}

/* -------------------------------------------------------------------------- */
/* Today                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Today's real classes, for the column that is the hero of `/tutor`.
 *
 * ## Why this exists
 *
 * `/tutor` built its today column out of `DemoBooking` rows read through
 * `/api/bookings`, because that was all there was when T0 shipped. T3 landed
 * `TeachingSession` — the timetable, the register and the lesson notes all read
 * it — so the one surface a tutor opens between classes was the only one still
 * showing demos instead of the classes they teach. A tutor with eight classes
 * in the diary saw an empty column headed with today's date. Not a thin
 * figure: a wrong one, on the §4.3 hero.
 *
 * ## Why it is an action rather than a server component
 *
 * `page.tsx` for `/tutor` is a client component — it ticks a clock every 30s so
 * the row actions (Join at T−10m, then Mark attendance, then Write note) turn
 * over without a reload, which is the whole point of the column. So the data
 * comes to it the same way the pay strip already does: one `"use server"` call,
 * everything already resolved in the tutor's own timezone, nothing but strings
 * and numbers crossing the boundary.
 *
 * `loadTimetable` is reused rather than re-queried: it is the function that
 * already knows how to price a class, read both halves of its register, find
 * its clashes and decide whether it has a classroom. A second query here would
 * be a second definition of "a class".
 */
export async function loadTodayClasses(): Promise<{
  /** False when the signed-in user has no tutor row — not an error. */
  tutor: boolean;
  /** True when the teaching tables are not migrated on this environment. */
  pending: boolean;
  /** The tutor's own zone, so the page can say which day it means. */
  zone: string | null;
  /** Today in that zone, `YYYY-MM-DD`. */
  today: string | null;
  classes: Array<{
    id: string;
    startsAt: string;
    endsAt: string;
    studentName: string;
    /** The class on the student's clock, when theirs differs (§8). */
    theirTime: string | null;
    subject: string;
    mode: string;
    cancelled: boolean;
    attendanceMarked: boolean;
    noteWritten: boolean;
    joinUrl: string | null;
    href: string;
    /**
     * When the tutor entered the classroom, ISO. Null = an online class they
     * have not joined yet (drives the "started Nm ago" nudge); undefined =
     * not applicable (in person, or presence could not be read).
     */
    tutorJoinedAt?: string | null;
  }>;
  /** Classes still to teach in the seven days from the start of today. */
  weekCount: number;
  /**
   * Distinct students with a class in that window — taught or still to teach.
   *
   * NOT the roster count, and the rail says so beside it. The roster is built
   * from packages as well as classes and reaches back further, so the two
   * figures are different questions and would disagree if either were labelled
   * as the other.
   */
  studentCount: number;
}> {
  const empty = { pending: false, zone: null, today: null, classes: [], weekCount: 0, studentCount: 0 };

  const scope = await tutorScope();
  if (!scope) return { tutor: false, ...empty };

  const today = inZone(new Date(), scope.timezone).date;
  const from = startOfLocalDay(today, scope.timezone);
  if (!from) return { tutor: true, ...empty };

  const timetable = await loadTimetable(scope, from, new Date(from.getTime() + 7 * 86_400_000));
  if (timetable === MIGRATION_PENDING) {
    return { tutor: true, ...empty, pending: true, zone: scope.timezone, today };
  }

  const live = timetable.classes.filter((klass) => klass.status !== "cancelled" && klass.status !== "rescheduled");
  const todays = timetable.classes.filter((klass) => klass.date === today);
  const joined = await tutorJoinTimes(
    scope.userId,
    todays.filter((klass) => klass.status === "scheduled" && klass.mode !== "in-person").map((klass) => klass.id),
  );

  return {
    tutor: true,
    pending: false,
    zone: timetable.zone,
    today,
    classes: todays.map((klass) => ({
        id: klass.id,
        startsAt: klass.startsAt,
        endsAt: klass.endsAt,
        studentName: klass.studentName,
        theirTime: klass.theirTime ?? null,
        subject: klass.subject,
        mode: klass.mode,
        cancelled: klass.status === "cancelled" || klass.status === "rescheduled",
        /**
         * The STUDENT's register mark, which is the same test the timetable
         * uses to decide whether to offer "Mark attendance". Not the status,
         * because marking who turned up is the step that moves money, and not
         * the tutor's own mark either — a tutor marking themselves present says
         * nothing about whether the family came.
         */
        attendanceMarked: klass.studentMark !== null,
        noteWritten: klass.hasNote,
        /**
         * The IB Gram classroom first, the Meet link only where there is no
         * room — and nothing at all unless the class is still scheduled, which
         * is the same rule the timetable applies. A class already taught or
         * called off has nothing to join, and handing over a link to one is how
         * somebody ends up sitting in an empty room.
         */
        joinUrl: klass.status === "scheduled" ? (klass.studioHref ?? klass.meetLink) : null,
        href: "/tutor/schedule/?view=day&on=" + klass.date,
        tutorJoinedAt: joined ? joined.get(klass.id) : undefined,
      })),
    // Still to teach, so a class taught this morning is not counted as one of
    // the next seven days' work.
    weekCount: live.filter((klass) => klass.status === "scheduled").length,
    studentCount: new Set(live.map((klass) => klass.studentId).filter((id): id is string => id !== null)).size,
  };
}

/**
 * When the tutor first entered each class's Studio room, by session id. Every
 * id asked about is present in the map (null = not joined). Null overall when
 * the Studio tables are not migrated, so the nudge stays off rather than
 * telling every tutor they are late.
 */
async function tutorJoinTimes(userId: string, sessionIds: string[]): Promise<Map<string, string | null> | null> {
  if (sessionIds.length === 0) return new Map();
  try {
    const rows = await prisma.studioParticipant.findMany({
      where: { userId, joinedAt: { not: null }, room: { sessionId: { in: sessionIds } } },
      select: { joinedAt: true, room: { select: { sessionId: true } } },
    });
    const out = new Map<string, string | null>(sessionIds.map((id) => [id, null]));
    for (const row of rows) out.set(row.room.sessionId, row.joinedAt?.toISOString() ?? null);
    return out;
  } catch (caught) {
    if (isNotMigrated(caught)) return null;
    throw caught;
  }
}

/* -------------------------------------------------------------------------- */
/* Availability                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Add or edit one weekly teaching window.
 *
 * `timezone` is stored on the row and never assumed: a tutor in Delhi
 * declaring "Wednesday 16:00-18:00" means Wednesday in Delhi, and comparing
 * that against a UTC weekday reports every late-evening Gulf class as outside
 * their hours.
 */
export async function saveAvailabilitySlotAction(form: FormData): Promise<Result> {
  const parsed = slotSchema.safeParse({
    slotId: form.get("slotId") ?? "",
    dayOfWeek: form.get("dayOfWeek") ?? "",
    startTime: form.get("startTime") ?? "",
    endTime: form.get("endTime") ?? "",
    timezone: form.get("timezone") ?? "",
    mode: form.get("mode") ?? "",
    effectiveFrom: form.get("effectiveFrom") ?? "",
    effectiveTo: form.get("effectiveTo") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  if (minutesOf(input.endTime) <= minutesOf(input.startTime)) {
    return { ok: false, error: "The finish time has to be after the start time." };
  }
  const zone = safeZone(input.timezone);
  if (zone !== input.timezone) {
    return { ok: false, error: `"${input.timezone}" is not a timezone this system knows. Pick one from the list.` };
  }

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  const from = input.effectiveFrom ? new Date(`${input.effectiveFrom}T00:00:00.000Z`) : null;
  const to = input.effectiveTo ? new Date(`${input.effectiveTo}T23:59:59.999Z`) : null;
  if (from && to && to < from) {
    return { ok: false, error: "The end date is before the start date." };
  }

  try {
    const data = {
      dayOfWeek: input.dayOfWeek,
      startTime: input.startTime,
      endTime: input.endTime,
      timezone: zone,
      mode: input.mode,
      isActive: true,
      effectiveFrom: from,
      effectiveTo: to,
    };

    await prisma.$transaction(async (tx) => {
      if (input.slotId) {
        // Scoped in the `where`, so a slot id belonging to another tutor
        // matches nothing rather than being edited.
        const changed = await tx.tutorAvailability.updateMany({
          where: { id: input.slotId, tutorId: scope.tutorId },
          data,
        });
        if (changed.count === 0) {
          throw new Refused("That slot is no longer on your calendar. Reload and try again.");
        }
        await auditRow(tx, {
          actorId: scope.userId,
          action: "tutor.availability_edited",
          entityType: "TutorAvailability",
          entityId: input.slotId,
          after: data,
        });
        return;
      }

      const created = await tx.tutorAvailability.create({
        data: { ...data, tutorId: scope.tutorId },
        select: { id: true },
      });
      await auditRow(tx, {
        actorId: scope.userId,
        action: "tutor.availability_added",
        entityType: "TutorAvailability",
        entityId: created.id,
        after: data,
      });
    });

    refreshTutorSurfaces();
    return { ok: true, message: `Saved. Students can book ${input.startTime}–${input.endTime} in ${zone}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Stop offering a weekly window.
 *
 * Deactivated, never deleted — the same rule the schema states for a retired
 * slot. Deleting it would erase why last month's classes were scheduled where
 * they were.
 */
export async function retireAvailabilitySlotAction(form: FormData): Promise<Result> {
  const slotId = String(form.get("slotId") ?? "").trim();
  if (!slotId) return { ok: false, error: "Which slot?" };

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.tutorAvailability.updateMany({
        where: { id: slotId, tutorId: scope.tutorId, isActive: true },
        data: { isActive: false },
      });
      if (changed.count === 0) {
        throw new Refused("That slot is already off your calendar.");
      }
      await auditRow(tx, {
        actorId: scope.userId,
        action: "tutor.availability_retired",
        entityType: "TutorAvailability",
        entityId: slotId,
      });
    });

    refreshTutorSurfaces();
    return { ok: true, message: "Removed. Nobody can book that window now." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Book time off: a day, a week, or a few hours of each day.
 *
 * Written as a `TeachingHoliday` with `scope: "tutor"` rather than as a hole
 * in the weekly grid, because a grid can only say "from this date onwards" —
 * it has nowhere to put "away for a week and back after", which is what time
 * off actually is.
 */
export async function saveTimeOffAction(form: FormData): Promise<Result> {
  const parsed = timeOffSchema.safeParse({
    name: form.get("name") ?? "",
    startDate: form.get("startDate") ?? "",
    endDate: form.get("endDate") ?? "",
    timezone: form.get("timezone") ?? "",
    startTime: form.get("startTime") ?? "",
    endTime: form.get("endTime") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  const holiday: Holiday = {
    id: "",
    scope: "tutor",
    tutorId: scope.tutorId,
    studentId: null,
    name: input.name,
    startDate: input.startDate,
    endDate: input.endDate,
    timezone: safeZone(input.timezone),
    startTime: input.startTime || null,
    endTime: input.endTime || null,
    isActive: true,
  };

  // The same validator the console uses, so a range that saves here is a range
  // that would have saved there — and a half day with no end time is refused
  // in words rather than silently blocking nothing.
  const problem = holidayProblem(holiday);
  if (problem) return { ok: false, error: problem };

  try {
    const key = holidayKey(holiday);
    await prisma.$transaction(async (tx) => {
      const saved = await tx.teachingHoliday.upsert({
        // The natural key is a real unique constraint, so two submits produce
        // one row under the row lock rather than two that both passed an `if`.
        where: { key },
        create: {
          scope: "tutor",
          tutorId: scope.tutorId,
          name: holiday.name,
          startDate: holiday.startDate,
          endDate: holiday.endDate,
          timezone: holiday.timezone,
          startTime: holiday.startTime,
          endTime: holiday.endTime,
          key,
          isActive: true,
          createdById: scope.userId,
        },
        update: { name: holiday.name, isActive: true },
        select: { id: true },
      });
      await auditRow(tx, {
        actorId: scope.userId,
        action: "tutor.time_off_booked",
        entityType: "TeachingHoliday",
        entityId: saved.id,
        after: { name: holiday.name, startDate: holiday.startDate, endDate: holiday.endDate },
      });
    });

    refreshTutorSurfaces();
    const span = input.startDate === input.endDate ? input.startDate : `${input.startDate} to ${input.endDate}`;
    return { ok: true, message: `Time off saved for ${span}. Those hours are no longer bookable.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Cancel time off. Deactivated and kept, like a retired slot. */
export async function liftTimeOffAction(form: FormData): Promise<Result> {
  const id = String(form.get("holidayId") ?? "").trim();
  if (!id) return { ok: false, error: "Which time off?" };

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    await prisma.$transaction(async (tx) => {
      // `scope: "tutor"` as well as the id: a platform closure is not the
      // tutor's to lift, and without this clause its id in the form would.
      const changed = await tx.teachingHoliday.updateMany({
        where: { id, tutorId: scope.tutorId, scope: "tutor", isActive: true },
        data: { isActive: false },
      });
      if (changed.count === 0) {
        throw new Refused("That is not your time off to cancel, or it has been cancelled already.");
      }
      await auditRow(tx, {
        actorId: scope.userId,
        action: "tutor.time_off_lifted",
        entityType: "TeachingHoliday",
        entityId: id,
      });
    });

    refreshTutorSurfaces();
    return { ok: true, message: "Time off cancelled. Those hours are bookable again." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Attendance — the five-second control                                       */
/* -------------------------------------------------------------------------- */

/**
 * One class, one mark, applied as a delta.
 *
 * Everything that follows — the family's remaining sessions, the tutor's
 * earnings and the parent's notification — is written inside one transaction
 * with the audit row, so either all four happened or none did.
 *
 * `tutorStatus` defaults to `present` at the form, because the tutor pressing
 * the button was there; they change it only to say they were not. That is what
 * makes the whole interaction one tap.
 */
export async function markAttendanceAction(form: FormData): Promise<Result> {
  const parsed = markSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    studentStatus: form.get("studentStatus") ?? "",
    tutorStatus: form.get("tutorStatus") || "present",
    note: form.get("note") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const applied = await applyMark(scope, {
      sessionId: input.sessionId,
      studentStatus: input.studentStatus as AttendanceStatus,
      tutorStatus: input.tutorStatus as AttendanceStatus,
      note: input.note,
    });
    refreshTutorSurfaces();
    return applied;
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * A whole group, one tap.
 *
 * Each class is still its own transaction, because they are separate families
 * and separate packages: one student whose package raced away must not roll
 * back the other three. `planBulkAttendance` decides which rows the tap
 * touches, so pressing it twice marks nobody twice.
 */
export async function markGroupAttendanceAction(form: FormData): Promise<Result> {
  const parsed = bulkSchema.safeParse({
    sessionIds: form.getAll("sessionIds").map((value) => String(value)),
    studentStatus: form.get("studentStatus") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const status = parsed.data.studentStatus as AttendanceStatus;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const rows = await prisma.teachingSession.findMany({
      where: { id: { in: parsed.data.sessionIds }, tutorId: scope.tutorId },
      select: {
        id: true,
        status: true,
        student: { select: { firstName: true, lastName: true, username: true } },
        attendance: { select: { role: true, status: true } },
      },
    });
    if (rows.length === 0) return { ok: false, error: "None of those classes are yours." };

    const plan = planBulkAttendance(
      rows.map((row) => {
        const mark = row.attendance.find((a) => a.role === "student")?.status;
        return {
          id: row.id,
          studentName:
            [row.student?.firstName, row.student?.lastName].filter(Boolean).join(" ") ||
            row.student?.username ||
            "Student",
          status: row.status,
          currentStudentMark: isAttendanceStatus(mark) ? mark : null,
        };
      }),
      status,
    );

    if (plan.mark.length === 0) {
      return { ok: true, message: `Nothing to change — everybody is already ${ATTENDANCE_LABELS[status].toLowerCase()}.` };
    }

    const failures: string[] = [];
    for (const target of plan.mark) {
      const outcome = await applyMark(scope, {
        sessionId: target.id,
        studentStatus: status,
        tutorStatus: "present",
        note: "",
      });
      if (!outcome.ok) failures.push(`${target.studentName}: ${outcome.error}`);
    }

    refreshTutorSurfaces();
    const done = plan.mark.length - failures.length;
    if (failures.length === 0) {
      return { ok: true, message: `${done} marked ${ATTENDANCE_LABELS[status].toLowerCase()}.` };
    }
    return {
      ok: false,
      error: `${done} of ${plan.mark.length} marked. ${failures.join(" ")}`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The write itself, shared by the single and the bulk path.
 *
 * Module-local, not exported — `"use server"` permits only async function
 * exports, and this is not a form endpoint.
 */
async function applyMark(
  scope: TutorScope,
  input: { sessionId: string; studentStatus: AttendanceStatus; tutorStatus: AttendanceStatus; note: string },
): Promise<Result> {
  const session = await prisma.teachingSession.findFirst({
    // Scoped by the signed-in tutor, not by the id alone (rule 6).
    where: ownedSessionWhere(scope.tutorId, input.sessionId),
    select: {
      id: true,
      status: true,
      subject: true,
      scheduledAt: true,
      durationMinutes: true,
      packageId: true,
      tutorId: true,
      studentId: true,
      cancelledAt: true,
      updatedAt: true,
      tutor: { select: { userId: true, hourlyRate: true, currency: true } },
      package: { select: { id: true, ratePerSession: true, currency: true, sessionsTotal: true, sessionsUsed: true, status: true } },
      attendance: { select: { userId: true, role: true, status: true } },
    },
  });
  if (!session) return { ok: false, error: "That class is not on your calendar." };
  if (session.status === "rescheduled") {
    return { ok: false, error: "This class was moved. Mark the class that replaced it." };
  }
  if (!session.studentId) {
    return { ok: false, error: "This class has no student attached, so there is nobody to mark." };
  }
  // A register is a record of what happened, so a class can be marked once it
  // has started and not before: a "present" tapped tomorrow for next week's
  // class burned a lesson and paid for an hour nobody had taught yet.
  if (session.scheduledAt.getTime() > Date.now()) {
    return { ok: false, error: "This class has not started yet. Mark it once it begins." };
  }
  // Cancelled as a booking (by you, the family or the office), not by the
  // register: there was no class, and marking it would consume and pay for
  // one. A class the register itself ended (tutor absent or excused) has
  // marks and no `cancelledAt`, and stays correctable.
  const priorStudent = session.attendance.find((m) => m.role === "student")?.status;
  if (session.status === "cancelled" && (Boolean(session.cancelledAt) || !priorStudent)) {
    return { ok: false, error: "This class was cancelled, so there is no register to mark." };
  }

  const currency = session.package?.currency ?? session.tutor?.currency ?? "INR";
  const rate =
    session.package?.ratePerSession !== null && session.package?.ratePerSession !== undefined
      ? toMoney(session.package.ratePerSession)
      : session.tutor?.hourlyRate
        ? toMoney(session.tutor.hourlyRate).mul(Math.max(0, session.durationMinutes)).dividedBy(60)
        : zero();

  const priorTutorMark = session.attendance.find((m) => m.role === "tutor")?.status;
  const priorStudentMark = priorStudent;
  const tutorUserId = session.tutor?.userId ?? null;

  const change = attendanceChange({
    tutor: input.tutorStatus,
    student: input.studentStatus,
    rate,
    tutorHasAccount: tutorUserId !== null,
    prior: {
      tutor: isAttendanceStatus(priorTutorMark) ? priorTutorMark : null,
      student: isAttendanceStatus(priorStudentMark) ? priorStudentMark : null,
    },
  });

  const now = new Date();
  const rules = await loadRules({ enabledOnly: true }).catch(() => []);
  // A register that ends the class (tutor absent, family absent) attributes
  // it the way the console does, so quality counts only the tutor's own.
  const attribution = (await phase14Ready())
    ? cancelledByFromAttendance(input.tutorStatus, change.outcome.sessionStatus)
    : null;
  const split = commissionFor(rate, rules, {
    tutorId: session.tutorId,
    subject: session.subject,
    appliesTo: session.packageId ? "package" : "tuition",
    // The class's own date, as the console prices it: a correction rebuilds the
    // mirror group, and pricing that at `now` under a newer rule left the tutor
    // paid a residue for a class the correction said nobody taught.
    on: session.scheduledAt,
  });

  const actor = await actorFields(scope);
  await prisma.$transaction(async (tx) => {
    /* 0 ── the class, claimed FIRST and against the row as it was READ.
     *
     * The delta above was worked out from the marks in that read. If another
     * mark landed since (a second tap, the bulk path, the console), applying
     * this delta as well would consume the lesson and post the deferred-revenue
     * group twice — the package compare-and-swap only catches that when this
     * delta consumes. `updatedAt` moves on every write to the row, and the
     * UPDATE takes the row lock before anything else is written, so the loser
     * of a race waits, matches nothing, and unwinds. A moved class fails the
     * same way. */
    const claimed = await tx.teachingSession.updateMany({
      where: { id: session.id, status: { not: "rescheduled" }, updatedAt: session.updatedAt },
      data: {
        // No `endedAt`: the Studio's end owns it, and marking time is not when the class ended.
        status: change.outcome.sessionStatus,
        ...(attribution ? { cancelledBy: attribution } : {}),
        updatedAt: now,
      },
    });
    if (claimed.count === 0) {
      throw new Refused(
        "This class changed while you were looking at it — it was moved, or marked from somewhere else. Reload and check before marking again.",
      );
    }

    /* 1 ── the marks. `upsert` on @@unique([sessionId, userId]), so two taps
     * produce one row: the guard is the constraint, not an if-then-insert. */
    const people: Array<{ userId: string; role: string; status: AttendanceStatus }> = [
      { userId: session.studentId!, role: "student", status: input.studentStatus },
      ...(tutorUserId ? [{ userId: tutorUserId, role: "tutor", status: input.tutorStatus }] : []),
    ];
    for (const person of people) {
      await tx.attendance.upsert({
        where: { sessionId_userId: { sessionId: session.id, userId: person.userId } },
        create: {
          sessionId: session.id,
          userId: person.userId,
          role: person.role,
          status: person.status,
          markedById: scope.userId,
          markedAt: now,
          note: input.note || null,
        },
        update: { status: person.status, markedById: scope.userId, markedAt: now, note: input.note || null },
      });
    }

    // A demo is two rows. A class that ends cancelled or as a no-show closes
    // its booking too, or the demo desk keeps listing it as Confirmed and its
    // reminders still go out. A delivered demo is left for the desk to mark held.
    if (change.outcome.sessionStatus !== "completed") {
      await syncDemoFromSession(tx, session.id, {
        endedAs: change.outcome.sessionStatus,
        at: now,
        reason: input.note || change.outcome.explanation,
      });
    }

    /* 2 ── the family's remaining sessions. Compare-and-swap on the exact
     * `sessionsUsed` this decision was made against, with the absolute value
     * written rather than an increment, so a losing racer unwinds instead of
     * stacking a second one on the winner.
     *
     * Consuming also needs a lesson left to consume, on a package still
     * active — the guard the console's `markAttendanceAction` has. Without it
     * a fifth class booked on a four-lesson package marked present here read
     * 5/4 and credited the tutor a lesson nobody bought. A correction that
     * gives one BACK stays allowed on a used-up package. */
    if (change.consumeDelta !== 0 && session.package) {
      const pkg = session.package;
      const nextUsed = Math.max(0, pkg.sessionsUsed + change.consumeDelta);
      const applied = await tx.tuitionPackage.updateMany({
        where: {
          id: pkg.id,
          sessionsUsed: pkg.sessionsUsed,
          // The total as read, too: the status below is worked out from it, and a refund moves it.
          ...(change.consumeDelta > 0
            ? { status: "active", sessionsTotal: { equals: pkg.sessionsTotal, gt: pkg.sessionsUsed } }
            : { sessionsTotal: pkg.sessionsTotal }),
        },
        data: {
          sessionsUsed: nextUsed,
          status:
            nextUsed >= pkg.sessionsTotal
              ? statusAfterDelivery({ sessionsTotal: pkg.sessionsTotal, sessionsUsed: nextUsed })
              : pkg.status === "exhausted"
                ? "active"
                : pkg.status,
        },
      });
      if (applied.count === 0) {
        throw new Refused(
          change.consumeDelta > 0
            ? `This family's package had ${pkg.sessionsUsed} of ${pkg.sessionsTotal} lessons used when this page read it, and either none are left or it changed since. Reload and check; if none are left, ask the office to renew it before marking this class.`
            : "This family's package changed while you were looking at it. Reload and check before marking again.",
        );
      }
    }

    /* 3 ── the tutor's earnings, as the DELTA. A correction that un-earns
     * posts the mirror group — the same drafts with the columns swapped, which
     * balances by construction because the original did. */
    if (!change.earningsDelta.isZero() && session.packageId) {
      const positive = change.earningsDelta.isPositive();
      const magnitude = positive ? change.earningsDelta : change.earningsDelta.negated();
      const commissionShare = magnitude.equals(rate) ? split.commission : zero();
      const drafts: EntryDraft[] = recordSessionDelivered({
        txnId: `tsess_${session.id}_${positive ? "d" : "r"}_${now.getTime()}`,
        packageId: session.packageId,
        rate: magnitude,
        commission: commissionShare,
        currency,
        entryDate: now,
        note: `${session.subject} — ${change.outcome.explanation}`,
      });
      await tx.ledgerEntry.createMany({
        data: toStoredEntries(
          positive ? drafts : drafts.map((draft) => ({ ...draft, debit: draft.credit, credit: draft.debit })),
        ),
      });
    }

    /* 4 ── the family's notification, inside the transaction so nobody is told
     * about a class the ledger never recorded. */
    if (change.outcome.notifyParent && change.outcome.parentMessage) {
      const members = await tx.familyMember.findMany({
        where: {
          leftAt: null,
          family: { members: { some: { userId: session.studentId!, leftAt: null } } },
        },
        select: { userId: true, role: true },
      });
      // `role` is free text and an import writes "Parent": read it as family.ts does.
      const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
      const recipients = [...new Set(parents.map((parent) => parent.userId))];
      if (recipients.length === 0) recipients.push(session.studentId!);

      await tx.notification.createMany({
        data: recipients.map((userId) => ({
          userId,
          ...actor,
          kind: "session.attendance",
          title: `${session.subject} — ${ATTENDANCE_LABELS[input.studentStatus]}`,
          body: change.outcome.parentMessage!,
          href: "/student/schedule",
          priority: change.outcome.sessionStatus === "cancelled" ? "urgent" : "normal",
          subjectType: "TeachingSession",
          subjectId: session.id,
        })),
      });
    }

    await auditRow(tx, {
      actorId: scope.userId,
      action: change.isCorrection ? "session.attendance_corrected_by_tutor" : "session.attendance_marked_by_tutor",
      entityType: "TeachingSession",
      entityId: session.id,
      before: { tutor: priorTutorMark ?? null, student: priorStudentMark ?? null },
      after: { tutor: input.tutorStatus, student: input.studentStatus, status: change.outcome.sessionStatus },
      metadata: {
        explanation: change.outcome.explanation,
        consumeDelta: change.consumeDelta,
        earningsDelta: toStored(change.earningsDelta),
        commission: toStored(split.commission),
        currency,
        noop: change.noop,
      },
    });
  });

  // Committed: tell the automation rules if this lesson took the family's
  // package to its last few. `emitLowBalance` fires only on the crossing.
  if (change.consumeDelta > 0 && session.package) {
    await emitLowBalance(
      { id: session.package.id, sessionsTotal: session.package.sessionsTotal, status: session.package.status, subject: session.subject },
      session.package.sessionsUsed,
      session.package.sessionsUsed + change.consumeDelta,
    );
  }

  if (change.noop) {
    return { ok: true, message: `Already ${ATTENDANCE_LABELS[input.studentStatus].toLowerCase()} — nothing changed.` };
  }
  return {
    ok: true,
    message: change.earningsDelta.isZero()
      ? change.outcome.explanation
      : `${change.outcome.explanation} ${change.earningsDelta.isPositive() ? "Added" : "Taken back"} ${currency} ${toStored(change.earningsDelta.abs())}.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Lesson notes                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Write up a class.
 *
 * `privateNote` is a separate column so the family's copy can be BUILT from
 * named fields rather than FILTERED of a spread — the body below names two
 * fields and nothing else, because a spread is one careless `select` away from
 * putting a candid assessment of a child in a parent's inbox, and that is
 * unrecallable.
 *
 * Homework is written twice, on purpose. `LessonNote.homework` keeps the
 * words, as every note before this did; the `Homework` row beside it carries
 * what words cannot — the deadline, the files, and the student's submission
 * hanging off it. Both are in one transaction, so a family never sees
 * homework whose due date failed to save.
 */
export async function saveLessonNoteAction(form: FormData): Promise<Result> {
  const parsed = noteSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    topicsCovered: form.get("topicsCovered") ?? "",
    homework: form.get("homework") ?? "",
    homeworkDue: form.get("homeworkDue") ?? "",
    homeworkFiles: form.get("homeworkFiles"),
    studentRating: form.get("studentRating") ?? "",
    privateNote: form.get("privateNote") ?? "",
    sharedWithParent: form.get("sharedWithParent") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  const share = isChecked(input.sharedWithParent);
  const rating = input.studentRating === "" ? null : Number(input.studentRating);
  const homework = input.homework || null;
  const privateNote = input.privateNote || null;
  // The end of the chosen day where the tutor is, which is the day they meant.
  const dueAt = input.homeworkDue ? fromZone({ date: input.homeworkDue, time: "23:59" }, scope.timezone) : null;
  if (input.homeworkDue && !dueAt) return { ok: false, error: "That due date does not exist. Pick it again from the calendar." };

  try {
    const session = await prisma.teachingSession.findFirst({
      where: ownedSessionWhere(scope.tutorId, input.sessionId),
      select: {
        id: true,
        status: true,
        subject: true,
        studentId: true,
        scheduledAt: true,
        lessonNotes: { where: { tutorId: scope.tutorId }, select: { id: true } },
      },
    });
    if (!session) return { ok: false, error: "That class is not on your calendar." };
    if (session.status === "cancelled") {
      return { ok: false, error: "This class was cancelled, so there is no lesson to write up." };
    }
    if (session.status === "rescheduled") {
      return { ok: false, error: "This class was moved. Write the note on the class that replaced it." };
    }

    // Checked against THIS class's folder, now that the class is known to be the tutor's.
    const attached =
      input.homeworkFiles === null
        ? null
        : parseFiles(input.homeworkFiles, homeworkFolder.set(session.id), (await cloudinaryAccount()).cloudName);
    if (attached && "error" in attached) return { ok: false, error: attached.error };
    // Null when the form sent no files field: it does not show them, so it may not change them.
    const files = attached?.files ?? null;
    if (!homework && (dueAt || (files?.length ?? 0) > 0)) {
      return {
        ok: false,
        error: "Write the homework itself. A due date or a file with no homework beside it gives the student nothing to do.",
      };
    }
    // A year typed wrong makes homework overdue the moment it is set.
    if (dueAt && dueAt.getTime() < session.scheduledAt.getTime()) {
      return { ok: false, error: "That due date is before the class itself. Check the year." };
    }

    const existed = session.lessonNotes.length > 0;
    const studentBlocked = share && session.studentId ? await blockedBy(scope, session.studentId) : false;

    const actor = await actorFields(scope);
    const outcome = await prisma.$transaction(async (tx) => {
      const saved = await tx.lessonNote.upsert({
        where: { sessionId_tutorId: { sessionId: session.id, tutorId: scope.tutorId } },
        create: {
          sessionId: session.id,
          tutorId: scope.tutorId,
          topicsCovered: input.topicsCovered,
          homework,
          studentRating: rating,
          privateNote,
          // Absent from `update` and false here on purpose: sharing moves ONLY
          // through the swap below, so the family is notified by exactly one
          // transition and not by whichever of two racing submits wrote last.
          sharedWithParent: false,
        },
        update: { topicsCovered: input.topicsCovered, homework, studentRating: rating, privateNote },
        select: { id: true },
      });

      /**
       * The tracked row follows the words. Found through the note, which the
       * upsert above has just locked, so two racing first saves cannot each
       * create one. Cleared homework takes its row with it — unless the
       * student has handed it in: deleting would cascade their work away,
       * so that is refused and the whole save rolls back.
       */
      const tracked = await tx.homework.findFirst({
        where: { lessonNoteId: saved.id, tutorId: scope.tutorId },
        orderBy: { createdAt: "asc" },
        select: { id: true, attachments: true, _count: { select: { submissions: true } } },
      });
      if (homework) {
        const data = { body: homework, dueAt, ...(files ? { attachments: files as Prisma.InputJsonValue } : {}) };
        if (tracked) await tx.homework.update({ where: { id: tracked.id }, data });
        else {
          await tx.homework.create({
            data: {
              ...data,
              sessionId: session.id,
              lessonNoteId: saved.id,
              tutorId: scope.tutorId,
              studentId: session.studentId,
            },
          });
        }
      } else if (tracked) {
        if (tracked._count.submissions > 0) {
          throw new Refused(
            "Your student has already handed this homework in, so it cannot be taken off the note. Change its wording instead.",
          );
        }
        // The delete takes the files with it, and this form never showed them.
        if (!files && readFiles(tracked.attachments).length > 0) {
          throw new Refused(
            "This homework has files attached, so it cannot be cleared from here. Take them off on your Lesson notes page first, or keep some wording.",
          );
        }
        await tx.homework.delete({ where: { id: tracked.id } });
      }
      const homeworkAudit = homework ? { due: input.homeworkDue || null, ...(files ? { files: files.length } : {}) } : null;

      if (!share) {
        await tx.lessonNote.updateMany({
          where: { sessionId: session.id, tutorId: scope.tutorId, sharedWithParent: true },
          data: { sharedWithParent: false },
        });
        await auditRow(tx, {
          actorId: scope.userId,
          action: "lesson_note.written_by_tutor",
          entityType: "LessonNote",
          entityId: saved.id,
          after: { shared: false, hasPrivateNote: Boolean(privateNote), studentRating: rating, homework: homeworkAudit },
        });
        return { notified: 0, shared: false };
      }

      const claimed = await tx.lessonNote.updateMany({
        where: { sessionId: session.id, tutorId: scope.tutorId, sharedWithParent: false },
        data: { sharedWithParent: true },
      });

      let notified = 0;
      if (claimed.count === 1 && session.studentId) {
        /* THE ONE PAYLOAD THAT LEAVES THE TUTOR'S SCREENS. Two named fields,
         * never a spread of the note row. `studentRating` is left out as well:
         * it is the tutor's read on the child, not plainly the shared half,
         * and widening this later is one line while narrowing it after a
         * parent has read it is impossible. */
        const body = [
          `Topics covered: ${input.topicsCovered}`,
          homework ? `Homework: ${homework}` : null,
          homework && input.homeworkDue ? `Due: ${input.homeworkDue}` : null,
        ]
          .filter((line): line is string => line !== null)
          .join("\n");

        const members = await tx.familyMember.findMany({
          where: {
            leftAt: null,
            family: { members: { some: { userId: session.studentId, leftAt: null } } },
          },
          select: { userId: true, role: true },
        });
        // `role` is free text and an import writes "Parent": read it as family.ts does.
        const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
        const recipients = [...new Set(parents.map((parent) => parent.userId))];
        if (recipients.length === 0) recipients.push(session.studentId);
        // See `blockedBy`. The count below stays the same either way.
        const delivered = studentBlocked ? recipients.filter((id) => id !== session.studentId) : recipients;

        await tx.notification.createMany({
          data: delivered.map((userId) => ({
            userId,
            ...actor,
            kind: "session.lesson_note",
            title: `${session.subject} — lesson note`,
            body,
            href: "/student/schedule",
            priority: "normal",
            subjectType: "LessonNote",
            subjectId: saved.id,
          })),
        });
        notified = recipients.length;
      }

      await auditRow(tx, {
        actorId: scope.userId,
        action: "lesson_note.written_by_tutor",
        entityType: "LessonNote",
        entityId: saved.id,
        after: { shared: true, notified, hasPrivateNote: Boolean(privateNote), studentRating: rating, homework: homeworkAudit },
      });
      return { notified, shared: true };
    });

    refreshTutorSurfaces();
    const saved = existed ? "Note updated." : "Note saved.";
    if (!outcome.shared) return { ok: true, message: `${saved} Not shared with the family.` };
    if (outcome.notified > 0) {
      return { ok: true, message: `${saved} Shared — ${outcome.notified} notified. Your private note was not sent.` };
    }
    return { ok: true, message: `${saved} Already shared with the family.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Homework — tracked, handed in, marked                                      */
/* -------------------------------------------------------------------------- */

/**
 * The tracked homework on a note the tutor is about to edit.
 *
 * Asked for when the form opens, as the lesson plans are: the desk's rows
 * carry the note's words, and the due date and files live on the `Homework`
 * row beside them. The form does not save until this answers — a save
 * without it would send an empty date and no files, and strip both.
 */
export async function noteHomeworkAction(
  sessionId: string,
): Promise<
  | { ok: true; homework: { due: string; files: HomeworkFile[]; handedIn: number } | null }
  | { ok: false; error: string }
> {
  if (typeof sessionId !== "string" || !sessionId.trim()) return { ok: false, error: "Which class is this note for?" };
  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const row = await prisma.homework.findFirst({
      where: { tutorId: scope.tutorId, lessonNote: { sessionId: sessionId.trim(), tutorId: scope.tutorId } },
      orderBy: { createdAt: "asc" },
      select: { dueAt: true, attachments: true, _count: { select: { submissions: true } } },
    });
    if (!row) return { ok: true, homework: null };
    return {
      ok: true,
      homework: {
        // The date the tutor picked, in the zone they picked it in.
        due: row.dueAt ? inZone(row.dueAt, scope.timezone).date : "",
        files: readFiles(row.attachments),
        handedIn: row._count.submissions,
      },
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Mark handed-in work: a mark, feedback, or both (teacherplan T3 "Homework
 * review").
 *
 * Scoped through the homework's tutor, so another tutor's student's work is
 * not found. The write names the version the tutor read: a student who hands
 * in a new version while the tutor is typing is not marked unseen — the
 * update matches nothing and the tutor is told to look again.
 */
export async function reviewHomeworkAction(form: FormData): Promise<Result> {
  const parsed = reviewSchema.safeParse({
    submissionId: form.get("submissionId") ?? "",
    submittedAt: form.get("submittedAt") ?? "",
    mark: form.get("mark") ?? "",
    feedback: form.get("feedback") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;
  // HomeworkSubmission_review_check refuses this too; a sentence beats its error.
  if (!input.mark && !input.feedback) {
    return {
      ok: false,
      error: "Give a mark, write some feedback, or both. A review that says nothing reads to the student as ignored.",
    };
  }
  const seen = new Date(input.submittedAt);
  if (Number.isNaN(seen.getTime())) return { ok: false, error: "Reload the page and mark it again." };

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const found = await prisma.homeworkSubmission.findFirst({
      where: { id: input.submissionId, homework: { tutorId: scope.tutorId } },
      select: {
        id: true,
        studentId: true,
        reviewedAt: true,
        mark: true,
        homework: { select: { session: { select: { subject: true } } } },
      },
    });
    if (!found) return { ok: false, error: "That work was not handed in to you." };

    const mark = input.mark || null;
    const feedback = input.feedback || null;
    // See `blockedBy`: the mark is the fact; the feedback is the tutor's words.
    const told = (await blockedBy(scope, found.studentId)) ? null : feedback;
    const actor = await actorFields(scope);
    await prisma.$transaction(async (tx) => {
      const marked = await tx.homeworkSubmission.updateMany({
        where: { id: found.id, submittedAt: seen },
        data: { mark, feedback, reviewedAt: new Date(), reviewedById: scope.userId },
      });
      if (marked.count !== 1) {
        throw new Refused("Your student handed in a new version while you were marking. Reload to see it, then mark that one.");
      }
      await tx.notification.create({
        data: {
          userId: found.studentId,
          ...actor,
          kind: "homework.reviewed",
          title: `${found.homework.session.subject} homework — marked`,
          body: [mark ? `Mark: ${mark}` : null, told].filter((line): line is string => line !== null).join("\n"),
          href: "/student/schedule",
          priority: "normal",
          subjectType: "HomeworkSubmission",
          subjectId: found.id,
        },
      });
      await auditRow(tx, {
        actorId: scope.userId,
        action: found.reviewedAt ? "homework.review_changed_by_tutor" : "homework.reviewed_by_tutor",
        entityType: "HomeworkSubmission",
        entityId: found.id,
        before: found.reviewedAt ? { mark: found.mark } : null,
        after: { mark, hasFeedback: Boolean(feedback) },
      });
    });

    refreshTutorSurfaces();
    revalidatePath("/student/schedule");
    return { ok: true, message: found.reviewedAt ? "Review updated. Your student has been told." : "Marked. Your student has been told." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Reschedule and cancel                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Move a class.
 *
 * The old row goes to `rescheduled`, which `holdsItsSlot` treats as releasing
 * its time, and a new row carries `rescheduledFromId` — so the vacated slot is
 * bookable at once and the history still shows the family was told a different
 * time.
 */
export async function rescheduleSessionAction(form: FormData): Promise<Result> {
  const parsed = rescheduleSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    date: form.get("date") ?? "",
    time: form.get("time") ?? "",
    timezone: form.get("timezone") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;
  const zone = safeZone(input.timezone);

  try {
    const before = await prisma.teachingSession.findFirst({
      where: ownedSessionWhere(scope.tutorId, input.sessionId),
      select: {
        id: true,
        tutorId: true,
        studentId: true,
        packageId: true,
        bookingId: true,
        subject: true,
        scheduledAt: true,
        durationMinutes: true,
        mode: true,
        status: true,
        meetLink: true,
      },
    });
    if (!before) return { ok: false, error: "That class is not on your calendar." };
    if (before.status !== "scheduled") {
      return { ok: false, error: `This class is ${before.status}, so there is nothing to move.` };
    }

    const at = fromZone({ date: input.date, time: input.time }, zone);
    if (!at) {
      return {
        ok: false,
        error: `${input.date} ${input.time} does not exist in ${zone} — that is the hour the clocks skip. Pick another time.`,
      };
    }
    // A class moved into the past is a class nobody can attend, and one that
    // can then be marked straight away.
    if (at.getTime() <= Date.now()) {
      return { ok: false, error: `${input.date} ${input.time} (${zone}) has already passed. Pick a time that is still to come.` };
    }

    // Everything this tutor or this student has around the new time, so the
    // clash check sees both halves of a double booking.
    const window = 12 * 3_600_000;
    const neighbours = await prisma.teachingSession.findMany({
      where: {
        scheduledAt: { gte: new Date(at.getTime() - window), lt: new Date(at.getTime() + window) },
        OR: [
          { tutorId: before.tutorId },
          ...(before.studentId ? [{ studentId: before.studentId }] : []),
        ],
      },
      select: { id: true, scheduledAt: true, durationMinutes: true, status: true, tutorId: true, studentId: true, subject: true },
      take: 100,
    });

    const candidate: SessionWindow = {
      id: before.id,
      scheduledAt: at,
      durationMinutes: before.durationMinutes,
      tutorId: before.tutorId,
      studentId: before.studentId,
    };
    const conflicts = findConflicts(candidate, neighbours);
    if (conflicts.length > 0) {
      /**
       * The subject and time are named only for this tutor's own classes. The
       * student's classes with other tutors are that family's business: named,
       * a refusal that changes nothing let any tutor with one class probe
       * candidate times and map the child's whole timetable.
       */
      const names = conflicts.map((conflict) => {
        const other = neighbours.find((row) => row.id === conflict.with.id);
        return other?.tutorId === before.tutorId
          ? `${conflict.reason} (${other.subject} at ${inZone(conflict.with.scheduledAt, zone).time})`
          : conflict.reason;
      });
      return { ok: false, error: `That time is not free. ${[...new Set(names)].join(" ")}` };
    }

    const studentBlocked = before.studentId ? await blockedBy(scope, before.studentId) : false;
    // The family is told the new time on their own clock when it is known.
    const theirs = before.studentId ? ((await studentZones([before.studentId])).get(before.studentId) ?? null) : null;
    const familyClock = theirs ?? zone;

    const actor = await actorFields(scope);
    const moved = await prisma.$transaction(async (tx) => {
      const released = await tx.teachingSession.updateMany({
        where: { id: before.id, tutorId: scope.tutorId, status: "scheduled" },
        data: { status: "rescheduled" },
      });
      if (released.count === 0) {
        throw new Refused("This class changed while you were looking at it. Reload before moving it again.");
      }
      await syncDemoFromSession(tx, before.id, { movedTo: at });

      const created = await tx.teachingSession.create({
        data: {
          tutorId: before.tutorId,
          studentId: before.studentId,
          packageId: before.packageId,
          bookingId: before.bookingId,
          subject: before.subject,
          scheduledAt: at,
          durationMinutes: before.durationMinutes,
          mode: before.mode,
          status: "scheduled",
          meetLink: before.meetLink,
          rescheduledFromId: before.id,
          createdById: scope.userId,
        },
        select: { id: true },
      });

      if (before.studentId) {
        await tx.notification.create({
          data: {
            userId: before.studentId,
            ...actor,
            kind: "session.rescheduled",
            title: `${before.subject} — moved`,
            // See `blockedBy`: the new time always goes, the tutor's reason does not.
            body: `Your class has moved to ${inZone(at, familyClock).label} (${zoneName(familyClock)}).${studentBlocked ? "" : ` ${input.reason}`}`,
            href: "/student/schedule",
            priority: "urgent",
            subjectType: "TeachingSession",
            subjectId: created.id,
          },
        });
      }

      await auditRow(tx, {
        actorId: scope.userId,
        action: "session.rescheduled_by_tutor",
        entityType: "TeachingSession",
        entityId: before.id,
        before: { scheduledAt: before.scheduledAt.toISOString() },
        after: { scheduledAt: at.toISOString(), replacementId: created.id },
        metadata: { reason: input.reason, typedAs: `${input.date} ${input.time}`, typedIn: zone },
      });

      return created.id;
    });

    refreshTutorSurfaces();
    const forThem =
      theirs !== null && inZone(at, theirs).label !== inZone(at, zone).label
        ? ` — ${inZone(at, theirs).label} for the family (${zoneName(theirs)})`
        : "";
    return {
      ok: true,
      message: `Moved to ${inZone(at, zone).label} (${zoneName(zone)})${forThem}. The family has been told. Reference ${moved}.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Schedule                                                                   */
/* -------------------------------------------------------------------------- */

/** Blank, or a zone this runtime knows. */
const optionalZoneSchema = z
  .string({ message: "Pick a time zone from the list." })
  .trim()
  .refine((value) => value === "" || isValidTimeZone(value), "Pick a time zone from the list.");

/** "Europe/Lisbon", "America/Los Angeles": the zone as a person reads it. */
function zoneName(zone: string): string {
  return zone.replace(/_/g, " ");
}

const scheduleSchema = z.object({
  studentId: z.string({ message: "Pick the student." }).trim().min(1, "Pick the student."),
  subject: z
    .string({ message: "What are you teaching?" })
    .trim()
    .min(2, "Say what you are teaching, in at least 2 characters.")
    .max(120, "Keep the subject under 120 characters."),
  date: dateSchema,
  time: timeSchema,
  timezone: zoneSchema,
  durationMinutes: z
    .string({ message: "How long is the class?" })
    .trim()
    .regex(/^\d{1,3}$/, "Give the length in whole minutes.")
    .transform(Number)
    .refine((value) => value >= 15 && value <= 240, "A class is between 15 and 240 minutes."),
  weeks: z
    .string({ message: "How many weeks?" })
    .trim()
    .regex(/^\d{1,2}$/, "Give the number of weeks as a whole number.")
    .transform(Number)
    .refine((value) => value >= 1 && value <= 26, "Repeat for 1 to 26 weeks."),
  /** The tutor's own zone, for their copy of the times. Defaults to the zone the time was typed in. */
  tutorTimezone: optionalZoneSchema,
  /** The student's zone, so the bell and the email give the family their own clock. */
  studentTimezone: optionalZoneSchema,
});

const DAY_MS = 86_400_000;

/** `date` plus `days` calendar days, as YYYY-MM-DD. Calendar arithmetic, so no zone is involved. */
function plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The tutor books a class — or the same slot every week — for one of their students.
 *
 * Before this a tutor had no way to put a class on the timetable from the
 * dashboard: an assigned student sat on the roster as "no class booked yet"
 * with nothing to press, and the only route was a "start a class" card buried
 * in the chat. The rules are the ones every other booking path keeps:
 *
 *  - only a student this tutor already has (`tutorHasStudent`): an assignment,
 *    a package, an accepted demo or a permanent chat;
 *  - classes come off the student's live package with this tutor, and never
 *    more than it has left or past the day it ends — teaching a lesson nobody
 *    paid for is how a tutor goes unpaid;
 *  - no clash with the tutor's or the student's other classes, checked for
 *    every week, and the whole series is refused if any week clashes;
 *  - the student hears on the bell and by email; the room is opened at once.
 */
export async function scheduleClassAction(form: FormData): Promise<Result> {
  const parsed = scheduleSchema.safeParse({
    studentId: form.get("studentId") ?? "",
    subject: form.get("subject") ?? "",
    date: form.get("date") ?? "",
    time: form.get("time") ?? "",
    timezone: form.get("timezone") ?? "",
    durationMinutes: form.get("durationMinutes") ?? "60",
    weeks: form.get("weeks") ?? "1",
    tutorTimezone: form.get("tutorTimezone") ?? "",
    studentTimezone: form.get("studentTimezone") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;
  /** The zone the date and time were typed in — the tutor's, or the student's. */
  const zone = safeZone(input.timezone);
  /** The tutor's clock, for everything said back to the tutor. */
  const mine = input.tutorTimezone || zone;
  /** The family's clock, when the tutor knows it. */
  const theirs = input.studentTimezone || null;

  try {
    if (!(await tutorHasStudent({ id: scope.tutorId, userId: scope.userId }, input.studentId))) {
      return {
        ok: false,
        error: "You can schedule classes only for your own students — one IB Gram assigned you, or who booked you.",
      };
    }

    const student = await prisma.user.findFirst({
      where: { id: input.studentId, deletedAt: null },
      select: { id: true, email: true, firstName: true, lastName: true },
    });
    if (!student) return { ok: false, error: "That student's account is no longer open." };
    const studentName = [student.firstName, student.lastName].filter(Boolean).join(" ").trim() || "your student";

    // Every week of the series, as UTC instants from the tutor's wall clock.
    const instants: Date[] = [];
    for (let week = 0; week < input.weeks; week += 1) {
      const date = plusDays(input.date, week * 7);
      const at = fromZone({ date, time: input.time }, zone);
      if (!at) {
        return { ok: false, error: `${date} ${input.time} does not exist in ${zone} — the clocks skip that hour. Pick another time.` };
      }
      instants.push(at);
    }
    const first = instants[0]!;
    const last = instants[instants.length - 1]!;
    if (first.getTime() <= Date.now()) {
      return { ok: false, error: `${input.date} ${input.time} (${zone}) has already passed. Pick a time that is still to come.` };
    }

    /**
     * The package these classes come off: the oldest live one with this
     * student, so the one running out first is used first.
     */
    const now = new Date();
    const pack = await prisma.tuitionPackage.findFirst({
      where: {
        tutorId: scope.tutorId,
        studentId: student.id,
        status: "active",
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { startsAt: "asc" },
      select: { id: true, sessionsTotal: true, sessionsUsed: true, expiresAt: true },
    });
    if (pack) {
      const booked = await prisma.teachingSession.count({ where: { packageId: pack.id, status: "scheduled" } });
      const free = Math.max(0, pack.sessionsTotal - pack.sessionsUsed - booked);
      if (free === 0) {
        return {
          ok: false,
          error: `Every session on ${studentName}'s package is already taught or booked (${pack.sessionsTotal} in all). Ask IB Gram to top it up before booking more.`,
        };
      }
      if (instants.length > free) {
        return {
          ok: false,
          error: `${studentName}'s package has ${free} session${free === 1 ? "" : "s"} left to book. Repeat for ${free} week${free === 1 ? "" : "s"} or fewer.`,
        };
      }
      if (pack.expiresAt && last.getTime() >= pack.expiresAt.getTime()) {
        return {
          ok: false,
          error: `${studentName}'s package ends on ${inZone(pack.expiresAt, mine).label}, and the last class would be after that. Book fewer weeks.`,
        };
      }
    }

    // Everything the tutor or the student has around the series, so the clash
    // check sees both halves of a double booking in every week.
    const window = 12 * 3_600_000;
    const neighbours = await prisma.teachingSession.findMany({
      where: {
        scheduledAt: { gte: new Date(first.getTime() - window), lt: new Date(last.getTime() + window) },
        OR: [{ tutorId: scope.tutorId }, { studentId: student.id }],
      },
      select: { id: true, scheduledAt: true, durationMinutes: true, status: true, tutorId: true, studentId: true, subject: true },
      take: 1000,
    });
    const clashes: string[] = [];
    instants.forEach((at, index) => {
      const conflicts = findConflicts(
        { id: `new-${index}`, scheduledAt: at, durationMinutes: input.durationMinutes, tutorId: scope.tutorId, studentId: student.id },
        neighbours,
      );
      for (const conflict of conflicts) {
        // As on Move: the student's classes with other tutors are not named.
        const other = neighbours.find((row) => row.id === conflict.with.id);
        clashes.push(
          other?.tutorId === scope.tutorId
            ? `${inZone(at, mine).label}: you already teach ${other.subject} at ${inZone(conflict.with.scheduledAt, mine).time}.`
            : `${inZone(at, mine).label}: ${studentName} already has a class then.`,
        );
      }
    });
    if (clashes.length > 0) {
      const shown = [...new Set(clashes)];
      return {
        ok: false,
        error: `That time is not free. ${shown.slice(0, 3).join(" ")}${shown.length > 3 ? ` And ${shown.length - 3} more.` : ""}`,
      };
    }

    // A student who blocked this tutor does not get classes put on their timetable by them.
    if (await blockedBy(scope, student.id)) {
      return { ok: false, error: "You cannot book classes for this student. Contact IB Gram support if you think this is wrong." };
    }
    const actor = await actorFields(scope);
    /**
     * One sentence per reader. The tutor reads their own clock, with the
     * family's beside it when it differs; the family reads theirs. A student in
     * Lisbon told "17:00 (Asia/Dubai)" has to do the sum, and gets it wrong.
     */
    const seriesIn = (clock: string) => {
      const firstLabel = `${inZone(first, clock).label} (${zoneName(clock)})`;
      return instants.length === 1
        ? `${input.subject} on ${firstLabel}, ${input.durationMinutes} minutes`
        : `${instants.length} weekly ${input.subject} classes, ${input.durationMinutes} minutes each, from ${firstLabel}`;
    };
    const series =
      theirs !== null && inZone(first, theirs).label !== inZone(first, mine).label
        ? `${seriesIn(mine)} — ${inZone(first, theirs).label} for ${studentName} (${zoneName(theirs)})`
        : seriesIn(mine);
    const studentSeries = seriesIn(theirs ?? mine);

    const ids = await prisma.$transaction(async (tx) => {
      const created: string[] = [];
      for (const at of instants) {
        const row = await tx.teachingSession.create({
          data: {
            tutorId: scope.tutorId,
            studentId: student.id,
            packageId: pack?.id ?? null,
            subject: input.subject,
            scheduledAt: at,
            durationMinutes: input.durationMinutes,
            mode: "online",
            status: "scheduled",
            createdById: scope.userId,
          },
          select: { id: true },
        });
        created.push(row.id);
      }

      await tx.notification.create({
        data: {
          userId: student.id,
          ...actor,
          kind: "session.scheduled",
          title: instants.length === 1 ? `${input.subject} — class booked` : `${input.subject} — ${instants.length} classes booked`,
          body: `${scope.displayName} booked ${studentSeries}.`,
          href: "/student/schedule",
          priority: "urgent",
          subjectType: "TeachingSession",
          subjectId: created[0]!,
        },
      });

      await auditRow(tx, {
        actorId: scope.userId,
        action: "session.scheduled_by_tutor",
        entityType: "TeachingSession",
        entityId: created[0]!,
        after: { studentId: student.id, packageId: pack?.id ?? null, sessionIds: created, firstAt: first.toISOString() },
        metadata: { typedAs: `${input.date} ${input.time}`, typedIn: zone, tutorZone: mine, studentZone: theirs, weeks: input.weeks },
      });
      return created;
    });

    // The classroom now rather than on first join, as the chat's "start a class"
    // does. A failure here is not fatal: the join path opens it again.
    await Promise.all(ids.map((id) => ensureStudioRoom(id).catch(() => undefined)));

    const base = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");
    const sent = await sendTemplatedEmail({
      eventType: "class.scheduled",
      templateKey: "automation.generic",
      to: student.email,
      variables: {
        heading: instants.length === 1 ? `Your ${input.subject} class is booked` : `Your ${input.subject} classes are booked`,
        name: studentName,
        body: `${scope.displayName} booked ${studentSeries}. Join from your timetable when it is time — the classroom opens 10 minutes before the start.`,
        ctaHref: `${base}/student/schedule/`,
        ctaLabel: "Open my timetable",
      },
    });

    refreshTutorSurfaces();
    revalidatePath("/tutor/students");
    revalidatePath("/student/schedule");
    revalidatePath("/student");
    const told = sent.ok
      ? `${studentName} has been told on their timetable and by email.`
      : `It is on ${studentName}'s timetable and bell; the email did not go (${sent.detail}).`;
    return { ok: true, message: `Booked ${series}. ${told}` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * What cancelling this class would cost, and what it does to the tutor's pay.
 *
 * The instant travels back with the figure and `cancelSessionAction` calls the
 * SAME function with the SAME instant — so the figure shown is the figure
 * charged, and the clock cannot tick across the free-notice boundary between
 * the dialog opening and the button being pressed.
 */
export async function quoteSessionCancellationAction(
  form: FormData,
): Promise<
  | { ok: true; quotedAt: string; fee: string; currency: string; waived: boolean; hoursBefore: number; lines: string[] }
  | { ok: false; error: string }
> {
  const sessionId = String(form.get("sessionId") ?? "").trim();
  if (!sessionId) return { ok: false, error: "Which class?" };

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const found = await valueOfOwnedSession(scope, sessionId);
    if (!found) return { ok: false, error: "That class is not on your calendar." };
    if (found.status !== "scheduled") return { ok: false, error: `This class is already ${found.status}.` };

    const quotedAt = new Date();
    const quote = quoteCancellation({
      scheduledAt: found.scheduledAt,
      sessionValue: found.value,
      now: quotedAt,
      reason: TUTOR_CANCEL,
      policy: await activeCancellationPolicy(),
    });
    const effect = payEffect({
      quote,
      sessionValue: found.value,
      currency: found.currency,
      reason: TUTOR_CANCEL,
    });

    return {
      ok: true,
      quotedAt: quotedAt.toISOString(),
      fee: toStored(quote.fee),
      currency: found.currency,
      waived: quote.waived,
      hoursBefore: Math.round(quote.hoursBefore * 10) / 10,
      lines: effect.lines,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Shared by the quote and the confirm, so both price the class identically. */
async function valueOfOwnedSession(
  scope: TutorScope,
  sessionId: string,
): Promise<{
  id: string;
  status: string;
  scheduledAt: Date;
  subject: string;
  studentId: string | null;
  packageId: string | null;
  value: string;
  currency: string;
} | null> {
  const row = await prisma.teachingSession.findFirst({
    where: ownedSessionWhere(scope.tutorId, sessionId),
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      durationMinutes: true,
      subject: true,
      studentId: true,
      packageId: true,
      bookingId: true,
      tutor: { select: { hourlyRate: true, currency: true } },
      package: { select: { ratePerSession: true, currency: true } },
    },
  });
  if (!row) return null;

  const currency = row.package?.currency ?? row.tutor?.currency ?? "INR";
  // A demo (`bookingId` set) is free, the rule t3-data's `valueOf` uses. At the
  // hourly rate, a late cancel charged the family for it and promised the tutor pay.
  const value =
    row.package?.ratePerSession !== null && row.package?.ratePerSession !== undefined
      ? toMoney(row.package.ratePerSession)
      : row.bookingId
        ? zero()
        : row.tutor?.hourlyRate
          ? toMoney(row.tutor.hourlyRate).mul(Math.max(0, row.durationMinutes)).dividedBy(60)
          : zero();

  return {
    id: row.id,
    status: row.status,
    scheduledAt: row.scheduledAt,
    subject: row.subject,
    studentId: row.studentId,
    packageId: row.packageId,
    value: toStored(value),
    currency,
  };
}

/**
 * Cancel, charging exactly the figure that was quoted.
 *
 * The quote is recomputed server-side at the quoted instant and compared to
 * the figure the browser sends back. The browser is not the source of truth
 * for money; a quote that no longer reproduces means the class or the policy
 * moved underneath it.
 */
export async function cancelSessionAction(form: FormData): Promise<Result> {
  const parsed = cancelSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    quotedAt: form.get("quotedAt") ?? "",
    fee: form.get("fee") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const quotedAt = new Date(input.quotedAt);
    if (Number.isNaN(quotedAt.getTime())) return { ok: false, error: "That quote is unreadable. Reopen the dialog." };
    const ageMinutes = (Date.now() - quotedAt.getTime()) / 60_000;
    if (ageMinutes > 10 || ageMinutes < -1) {
      return { ok: false, error: "That quote is more than 10 minutes old, so the notice period may have moved. Reopen it for a fresh figure." };
    }

    const found = await valueOfOwnedSession(scope, input.sessionId);
    if (!found) return { ok: false, error: "That class is not on your calendar." };
    if (found.status !== "scheduled") return { ok: false, error: `This class is already ${found.status}.` };

    const quote = quoteCancellation({
      scheduledAt: found.scheduledAt,
      sessionValue: found.value,
      now: quotedAt,
      reason: TUTOR_CANCEL,
      policy: await activeCancellationPolicy(),
    });
    if (toStored(quote.fee) !== toStored(toMoney(input.fee))) {
      return {
        ok: false,
        error: `The fee has changed since it was quoted (${toStored(quote.fee)} now, ${input.fee} on screen). Reopen the dialog.`,
      };
    }

    const studentBlocked = found.studentId ? await blockedBy(scope, found.studentId) : false;

    const actor = await actorFields(scope);
    const attribute = await phase14Ready();
    let burned: { id: string; sessionsTotal: number; usedBefore: number } | null = null;
    await prisma.$transaction(async (tx) => {
      const applied = await tx.teachingSession.updateMany({
        where: { id: found.id, tutorId: scope.tutorId, status: "scheduled" },
        data: {
          status: "cancelled",
          // Decimal column, fixed-scale string. Never a float.
          cancellationFee: toStored(quote.fee),
          cancelledAt: quotedAt,
          cancelledById: scope.userId,
          // Always the tutor's from here (see TUTOR_CANCEL). A family that wants
          // to cancel does it from its own schedule, which records it as theirs.
          ...(attribute ? { cancelledBy: TUTOR_CANCEL } : {}),
          cancellationNote: `${quote.explanation} — ${input.reason}`,
        },
      });
      if (applied.count === 0) {
        throw new Refused("This class changed while you were looking at it. Reload before cancelling again.");
      }
      await syncDemoFromSession(tx, found.id, { endedAs: "cancelled", at: quotedAt, reason: input.reason });

      let consumedPrepaidSession = false;
      if (quote.consumesSession && found.packageId) {
        // Locked before it is read, so a refund taking or giving back lessons cannot move it under this decision.
        await tx.$queryRaw`SELECT id FROM "TuitionPackage" WHERE id = ${found.packageId} FOR UPDATE`;
        const pkg = await tx.tuitionPackage.findUnique({
          where: { id: found.packageId },
          select: { id: true, sessionsUsed: true, sessionsTotal: true, status: true },
        });
        if (pkg && pkg.status === "active" && pkg.sessionsUsed < pkg.sessionsTotal) {
          const consumed = await tx.tuitionPackage.updateMany({
            where: { id: pkg.id, sessionsUsed: pkg.sessionsUsed, status: "active" },
            data: { sessionsUsed: pkg.sessionsUsed + 1, status: statusAfterDelivery(pkg) },
          });
          // Read from the WRITE, not the intent: the ledger account depends on
          // whether a prepaid session was actually burned.
          consumedPrepaidSession = consumed.count > 0;
          if (consumedPrepaidSession) burned = { id: pkg.id, sessionsTotal: pkg.sessionsTotal, usedBefore: pkg.sessionsUsed };
        }
      }

      const feeEntries = recordCancellationFee({
        txnId: `tcxl_${found.id}_${quotedAt.getTime()}`,
        sessionId: found.id,
        fee: quote.fee,
        fromDeferred: consumedPrepaidSession,
        currency: found.currency,
        entryDate: quotedAt,
        note: `${found.subject} — ${quote.explanation}`,
      });
      if (feeEntries.length > 0) {
        await tx.ledgerEntry.createMany({ data: toStoredEntries(feeEntries) });
      }

      if (found.studentId) {
        await tx.notification.create({
          data: {
            userId: found.studentId,
            ...actor,
            kind: "session.cancelled",
            title: `${found.subject} — cancelled`,
            // See `blockedBy`: that it is cancelled always goes, the tutor's reason does not.
            body: studentBlocked ? quote.explanation : `${quote.explanation} ${input.reason}`,
            href: "/student/schedule",
            priority: "urgent",
            subjectType: "TeachingSession",
            subjectId: found.id,
          },
        });
      }

      await auditRow(tx, {
        actorId: scope.userId,
        action: "session.cancelled_by_tutor",
        entityType: "TeachingSession",
        entityId: found.id,
        before: { status: "scheduled" },
        after: { status: "cancelled", cancellationFee: toStored(quote.fee) },
        metadata: {
          cancelledBy: TUTOR_CANCEL,
          reason: input.reason,
          quotedAt: input.quotedAt,
          currency: found.currency,
          consumedPrepaidSession,
          hoursBefore: Math.round(quote.hoursBefore * 100) / 100,
        },
      });
    });

    // A late cancel burns a lesson, so it can cross the low-balance line too.
    // After the commit, never inside it (see emit.ts).
    if (burned) {
      const pkg: { id: string; sessionsTotal: number; usedBefore: number } = burned;
      await emitLowBalance({ id: pkg.id, sessionsTotal: pkg.sessionsTotal, subject: found.subject }, pkg.usedBefore, pkg.usedBefore + 1);
    }

    refreshTutorSurfaces();
    return {
      ok: true,
      message: quote.waived
        ? `Cancelled with no charge. ${quote.explanation} You are not paid for this class.`
        : `Cancelled. ${quote.explanation} You are not paid for this class.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Parent report                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Send the weekly report, as edited.
 *
 * The body is whatever the tutor approved on screen, which is the point of
 * generating it rather than sending it: a draft nobody read is worse than no
 * report. It is still checked against the tutor's own roster first, so a
 * student id from the form cannot address somebody else's family.
 */
export async function sendParentReportAction(form: FormData): Promise<Result> {
  const parsed = reportSchema.safeParse({
    studentId: form.get("studentId") ?? "",
    body: form.get("body") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    // Scoped: the student must be one this tutor has actually taught.
    const taught = await prisma.teachingSession.findFirst({
      where: { tutorId: scope.tutorId, studentId: input.studentId },
      select: { id: true },
    });
    if (!taught) return { ok: false, error: "You have not taught that student." };
    const studentBlocked = await blockedBy(scope, input.studentId);

    const actor = await actorFields(scope);
    const notified = await prisma.$transaction(async (tx) => {
      const members = await tx.familyMember.findMany({
        where: {
          leftAt: null,
          family: { members: { some: { userId: input.studentId, leftAt: null } } },
        },
        select: { userId: true, role: true },
      });
      // `role` is free text and an import writes "Parent": read it as family.ts does.
      const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
      const recipients = [...new Set(parents.map((parent) => parent.userId))];
      if (recipients.length === 0) recipients.push(input.studentId);
      // See `blockedBy`: up to 6,000 characters of the tutor's words, so never
      // to a student who blocked them. The count below stays the same.
      const delivered = studentBlocked ? recipients.filter((id) => id !== input.studentId) : recipients;

      await tx.notification.createMany({
        data: delivered.map((userId) => ({
          userId,
          ...actor,
          kind: "tutor.weekly_report",
          title: `Weekly report from ${scope.displayName}`,
          body: input.body,
          href: "/student/schedule",
          priority: "normal",
          subjectType: "User",
          subjectId: input.studentId,
        })),
      });

      await auditRow(tx, {
        actorId: scope.userId,
        action: "tutor.weekly_report_sent",
        entityType: "User",
        entityId: input.studentId,
        metadata: { recipients: recipients.length, characters: input.body.length },
      });

      return recipients.length;
    });

    refreshTutorSurfaces();
    return { ok: true, message: `Report sent to ${notified} ${notified === 1 ? "person" : "people"}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The generated draft, before the tutor edits it.
 *
 * A server action rather than a loader because the week is chosen on screen:
 * the picker changes and the draft follows without a navigation.
 */
export async function draftParentReportAction(
  form: FormData,
): Promise<{ ok: true; body: string; headline: string } | { ok: false; error: string }> {
  const studentId = String(form.get("studentId") ?? "").trim();
  const weekStart = String(form.get("weekStart") ?? "").trim();
  if (!studentId) return { ok: false, error: "Pick a student." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return { ok: false, error: "Pick the week to report on." };

  const scope = await requireTutor();
  if (isResult(scope)) return scope;

  try {
    const from = fromZone({ date: weekStart, time: "00:00" }, scope.timezone);
    if (!from) return { ok: false, error: "That week does not start on a real local time. Pick another." };
    const to = new Date(from.getTime() + 7 * 86_400_000);

    const draft = await loadReportDraft(scope, studentId, from, to);
    if (draft === MIGRATION_PENDING) {
      return { ok: false, error: "The teaching tables are not switched on in this environment yet." };
    }
    if (!draft) return { ok: false, error: "There are no classes with that student in that week." };

    const report = buildParentReport({
      studentName: draft.studentName,
      from: draft.from,
      to: draft.to,
      sessions: draft.sessions,
    });
    return { ok: true, body: report.body, headline: report.headline };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
