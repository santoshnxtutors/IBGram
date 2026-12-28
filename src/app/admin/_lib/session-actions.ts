"use server";

import { classAudience, emitLowBalance } from "@/lib/automation/emit";
import { dispatchEvent } from "@/lib/notifications/event";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";
import { cancelledByFromAdminReason, cancelledByFromAttendance } from "@/lib/admin/attribution";
import { columnReady } from "@/lib/admin/schema-ready";
import { syncDemoFromSession } from "@/lib/studio/demo-booking";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { commissionFor } from "@/lib/money/commission";
import { toMoney, toStored, zero, type Money } from "@/lib/money/decimal";
import {
  recordCancellationFee,
  recordOneOffSessionDelivered,
  recordSessionDelivered,
  toStoredEntries,
  type EntryDraft,
} from "@/lib/money/ledger";
import { statusAfterDelivery } from "@/lib/packages/balance";
import {
  ATTENDANCE_LABELS,
  isAttendanceStatus,
  resolveAttendance,
  type AttendanceStatus,
} from "@/lib/sessions/attendance";
import { quoteCancellation, type CancellationReason } from "@/lib/sessions/cancellation";
import { activeCancellationPolicy } from "@/lib/settings/store";
import { findConflicts, slotCovers } from "@/lib/sessions/conflicts";
import { planEndsAt, planPackageSessions, stillFree } from "@/lib/sessions/schedule";
import { fromZone, inZone, safeZone } from "@/lib/sessions/timezone";

import { AccessDeniedError, can, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { closureProblem, loadHolidays } from "./holiday-reads";
import { holidaysBlockingSession } from "@/lib/sessions/holidays";
import { loadRules } from "./commission-admin";
import {
  QUOTE_TTL_MINUTES,
  describeConflicts,
  isMissingColumnError,
  neighbouringSessions,
  packageScheduleInputs,
  sessionValueOf,
  type PackagePlan,
  type QuotedCancellation,
  type SessionActionResult,
} from "./sessions";

/**
 * Everything the four Phase 8 surfaces write.
 *
 * Shape copied from `./package-actions.ts` and `./thread-actions.ts`: every
 * action returns `{ ok }` or `{ error }` and NOTHING throws. A thrown server
 * action reaches the browser as an opaque digest, so an operator who has just
 * marked a class would not know whether it landed — and would mark it again,
 * which here means consuming a second session from a family's package.
 *
 * Three rules hold across all of them.
 *
 * **Every write goes through `mutateAs`**, which writes the audit row inside
 * the same transaction as the change. An unlogged correction is therefore
 * impossible rather than merely discouraged — and "the tutor said present and
 * ops changed it to absent" is exactly the fact a billing dispute turns on.
 *
 * **Money is `Decimal`.** Never a float, never `parseFloat`. In IEEE-754
 * `0.1 + 0.2` is `0.30000000000000004`, and a fee that disagrees with what was
 * charged is a dispute with a parent.
 *
 * **The concurrency guard lives in the Prisma `where`**, never in a
 * surrounding `if`: two requests can both pass an `if` before either writes,
 * and Postgres evaluates a `where` under the row lock so exactly one matches.
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no schema, no constant, no type-as-value. The zod schemas below are module
 * locals for that reason, and `page-exports.test.ts` enforces it.
 */

const SESSIONS = "/admin/sessions";
const ATTENDANCE = "/admin/attendance";
const TIMETABLE = "/admin/timetable";

/** A refusal raised INSIDE a transaction, to roll it back. */
class SessionRefused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof SessionRefused) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  // Both predicates: the same migration creates `TeachingSession` and ADDS two
  // columns to `TutorAvailability`, so an unmigrated environment answers a slot
  // write with P2022 (missing column) rather than P2021 (missing table). Both
  // are the same fact to the operator, and both are matched by code only.
  if (isMissingTableError(caught) || isMissingColumnError(caught)) {
    return "The teaching tables are not available on this environment yet — the Phase 8 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/* -------------------------------------------------------------------------- */
/* Schemas — a message on every rule                                          */
/* -------------------------------------------------------------------------- */

/**
 * The bundled zod reports "Invalid input" for any rule that does not carry its
 * own message, which tells the operator nothing about which field is wrong.
 * Every rule here has one.
 */
const idSchema = z.string({ message: "Which record?" }).trim().min(1, "Which record?");

const reasonSchema = z
  .string({ message: "A reason is required." })
  .trim()
  .min(8, "Write a reason of at least 8 characters — it goes on the audit row.");

const dateSchema = z
  .string({ message: "Pick a date." })
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date as YYYY-MM-DD.");

const timeSchema = z
  .string({ message: "Pick a time." })
  .trim()
  .regex(/^\d{1,2}:\d{2}$/, "Give the time as HH:MM on a 24-hour clock.");

/**
 * A duration, parsed from the string a `FormData` actually carries.
 *
 * Written as string → regex → transform rather than `z.coerce.number()`
 * because that is what arrives: coercion would turn `""` into `0` and report
 * it as "too small", which sends an operator looking for a number they never
 * typed.
 */
const durationSchema = z
  .string({ message: "How many minutes is the class?" })
  .trim()
  .regex(/^\d{1,3}$/, "A duration is a whole number of minutes.")
  .transform(Number)
  .refine((value) => value >= 15 && value <= 480, "A class is between 15 and 480 minutes.");

const zoneSchema = z
  .string({ message: "Which timezone is that time in?" })
  .trim()
  .min(1, "Which timezone is that time in?");

const createSchema = z.object({
  tutorId: idSchema,
  studentId: z.string({ message: "Student must be an id." }).trim(),
  subject: z
    .string({ message: "What subject is being taught?" })
    .trim()
    .min(2, "Give the subject at least 2 characters.")
    .max(120, "Keep the subject under 120 characters."),
  date: dateSchema,
  time: timeSchema,
  timezone: zoneSchema,
  durationMinutes: durationSchema,
  mode: z.enum(["online", "in-person"], { message: "Pick online or in-person." }),
  packageId: z.string({ message: "Package must be an id." }).trim(),
  meetLink: z
    .string({ message: "A meeting link must be text." })
    .trim()
    .max(500, "That link is too long."),
  reason: z.string({ message: "A note must be text." }).trim().max(500, "Keep the note under 500 characters."),
});

const rescheduleSchema = z.object({
  sessionId: idSchema,
  date: dateSchema,
  time: timeSchema,
  timezone: zoneSchema,
  reason: reasonSchema,
});

const cancelReasonSchema = z.enum(["student", "tutor", "operations", "no-show"], {
  message: "Say who cancelled: the family, the tutor, IB Gram, or nobody joined.",
});

const quoteSchema = z.object({ sessionId: idSchema, cancelledBy: cancelReasonSchema });

const confirmCancelSchema = z.object({
  sessionId: idSchema,
  cancelledBy: cancelReasonSchema,
  quotedAt: z
    .string({ message: "The quote is missing. Reopen the dialog." })
    .trim()
    .min(1, "The quote is missing. Reopen the dialog."),
  fee: z
    .string({ message: "The quoted fee is missing. Reopen the dialog." })
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, "The quoted fee is not a figure. Reopen the dialog."),
  reason: reasonSchema,
});

/**
 * A cancel from somebody without `money.rates`, who was never quoted. A fee
 * they send is not even read: comparing it with the real one would answer
 * "is the fee X?" for a viewer who may not know it.
 */
const unquotedCancelSchema = confirmCancelSchema.omit({ quotedAt: true, fee: true });

/** Said when a quote is asked for without `money.rates`. */
const FEES_ARE_FINANCE = "Only staff with finance access can see what cancelling a class would charge.";

const attendanceStatusSchema = z
  .string({ message: "Mark both the tutor and the student." })
  .refine(isAttendanceStatus, "Mark present, absent, late or excused.");

const attendanceSchema = z.object({
  sessionId: idSchema,
  tutorStatus: attendanceStatusSchema,
  studentStatus: attendanceStatusSchema,
  note: z.string({ message: "A note must be text." }).trim().max(500, "Keep the note under 500 characters."),
  reason: reasonSchema,
});

const slotSchema = z.object({
  slotId: z.string({ message: "Slot must be an id." }).trim(),
  tutorId: idSchema,
  dayOfWeek: z
    .string({ message: "Pick a day." })
    .trim()
    .regex(/^[0-6]$/, "A weekday is 0 (Sunday) to 6 (Saturday).")
    .transform(Number),
  startTime: timeSchema,
  endTime: timeSchema,
  timezone: zoneSchema,
  mode: z.enum(["online", "in-person"], { message: "Pick online or in-person." }),
  effectiveFrom: z.string({ message: "A date must be text." }).trim(),
  effectiveTo: z.string({ message: "A date must be text." }).trim(),
  reason: z.string({ message: "A note must be text." }).trim().max(500, "Keep the note under 500 characters."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

function optionalDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return new Date(`${value}T00:00:00.000Z`);
}

/* -------------------------------------------------------------------------- */
/* Create                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Book a class.
 *
 * The time arrives as a wall clock plus the zone it was typed in, and
 * `fromZone` turns that into the UTC instant stored in the column. Never
 * `new Date("2026-03-04T16:00")`, which would be read in the SERVER'S zone —
 * the exact bug that makes a Dubai family miss a lesson and the tutor look
 * absent for turning up on time.
 */
export async function createSessionAction(form: FormData): Promise<SessionActionResult> {
  const parsed = createSchema.safeParse({
    tutorId: form.get("tutorId") ?? "",
    studentId: form.get("studentId") ?? "",
    subject: form.get("subject") ?? "",
    date: form.get("date") ?? "",
    time: form.get("time") ?? "",
    timezone: form.get("timezone") ?? "",
    durationMinutes: form.get("durationMinutes") ?? "",
    mode: form.get("mode") ?? "online",
    packageId: form.get("packageId") ?? "",
    meetLink: form.get("meetLink") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireCapability("sessions.manage");
    const zone = safeZone(input.timezone);

    const at = fromZone({ date: input.date, time: input.time }, zone);
    if (!at) {
      return {
        ok: false,
        error: `${input.date} ${input.time} does not exist in ${zone} — that is the hour the clocks skip. Pick another time.`,
      };
    }

    const studentId = input.studentId || null;
    const existing = await neighbouringSessions({
      tutorId: input.tutorId,
      studentId,
      at,
      durationMinutes: input.durationMinutes,
    });
    const conflicts = findConflicts(
      {
        id: "new",
        scheduledAt: at,
        durationMinutes: input.durationMinutes,
        tutorId: input.tutorId,
        studentId,
      },
      existing,
    );
    if (conflicts.length > 0) {
      return { ok: false, error: describeConflicts(conflicts, zone) };
    }
    const closed = await closureProblem({ tutorId: input.tutorId, studentId, at, durationMinutes: input.durationMinutes, zone });
    if (closed) return { ok: false, error: closed };

    await mutateAs(ctx, {
      action: "session.create",
      entityType: "TeachingSession",
      reason: input.reason || undefined,
      after: { scheduledAt: at.toISOString(), tutorId: input.tutorId, studentId },
      metadata: { typedAs: `${input.date} ${input.time}`, typedIn: zone },
      run: async (tx) =>
        tx.teachingSession.create({
          data: {
            tutorId: input.tutorId,
            studentId,
            packageId: input.packageId || null,
            subject: input.subject,
            scheduledAt: at,
            durationMinutes: input.durationMinutes,
            mode: input.mode,
            status: "scheduled",
            meetLink: input.meetLink || null,
            createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          },
          select: { id: true },
        }),
    });

    revalidatePath(SESSIONS);
    revalidatePath(TIMETABLE);
    return { ok: true, message: `Booked for ${inZone(at, zone).label} (${zone}).` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Bulk-schedule a paid package                                               */
/* -------------------------------------------------------------------------- */

/**
 * Preview the calendar a paid package turns into.
 *
 * The phase's first "Done when" is *a paid package auto-generates
 * conflict-free sessions*. `planPackageSessions` does the planning and is
 * already tested exhaustively; this reads the facts it needs and hands back
 * the proposal — including how many it could NOT place, because "you asked for
 * 12 and I found 9" is actionable and silently scheduling 9 is discovered
 * weeks later by a family asking where their last three lessons went.
 */
export async function planPackageScheduleAction(
  form: FormData,
): Promise<{ ok: true; plan: PackagePlan } | { ok: false; error: string }> {
  const parsed = z
    .object({ packageId: idSchema, from: z.string({ message: "A date must be text." }).trim(), durationMinutes: durationSchema })
    .safeParse({
      packageId: form.get("packageId") ?? "",
      from: form.get("from") ?? "",
      durationMinutes: form.get("durationMinutes") ?? "60",
    });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    await requireCapability("sessions.manage");

    const { inputs, error } = await packageScheduleInputs(parsed.data.packageId);
    if (!inputs) return { ok: false, error: error ?? "That package no longer exists." };
    if (inputs.status !== "active") {
      return { ok: false, error: `This package is ${inputs.status}, so no classes can be drawn from it.` };
    }

    const remaining = Math.max(0, inputs.sessionsTotal - inputs.sessionsUsed);
    if (remaining === 0) {
      return { ok: false, error: "Every session on this package has already been delivered." };
    }

    const from = optionalDate(parsed.data.from) ?? new Date();
    const plan = planPackageSessions({
      count: remaining,
      tutorId: inputs.tutorId,
      studentId: inputs.studentId,
      slots: inputs.slots,
      existing: inputs.existing,
      from,
      defaultDurationMinutes: parsed.data.durationMinutes,
      tutorTimezone: inputs.tutorZone,
      studentTimezone: inputs.studentZone,
    });

    // A closure (platform, this tutor, this student) takes its date out of the
    // plan and into the "could not place" count.
    // ponytail: blocked dates are dropped, not re-planned further out; draw again from a later date if needed.
    const blocked = await blockedInstants(inputs.tutorId, inputs.studentId, plan.sessions.map((s) => s.scheduledAt), parsed.data.durationMinutes);
    if (blocked.size > 0) {
      plan.sessions = plan.sessions.filter((session) => !blocked.has(session.scheduledAt.getTime()));
      plan.unplaced += blocked.size;
      plan.note = `${blocked.size} date${blocked.size === 1 ? "" : "s"} fell inside a closure and ${blocked.size === 1 ? "was" : "were"} left out.${plan.note ? ` ${plan.note}` : ""}`;
    }

    const endsAt = planEndsAt(plan);
    return {
      ok: true,
      plan: {
        packageId: inputs.packageId,
        subject: inputs.subject,
        tutorName: inputs.tutorName,
        tutorZone: inputs.tutorZone,
        studentZone: inputs.studentZone,
        durationMinutes: parsed.data.durationMinutes,
        instants: plan.sessions.map((session) => session.scheduledAt.toISOString()),
        // Both clocks, from the plan's own rendering. The family's column is
        // not decoration: it is the one somebody reads out on the phone.
        lines: plan.sessions.map(
          (session) => `${session.tutorLocal} (${inputs.tutorZone})  ·  ${session.studentLocal} (${inputs.studentZone})`,
        ),
        unplaced: plan.unplaced,
        note: plan.note,
        endsAt: endsAt ? endsAt.toISOString() : null,
      },
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Book the previewed schedule.
 *
 * Creates EXACTLY the instants that were shown, not a fresh plan: re-planning
 * at save time would silently move a class the operator had already read out
 * to a parent. Each one is re-checked against the live calendar with
 * `stillFree` first, because between the preview and the button somebody else
 * may have booked the tutor — and a preview that was right when it was drawn
 * is not a promise that it is right when it is pressed.
 *
 * Every row is created in ONE transaction. A half-booked package is worse than
 * an unbooked one: the operator cannot tell which half, and running it again
 * would double the half that landed.
 */
export async function schedulePackageAction(form: FormData): Promise<SessionActionResult> {
  const parsed = z
    .object({
      packageId: idSchema,
      instants: z
        .string({ message: "The preview is missing. Draw the schedule again." })
        .trim()
        .min(1, "The preview is missing. Draw the schedule again."),
      durationMinutes: durationSchema,
      reason: reasonSchema,
    })
    .safeParse({
      packageId: form.get("packageId") ?? "",
      instants: form.get("instants") ?? "",
      durationMinutes: form.get("durationMinutes") ?? "60",
      reason: form.get("reason") ?? "",
    });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const instants = input.instants
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => new Date(value));
  if (instants.length === 0 || instants.some((at) => Number.isNaN(at.getTime()))) {
    return { ok: false, error: "That preview is unreadable. Draw the schedule again." };
  }

  try {
    const ctx = await requireConfirmed("sessions.manage", input.reason);

    const { inputs, error } = await packageScheduleInputs(input.packageId);
    if (!inputs) return { ok: false, error: error ?? "That package no longer exists." };
    if (inputs.status !== "active") {
      return { ok: false, error: `This package is ${inputs.status}, so no classes can be drawn from it.` };
    }

    const remaining = Math.max(0, inputs.sessionsTotal - inputs.sessionsUsed);
    if (instants.length > remaining) {
      return {
        ok: false,
        error: `This package has ${remaining} session${remaining === 1 ? "" : "s"} left but the preview holds ${instants.length}. Draw the schedule again.`,
      };
    }

    const proposals = instants.map((at) => ({
      scheduledAt: at,
      durationMinutes: input.durationMinutes,
      tutorLocal: inZone(at, inputs.tutorZone).label,
      studentLocal: inZone(at, inputs.studentZone).label,
    }));

    /**
     * Still inside the tutor's declared hours.
     *
     * The planner only ever proposes covered times, so this can only fail for
     * a tampered or stale preview — which is exactly why it is checked at the
     * boundary rather than trusted from the client.
     */
    const uncovered = proposals.filter(
      (proposal) =>
        !inputs.slots.some((slot) =>
          slotCovers(
            slot,
            {
              id: "candidate",
              scheduledAt: proposal.scheduledAt,
              durationMinutes: proposal.durationMinutes,
            },
            inZone,
          ),
        ),
    );
    if (uncovered.length > 0) {
      return {
        ok: false,
        error: `${uncovered.length} of these times is outside ${inputs.tutorName}'s declared hours (first: ${uncovered[0]!.tutorLocal} ${inputs.tutorZone}). Draw the schedule again.`,
      };
    }

    // Re-checked at write time: a closure declared after the preview still wins.
    const closed = await blockedInstants(inputs.tutorId, inputs.studentId, instants, input.durationMinutes);
    if (closed.size > 0) {
      return {
        ok: false,
        error: `${closed.size} of these times falls inside a closure declared since the preview. Draw the schedule again.`,
      };
    }

    const check = stillFree(proposals, inputs.tutorId, inputs.studentId, inputs.existing);
    if (!check.ok) {
      return {
        ok: false,
        error: `${check.clashes.length} of these times has been taken since the preview (first: ${check.clashes[0]!.tutorLocal} ${inputs.tutorZone}). Draw the schedule again.`,
      };
    }

    await mutateAs(ctx, {
      action: "session.bulk_schedule",
      entityType: "TuitionPackage",
      entityId: inputs.packageId,
      reason: input.reason,
      after: { scheduled: proposals.length },
      metadata: {
        tutorId: inputs.tutorId,
        studentId: inputs.studentId,
        durationMinutes: input.durationMinutes,
        instants: instants.map((at) => at.toISOString()),
        tutorZone: inputs.tutorZone,
        studentZone: inputs.studentZone,
      },
      run: async (tx) =>
        tx.teachingSession.createMany({
          data: proposals.map((proposal) => ({
            tutorId: inputs.tutorId,
            studentId: inputs.studentId,
            packageId: inputs.packageId,
            subject: inputs.subject,
            scheduledAt: proposal.scheduledAt,
            durationMinutes: proposal.durationMinutes,
            mode: "online",
            status: "scheduled",
            createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          })),
        }),
      // Writing a dozen rows plus the audit row needs longer than the 5s
      // default on a loaded database, and inheriting it would turn a slow
      // success into a P2028 the operator would retry.
      transaction: { timeout: 20_000, maxWait: 20_000 },
    });

    revalidatePath(SESSIONS);
    revalidatePath(TIMETABLE);
    return {
      ok: true,
      message: `Booked ${proposals.length} class${proposals.length === 1 ? "" : "es"} for ${inputs.subject}, the last on ${proposals.at(-1)!.tutorLocal} (${inputs.tutorZone}).`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Reschedule                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Move a class.
 *
 * A NEW row linked by `rescheduledFromId`, never an edit in place. The old row
 * goes to `rescheduled`, which `holdsItsSlot` treats as releasing its time, so
 * the vacated slot is immediately bookable and the history still shows that a
 * family was once told a different time.
 */
export async function rescheduleSessionAction(form: FormData): Promise<SessionActionResult> {
  const parsed = rescheduleSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    date: form.get("date") ?? "",
    time: form.get("time") ?? "",
    timezone: form.get("timezone") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("sessions.manage", input.reason);
    const zone = safeZone(input.timezone);

    const before = await prisma.teachingSession.findUnique({
      where: { id: input.sessionId },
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
    if (!before) return { ok: false, error: "That class no longer exists." };
    if (before.status !== "scheduled") {
      return {
        ok: false,
        error: `This class is ${before.status}, so there is nothing to move. Book a new one instead.`,
      };
    }

    const at = fromZone({ date: input.date, time: input.time }, zone);
    if (!at) {
      return {
        ok: false,
        error: `${input.date} ${input.time} does not exist in ${zone} — that is the hour the clocks skip. Pick another time.`,
      };
    }

    const existing = await neighbouringSessions({
      tutorId: before.tutorId,
      studentId: before.studentId,
      at,
      durationMinutes: before.durationMinutes,
    });
    const conflicts = findConflicts(
      {
        // The row being moved must not be reported as clashing with itself.
        id: before.id,
        scheduledAt: at,
        durationMinutes: before.durationMinutes,
        tutorId: before.tutorId,
        studentId: before.studentId,
      },
      existing,
    );
    if (conflicts.length > 0) return { ok: false, error: describeConflicts(conflicts, zone) };

    await mutateAs(ctx, {
      action: "session.reschedule",
      entityType: "TeachingSession",
      entityId: before.id,
      reason: input.reason,
      before: { scheduledAt: before.scheduledAt.toISOString(), status: before.status },
      after: { scheduledAt: at.toISOString(), status: "rescheduled" },
      metadata: { typedAs: `${input.date} ${input.time}`, typedIn: zone },
      run: async (tx) => {
        /**
         * The guard is the `where`, not an `if` above it.
         *
         * Two operators moving the same class at once would both pass a
         * status check in application code; only one of them matches a
         * `where` evaluated under the row lock, and the loser's whole
         * transaction — audit row included — unwinds.
         */
        const released = await tx.teachingSession.updateMany({
          where: { id: before.id, status: "scheduled" },
          data: { status: "rescheduled" },
        });
        if (released.count === 0) {
          throw new SessionRefused(
            "This class changed while you were looking at it — somebody else moved or cancelled it. Reload and check before moving it again.",
          );
        }
        await syncDemoFromSession(tx, before.id, { movedTo: at });

        return tx.teachingSession.create({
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
            createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          },
          select: { id: true },
        });
      },
    });
    // After the commit; never throws, and nothing is raised without named ids.
    const movedFor = await classAudience(before);
    if (movedFor.length > 0) {
      await dispatchEvent({
        type: "class.rescheduled",
        subjectType: "TeachingSession",
        subjectId: before.id,
        payload: { userIds: movedFor, subject: before.subject, scheduledAt: at.toISOString() },
      });
    }

    revalidatePath(SESSIONS);
    revalidatePath(TIMETABLE);
    return { ok: true, message: `Moved to ${inZone(at, zone).label} (${zone}).` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Cancellation — quote, then charge the quoted figure                        */
/* -------------------------------------------------------------------------- */

async function valueOfSession(sessionId: string): Promise<{
  session: {
    id: string;
    status: string;
    scheduledAt: Date;
    durationMinutes: number;
    packageId: string | null;
    tutorId: string;
    studentId: string | null;
    subject: string;
  };
  value: Money;
  currency: string;
} | null> {
  const row = await prisma.teachingSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      durationMinutes: true,
      packageId: true,
      bookingId: true,
      tutorId: true,
      studentId: true,
      subject: true,
      tutor: { select: { hourlyRate: true, currency: true } },
      package: { select: { ratePerSession: true, currency: true } },
    },
  });
  if (!row) return null;

  return {
    session: {
      id: row.id,
      status: row.status,
      scheduledAt: row.scheduledAt,
      durationMinutes: row.durationMinutes,
      packageId: row.packageId,
      tutorId: row.tutorId,
      studentId: row.studentId,
      subject: row.subject,
    },
    value: sessionValueOf({
      packageRate: row.package?.ratePerSession ?? null,
      // A demo is free, the rule t3-data's `valueOf` uses: with no hourly rate
      // `sessionValueOf` prices it at zero. At the hourly rate, a late cancel or
      // a no-show charged the family for a class they were promised free.
      tutorHourlyRate: row.bookingId ? null : (row.tutor?.hourlyRate ?? null),
      durationMinutes: row.durationMinutes,
    }),
    currency: row.package?.currency ?? row.tutor?.currency ?? "INR",
  };
}

/**
 * What cancelling this class would cost, quoted at one instant.
 *
 * The instant travels back with the figure and is handed to
 * `cancelSessionAction`, which calls the SAME function with the SAME `now`.
 * The plan's test is "the figure shown matches the figure charged", and that
 * only holds if the clock cannot tick across the free-notice boundary between
 * the dialog opening and the button being pressed.
 */
export async function quoteCancellationAction(
  form: FormData,
): Promise<{ ok: true; quote: QuotedCancellation } | { ok: false; error: string }> {
  const parsed = quoteSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    cancelledBy: form.get("cancelledBy") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    await requireCapability("sessions.manage");
    // The quote IS the fee, so it is finance.
    if (!(await can("money.rates"))) return { ok: false, error: FEES_ARE_FINANCE };

    const found = await valueOfSession(parsed.data.sessionId);
    if (!found) return { ok: false, error: "That class no longer exists." };
    if (found.session.status !== "scheduled") {
      return { ok: false, error: `This class is already ${found.session.status}.` };
    }

    const now = new Date();
    // The configured policy, or a copy of `DEFAULT_POLICY` when nothing is set.
    // `quoteCancellation` keeps its signature; only the argument changed.
    const quote = quoteCancellation({
      scheduledAt: found.session.scheduledAt,
      sessionValue: found.value,
      now,
      reason: parsed.data.cancelledBy as CancellationReason,
      policy: await activeCancellationPolicy(),
    });

    return {
      ok: true,
      quote: {
        sessionId: found.session.id,
        reason: parsed.data.cancelledBy,
        quotedAt: now.toISOString(),
        fee: toStored(quote.fee),
        currency: found.currency,
        consumesSession: quote.consumesSession,
        waived: quote.waived,
        explanation: quote.explanation,
      },
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Cancel a class, or mark it a no-show, and charge exactly what was quoted.
 *
 * One action for both, because they are one decision: `quoteCancellation`
 * already treats "nobody joined" as a cancellation reason with its own
 * percentage, and the only difference downstream is which terminal status the
 * row lands in. Two actions would have meant two fee calculations, which is
 * precisely the drift the quote exists to prevent.
 *
 * The fee is RECOMPUTED here at the quoted instant and compared with the
 * figure the browser sent. A mismatch is refused rather than reconciled: the
 * browser is not the source of truth for money, and a quote whose figure no
 * longer reproduces means the session or the policy moved underneath it.
 */
export async function cancelSessionAction(form: FormData): Promise<SessionActionResult> {
  /**
   * Finance is shown the fee before it is charged; anybody else cancels
   * without a figure. They cannot be quoted — quoting needs `money.rates` — so
   * their fee is worked out by the same policy at this instant and is never
   * echoed back: not in the result, and not in a "the fee has changed"
   * refusal. The class still gets cancelled, as attendance still gets marked
   * by people who never see what it posts.
   *
   * Fails closed and never throws out of here (a thrown action is an opaque
   * digest): a failed read is treated as "no finance access", and
   * `requireConfirmed` below, inside the try, reads the same staff context.
   */
  const seesFees = await can("money.rates").catch(() => false);
  const raw = {
    sessionId: form.get("sessionId") ?? "",
    cancelledBy: form.get("cancelledBy") ?? "",
    quotedAt: form.get("quotedAt") ?? "",
    fee: form.get("fee") ?? "",
    reason: form.get("reason") ?? "",
  };
  const parsed = seesFees ? confirmCancelSchema.safeParse(raw) : unquotedCancelSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input: z.infer<typeof unquotedCancelSchema> & { quotedAt?: string; fee?: string } = parsed.data;

  try {
    const ctx = await requireConfirmed("sessions.manage", input.reason);

    const quotedAt = input.quotedAt === undefined ? new Date() : new Date(input.quotedAt);
    if (Number.isNaN(quotedAt.getTime())) {
      return { ok: false, error: "That quote is unreadable. Reopen the dialog." };
    }
    const ageMinutes = (Date.now() - quotedAt.getTime()) / 60_000;
    if (ageMinutes > QUOTE_TTL_MINUTES || ageMinutes < -1) {
      return {
        ok: false,
        error: `That quote is more than ${QUOTE_TTL_MINUTES} minutes old, so the notice period may have moved. Reopen the dialog for a fresh figure.`,
      };
    }

    const found = await valueOfSession(input.sessionId);
    if (!found) return { ok: false, error: "That class no longer exists." };
    if (found.session.status !== "scheduled") {
      return { ok: false, error: `This class is already ${found.session.status}.` };
    }

    // Same function, same instant: this is what makes the charged figure the
    // quoted figure rather than a second opinion about it.
    // The policy is re-read here rather than carried on the quote: the
    // fee-equality check below is what guarantees the charged figure is the
    // quoted one, so a policy edited mid-dialog is refused, not applied.
    const policy = await activeCancellationPolicy();
    const quote = quoteCancellation({
      scheduledAt: found.session.scheduledAt,
      sessionValue: found.value,
      now: quotedAt,
      reason: input.cancelledBy as CancellationReason,
      policy,
    });

    if (input.fee !== undefined && toStored(quote.fee) !== toStored(toMoney(input.fee))) {
      return {
        ok: false,
        error: `The fee has changed since it was quoted (${toStored(quote.fee)} now, ${input.fee} on screen). Reopen the dialog.`,
      };
    }

    const nextStatus = input.cancelledBy === "no-show" ? "no_show" : "cancelled";
    // Probed before the transaction: a missing column would abort it whole.
    const attribute = await columnReady("TeachingSession", "cancelledBy");
    const cancelledBy = cancelledByFromAdminReason(input.cancelledBy);
    let burnedPackage: { id: string; sessionsTotal: number; usedBefore: number } | null = null;

    await mutateAs(ctx, {
      action: input.cancelledBy === "no-show" ? "session.no_show" : "session.cancel",
      entityType: "TeachingSession",
      entityId: found.session.id,
      reason: input.reason,
      before: { status: found.session.status, cancellationFee: null },
      after: { status: nextStatus, cancellationFee: toStored(quote.fee) },
      metadata: {
        cancelledBy: input.cancelledBy,
        quotedAt: input.quotedAt ?? quotedAt.toISOString(),
        fee: toStored(quote.fee),
        currency: found.currency,
        consumesSession: quote.consumesSession,
        hoursBefore: Math.round(quote.hoursBefore * 100) / 100,
        policy,
      },
      run: async (tx) => {
        const applied = await tx.teachingSession.updateMany({
          where: { id: found.session.id, status: "scheduled" },
          data: {
            status: nextStatus,
            // Decimal column, fixed-scale string. Never a float.
            cancellationFee: toStored(quote.fee),
            cancelledAt: quotedAt,
            cancelledById: ctx.userId.startsWith("env:") ? null : ctx.userId,
            cancellationNote: `${quote.explanation} — ${input.reason}`,
            ...(attribute ? { cancelledBy } : {}),
          },
        });
        if (applied.count === 0) {
          throw new SessionRefused(
            "This class changed while you were looking at it — somebody else cancelled or moved it. Reload before cancelling again.",
          );
        }
        await syncDemoFromSession(tx, found.session.id, { endedAs: nextStatus, at: quotedAt, reason: input.reason });

        /**
         * A consumed session, when the policy says so.
         *
         * The guard is a compare-and-swap in the `where`: the row must still
         * hold the `sessionsUsed` this decision was made against. The absolute
         * value is written rather than an `increment`, so a losing racer
         * cannot add a second one on top of the winner's.
         */
        let consumedPrepaidSession = false;

        if (quote.consumesSession && found.session.packageId) {
          // Locked before it is read, so a refund taking or giving back lessons cannot move it under this decision.
          await tx.$queryRaw`SELECT id FROM "TuitionPackage" WHERE id = ${found.session.packageId} FOR UPDATE`;
          const pkg = await tx.tuitionPackage.findUnique({
            where: { id: found.session.packageId },
            select: { id: true, sessionsUsed: true, sessionsTotal: true, status: true },
          });
          if (pkg && pkg.status === "active" && pkg.sessionsUsed < pkg.sessionsTotal) {
            const burned = await tx.tuitionPackage.updateMany({
              where: { id: pkg.id, sessionsUsed: pkg.sessionsUsed, status: "active" },
              data: {
                sessionsUsed: pkg.sessionsUsed + 1,
                status: statusAfterDelivery(pkg),
              },
            });
            /**
             * Read from the WRITE, not from the intent.
             *
             * The update is a compare-and-swap, so it can legitimately apply to
             * zero rows when another operator consumed a session first. The
             * ledger entry below depends on which account the money comes from,
             * and that depends on whether a prepaid session was actually
             * burned — not on whether we meant to burn one. Using
             * `quote.consumesSession` here would release deferred revenue the
             * losing racer never touched, and the ledger would disagree with
             * the package.
             */
            consumedPrepaidSession = burned.count > 0;
            if (consumedPrepaidSession) {
              burnedPackage = { id: pkg.id, sessionsTotal: pkg.sessionsTotal, usedBefore: pkg.sessionsUsed };
            }
          }
        }

        /**
         * The fee, in the books.
         *
         * This was the gap: the fee was quoted to a parent, charged, written to
         * the session and recorded in audit metadata — and posted nowhere. So
         * `/admin/finance` under-reported by the total of every late
         * cancellation, invisibly, because both numbers were individually
         * correct and nothing compared them.
         *
         * Inside the same transaction as the status change and the package
         * burn: a fee in the ledger for a session that is still `scheduled`
         * would be a charge nobody can explain, and the reverse is the
         * under-reporting this fixes.
         *
         * A waived fee posts an empty group, so `createMany` with no rows is
         * the normal case inside the free window.
         */
        const feeEntries = recordCancellationFee({
          txnId: `cxl_${found.session.id}_${quotedAt.getTime()}`,
          sessionId: found.session.id,
          fee: quote.fee,
          fromDeferred: consumedPrepaidSession,
          // The whole session's liability is discharged when one is consumed,
          // not just the fee — see the note in `recordCancellationFee`.
          sessionValue: found.value,
          currency: found.currency,
          entryDate: quotedAt,
          note: `${found.session.subject} — ${quote.explanation}`,
        });
        if (feeEntries.length > 0) {
          await tx.ledgerEntry.createMany({ data: toStoredEntries(feeEntries) });
        }

        return {
          status: nextStatus,
          fee: toStored(quote.fee),
          postedToLedger: feeEntries.length > 0,
          fromDeferred: consumedPrepaidSession,
        };
      },
    });

    // A late cancel that burned a session is consumption too: the same event the
    // attendance path raises, after the commit, never able to fail the cancel.
    const burned = burnedPackage as { id: string; sessionsTotal: number; usedBefore: number } | null;
    if (burned) {
      await emitLowBalance(
        { id: burned.id, sessionsTotal: burned.sessionsTotal, status: "active", subject: found.session.subject },
        burned.usedBefore,
        burned.usedBefore + 1,
      );
    }
    // A no-show is not a cancellation: "Class cancelled" would tell the family
    // something untrue.
    const cancelledFor = nextStatus === "cancelled" ? await classAudience(found.session) : [];
    if (cancelledFor.length > 0) {
      await dispatchEvent({
        type: "class.cancelled",
        subjectType: "TeachingSession",
        subjectId: input.sessionId,
        payload: { userIds: cancelledFor, subject: found.session.subject, status: nextStatus },
      });
    }

    revalidatePath(SESSIONS);
    revalidatePath(ATTENDANCE);
    revalidatePath(TIMETABLE);
    const done = nextStatus === "no_show" ? "Marked as a no-show" : "Cancelled";
    return {
      ok: true,
      // The explanation gives the policy's percentage, never an amount, so it
      // is said to everybody; the figure only to finance.
      message: quote.waived
        ? `${done} with no charge. ${quote.explanation}`
        : seesFees
          ? `${done} and charged ${toStored(quote.fee)} ${found.currency}. ${quote.explanation}`
          : `${done}. ${quote.explanation}`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Attendance — three consequences, one transaction                           */
/* -------------------------------------------------------------------------- */

/**
 * Mark or correct attendance.
 *
 * The plan's "Done when" is that **remaining sessions, tutor earnings and the
 * parent notification all update together**. They are therefore all written
 * inside one `mutateAs` transaction, alongside the audit row: if any of them
 * fails, none of them happened, and there is no audit row claiming otherwise.
 *
 * ## Corrections apply the DELTA, not the mark
 *
 * A tutor marks their own class and operations can correct it afterwards, so
 * this action is called more than once for the same session. Re-applying the
 * consequences each time would consume a second session from the family's
 * package and credit the tutor twice for one hour of teaching.
 *
 * So the prior marks are replayed through `resolveAttendance` — the same
 * function, so the two readings cannot disagree — and only the difference is
 * written. Marking the same thing twice therefore has no financial effect at
 * all, which makes a double-click harmless rather than expensive.
 */
export async function markAttendanceAction(form: FormData): Promise<SessionActionResult> {
  const parsed = attendanceSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    tutorStatus: form.get("tutorStatus") ?? "",
    studentStatus: form.get("studentStatus") ?? "",
    note: form.get("note") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;
  const tutorStatus = input.tutorStatus as AttendanceStatus;
  const studentStatus = input.studentStatus as AttendanceStatus;

  try {
    const ctx = await requireConfirmed("attendance.manage", input.reason);
    const now = new Date();

    const session = await prisma.teachingSession.findUnique({
      where: { id: input.sessionId },
      select: {
        id: true,
        status: true,
        subject: true,
        scheduledAt: true,
        durationMinutes: true,
        packageId: true,
        tutorId: true,
        studentId: true,
        tutor: { select: { userId: true, hourlyRate: true, currency: true, displayName: true } },
        package: { select: { id: true, ratePerSession: true, currency: true, sessionsTotal: true, sessionsUsed: true, status: true } },
        attendance: { select: { userId: true, role: true, status: true } },
      },
    });
    if (!session) return { ok: false, error: "That class no longer exists." };
    if (session.status === "rescheduled") {
      return { ok: false, error: "This class was moved. Mark the class that replaced it." };
    }
    if (!session.studentId) {
      return {
        ok: false,
        error: "This class has no student, so there is nobody to mark. Attach a student first.",
      };
    }
    const tutorUserId = session.tutor?.userId ?? null;

    const rate = sessionValueOf({
      packageRate: session.package?.ratePerSession ?? null,
      tutorHourlyRate: session.tutor?.hourlyRate ?? null,
      durationMinutes: session.durationMinutes,
    });
    const currency = session.package?.currency ?? session.tutor?.currency ?? "INR";

    const outcome = resolveAttendance({ tutor: tutorStatus, student: studentStatus, tutorRate: rate });

    /**
     * What the previous marks already implied, replayed through the same
     * function. No student mark means nothing has been applied yet.
     *
     * A tutor with no login account has no `User` row, so no `Attendance` row
     * can point at them and their earlier status is simply not recorded
     * anywhere. In that case the submitted status is used as the prior one —
     * i.e. the tutor's half is assumed unchanged — which is the only
     * assumption available and keeps a re-mark idempotent, which is the
     * property that matters: marking the same thing twice must not consume a
     * second session from the family's package.
     */
    const prior = (() => {
      const priorStudent = session.attendance.find((mark) => mark.role === "student")?.status;
      if (!isAttendanceStatus(priorStudent)) return null;
      const recordedTutor = session.attendance.find((mark) => mark.role === "tutor")?.status;
      const priorTutor = isAttendanceStatus(recordedTutor)
        ? recordedTutor
        : tutorUserId
          ? null
          : tutorStatus;
      if (!priorTutor) return null;
      return resolveAttendance({ tutor: priorTutor, student: priorStudent, tutorRate: rate });
    })();

    /**
     * A tutor with no login account cannot have their mark CORRECTED.
     *
     * `Attendance.userId` is a required foreign key to `User`, so a tutor
     * without an account has no row anywhere holding their earlier status.
     * The replay above therefore substitutes the status being submitted right
     * now as the prior one — which makes a re-mark idempotent, but also makes
     * a genuine correction compute a delta of exactly zero.
     *
     * The old behaviour was the worst available: ops corrects "present" to
     * "absent", nothing reverses, the family keeps the burnt session, the
     * tutor keeps the money — and the action returns "tutor absent: session
     * not consumed, tutor not paid", which is the opposite of what the books
     * now say. The session row flips to `cancelled` while the ledger still
     * records a delivered class, and the two disagree permanently.
     *
     * Refusing is not the complete fix — that needs somewhere to persist the
     * mark, which means a nullable tutor-status column on `TeachingSession`
     * and a migration. It is strictly better than today: a clear refusal
     * instead of a silent, unrecoverable money error, and it blocks nothing
     * for the tutors who do have accounts.
     */
    if (!tutorUserId && prior !== null) {
      const recordedTutor = session.attendance.find((mark) => mark.role === "tutor")?.status;
      if (!isAttendanceStatus(recordedTutor)) {
        const priorStudent = session.attendance.find((mark) => mark.role === "student")?.status;
        const studentUnchanged = priorStudent === studentStatus;
        if (studentUnchanged) {
          return {
            ok: false,
            error:
              `${session.tutor?.displayName ?? "This tutor"} has no login account, so their original mark was never ` +
              `stored and this correction cannot be applied — it would leave the package and the tutor's pay ` +
              `unchanged while saying otherwise. Link a login to the tutor first, or adjust the package and the ` +
              `ledger directly in /admin/packages and /admin/finance.`,
          };
        }
      }
    }

    const consumeDelta = (outcome.consumesSession ? 1 : 0) - (prior?.consumesSession ? 1 : 0);
    const earnedBefore = prior?.tutorEarns ?? zero();
    const earningsDelta = outcome.tutorEarns.minus(earnedBefore);

    const split = commissionFor(rate, await loadRules({ enabledOnly: true }), {
      tutorId: session.tutorId,
      subject: session.subject,
      // The package rung of the ladder when the class came from a package.
      appliesTo: session.packageId ? "package" : "tuition",
      /**
       * The moment the teaching happened — `scheduledAt`, not `now`.
       *
       * This passed `now` under a comment claiming it did the opposite, and
       * `commission.ts` documents the field as "the moment the earning
       * happened — NOT 'now'". The consequence showed up on corrections,
       * because a reversal rebuilds the mirror group at correction time:
       *
       *   class taught 3 Nov under a 20% rule
       *   30% rule takes effect 5 Nov
       *   10 Nov: ops corrects the mark to tutor-absent
       *
       *   original : deferred dr 1,000 / commission cr 200 / payable cr 800
       *   reversal : deferred cr 1,000 / commission dr 300 / payable dr 700
       *   net      : payable still credited 100 for a class nobody taught
       *
       * Both groups balance, so the ledger audit stays clean while
       * `/admin/payouts` pays the residue. Pricing against the class's own
       * date makes the reversal reproduce the original exactly, and stops a
       * rule published this morning from repricing last month's teaching.
       */
      on: session.scheduledAt,
    });

    const attribute = await columnReady("TeachingSession", "cancelledBy");
    const cancelledBy = cancelledByFromAttendance(tutorStatus, outcome.sessionStatus);

    await mutateAs(ctx, {
      action: prior ? "session.attendance_corrected" : "session.attendance_marked",
      entityType: "TeachingSession",
      entityId: session.id,
      reason: input.reason,
      before: {
        status: session.status,
        tutor: session.attendance.find((m) => m.role === "tutor")?.status ?? null,
        student: session.attendance.find((m) => m.role === "student")?.status ?? null,
      },
      after: { status: outcome.sessionStatus, tutor: tutorStatus, student: studentStatus },
      metadata: {
        explanation: outcome.explanation,
        rate: toStored(rate),
        tutorEarns: toStored(outcome.tutorEarns),
        earningsDelta: toStored(earningsDelta),
        consumeDelta,
        commission: toStored(split.commission),
        commissionSource: split.source,
        currency,
        correction: Boolean(prior),
      },
      run: async (tx) => {
        /* 1 ── the marks themselves, one row per person per session.
         *
         * `upsert` on the `@@unique([sessionId, userId])` pair, so two tabs
         * marking at once produce one row: the guard is the constraint, not an
         * if-then-insert. The tutor's own login may not exist (a tutor without
         * a dashboard account), in which case only the student is marked and
         * the tutor's status still drives the outcome. */
        const people: Array<{ userId: string; role: string; status: AttendanceStatus }> = [
          { userId: session.studentId!, role: "student", status: studentStatus },
          ...(tutorUserId ? [{ userId: tutorUserId, role: "tutor", status: tutorStatus }] : []),
        ];
        for (const person of people) {
          await tx.attendance.upsert({
            where: { sessionId_userId: { sessionId: session.id, userId: person.userId } },
            create: {
              sessionId: session.id,
              userId: person.userId,
              role: person.role,
              status: person.status,
              markedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
              markedAt: now,
              note: input.note || null,
            },
            update: {
              status: person.status,
              markedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
              markedAt: now,
              note: input.note || null,
            },
          });
        }

        /* The status, claimed through the `where` rather than asserted above
         * it. A class somebody moved while this form was open must not be
         * marked: `rescheduled` is terminal on the old row, and the mark
         * belongs to the row that replaced it. */
        const claimed = await tx.teachingSession.updateMany({
          where: { id: session.id, status: { not: "rescheduled" } },
          data: {
            // No `endedAt`: the Studio's end owns it, and marking time is not when the class ended.
            status: outcome.sessionStatus,
            // A correction back to "completed" clears it, so the tutor is not blamed for a class they taught.
            ...(attribute ? { cancelledBy } : {}),
          },
        });
        if (claimed.count === 0) {
          throw new SessionRefused(
            "This class was moved while you were looking at it. Reload and mark the class that replaced it.",
          );
        }
        // A demo is two rows. A class that ends cancelled or as a no-show
        // closes its booking too, or the demo desk keeps listing it as
        // Confirmed and its reminders still go out. A delivered demo is left
        // for the desk to mark held.
        if (outcome.sessionStatus !== "completed") {
          await syncDemoFromSession(tx, session.id, { endedAs: outcome.sessionStatus, at: now, reason: input.reason });
        }

        /* 2 ── the package's remaining sessions.
         *
         * Compare-and-swap in the `where` on the exact `sessionsUsed` this
         * decision was made against, with the absolute new value written
         * rather than an `increment`: a losing racer matches nothing and its
         * whole transaction unwinds, instead of stacking a second increment on
         * top of the winner's. */
        if (consumeDelta !== 0 && session.package) {
          const pkg = session.package;
          const nextUsed = Math.max(0, pkg.sessionsUsed + consumeDelta);

          /**
           * A package cannot deliver more sessions than were sold.
           *
           * This guard was missing, and the consequence was not a display bug.
           * Phase 5's `consumeSessionAction` claims
           * `{ id, status: "active", sessionsUsed: <read>, sessionsTotal: { gt: <read> } }`;
           * this path claimed only `{ id, sessionsUsed }`. Since
           * `createSessionAction` accepts a `packageId` without checking what
           * is left, an eleventh class could be booked against a ten-session
           * package and marked present — burning an eleventh session and
           * posting an eleventh `recordSessionDelivered`.
           *
           * Every group still balanced, which is why no ledger audit caught
           * it, but `deferred_revenue` ended with a DEBIT balance: the books
           * stating we delivered more teaching than we ever sold. The family's
           * debt for that eleventh class existed nowhere, and
           * `/admin/payouts` paid the tutor for it.
           *
           * The `gt` applies only when consuming. A correction that gives a
           * session BACK must stay possible on an exhausted package — that is
           * exactly when it is most needed.
           */
          const applied = await tx.tuitionPackage.updateMany({
            where: {
              id: pkg.id,
              sessionsUsed: pkg.sessionsUsed,
              // The total as read, too: the status below is worked out from it, and a refund moves it.
              ...(consumeDelta > 0
                ? { status: "active", sessionsTotal: { equals: pkg.sessionsTotal, gt: pkg.sessionsUsed } }
                : { sessionsTotal: pkg.sessionsTotal }),
            },
            data: {
              sessionsUsed: nextUsed,
              status:
                nextUsed >= pkg.sessionsTotal
                  ? "exhausted"
                  : pkg.status === "exhausted"
                    ? "active"
                    : pkg.status,
            },
          });
          if (applied.count === 0) {
            throw new SessionRefused(
              consumeDelta > 0
                ? `This package had ${pkg.sessionsUsed} of ${pkg.sessionsTotal} sessions used when this page read it, and either none are left or it changed since (a session recorded, a top-up or a refund). Reload and check; if none are left, sell or extend the package before marking this class delivered.`
                : "This package changed while you were looking at it — somebody else recorded a session. Reload and check before marking again.",
            );
          }
        }

        /* 3 ── the tutor's earnings.
         *
         * `recordSessionDelivered` writes the balanced group Phase 5 already
         * uses, so `/admin/payouts` discharges exactly what is credited here.
         * A correction that un-earns posts the mirror group — the same drafts
         * with the columns swapped, which balances by construction because the
         * original did. */
        if (!earningsDelta.isZero() && session.packageId) {
          const positive = earningsDelta.isPositive();
          const magnitude = positive ? earningsDelta : earningsDelta.negated();
          // ponytail: a full-rate movement carries its commission; a partial
          // one (only reachable by changing the rate between two marks) credits
          // the whole magnitude to the tutor rather than guessing a split. The
          // group still balances; split it properly when per-session rates land.
          const commissionShare = magnitude.equals(rate) ? split.commission : zero();
          const drafts: EntryDraft[] = recordSessionDelivered({
            txnId: `sess_${session.id}_${positive ? "d" : "r"}_${now.getTime()}`,
            packageId: session.packageId,
            rate: magnitude,
            commission: commissionShare,
            currency,
            entryDate: now,
            note: `${session.subject} — ${outcome.explanation}`,
          });
          await tx.ledgerEntry.createMany({
            data: toStoredEntries(
              positive
                ? drafts
                : drafts.map((draft) => ({ ...draft, debit: draft.credit, credit: draft.debit })),
            ),
          });
        }

        /* 4 ── the parent notification.
         *
         * Inside the transaction, not after it. The plan says the three
         * consequences update together, and a notification raised outside
         * would let a family be told about a session the ledger never
         * recorded. The parents are the family's current `parent`/`guardian`
         * members; with none on file the student is told directly, because
         * silence is worse than telling the wrong one of two people. */
        if (outcome.notifyParent && outcome.parentMessage) {
          const members = await tx.familyMember.findMany({
            where: {
              leftAt: null,
              family: { members: { some: { userId: session.studentId!, leftAt: null } } },
            },
            select: { userId: true, role: true },
          });
          // `role` is free text and an import writes "Parent": read it as family.ts does.
          const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
          const recipients = [...new Set(parents.map((p) => p.userId))];
          if (recipients.length === 0) recipients.push(session.studentId!);

          await tx.notification.createMany({
            data: recipients.map((userId) => ({
              userId,
              kind: "session.attendance",
              title: `${session.subject} — ${ATTENDANCE_LABELS[studentStatus]}`,
              body: outcome.parentMessage,
              href: "/student/schedule",
              priority: outcome.sessionStatus === "cancelled" ? "urgent" : "normal",
              subjectType: "TeachingSession",
              subjectId: session.id,
            })),
          });
        }

        return { status: outcome.sessionStatus };
      },
    });

    // Committed: the CAS above either applied or unwound the whole write.
    if (consumeDelta > 0 && session.package) {
      await emitLowBalance(
        { id: session.package.id, sessionsTotal: session.package.sessionsTotal, status: session.package.status, subject: session.subject },
        session.package.sessionsUsed,
        session.package.sessionsUsed + consumeDelta,
      );
    }
    const markedFor = await classAudience({ studentId: session.studentId, tutorId: session.tutorId });
    if (markedFor.length > 0) {
      await dispatchEvent({
        type: "attendance.marked",
        subjectType: "TeachingSession",
        subjectId: session.id,
        payload: { userIds: markedFor, subject: session.subject, studentStatus, tutorStatus },
      });
      if (outcome.sessionStatus === "completed") {
        await dispatchEvent({
          type: "class.completed",
          subjectType: "TeachingSession",
          subjectId: session.id,
          payload: { userIds: markedFor, subject: session.subject },
        });
      }
      if (studentStatus === "absent") {
        await dispatchEvent({
          type: "attendance.absent",
          subjectType: "TeachingSession",
          subjectId: session.id,
          payload: { userIds: markedFor, subject: session.subject, studentStatus },
        });
      }
    }

    revalidatePath(ATTENDANCE);
    revalidatePath(SESSIONS);
    // What the tutor earns is a rate-derived figure: said only to finance.
    // After the commit, so it must not throw: a failed read just leaves it out.
    const sayEarnings = !outcome.tutorEarns.isZero() && (await can("money.rates").catch(() => false));
    return {
      ok: true,
      message: `${outcome.explanation}${sayEarnings ? ` Tutor earns ${toStored(outcome.tutorEarns)} ${currency}.` : ""}`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Timetable slots                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Add or edit a weekly availability slot.
 *
 * `timezone` is stored on the slot and never assumed. A tutor in Delhi
 * declaring "Wednesday 16:00-18:00" means Wednesday in Delhi, and `slotCovers`
 * compares in the slot's own zone — comparing UTC weekdays against an IST slot
 * reports every late-evening Gulf class as outside the tutor's availability.
 */
export async function saveSlotAction(form: FormData): Promise<SessionActionResult> {
  const parsed = slotSchema.safeParse({
    slotId: form.get("slotId") ?? "",
    tutorId: form.get("tutorId") ?? "",
    dayOfWeek: form.get("dayOfWeek") ?? "",
    startTime: form.get("startTime") ?? "",
    endTime: form.get("endTime") ?? "",
    timezone: form.get("timezone") ?? "",
    mode: form.get("mode") ?? "online",
    effectiveFrom: form.get("effectiveFrom") ?? "",
    effectiveTo: form.get("effectiveTo") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const [startHour, startMinute] = input.startTime.split(":").map(Number);
  const [endHour, endMinute] = input.endTime.split(":").map(Number);
  if (startHour! * 60 + startMinute! >= endHour! * 60 + endMinute!) {
    return { ok: false, error: "A slot has to end after it starts." };
  }

  const effectiveFrom = optionalDate(input.effectiveFrom);
  const effectiveTo = optionalDate(input.effectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) {
    return { ok: false, error: "The slot cannot stop applying before it starts." };
  }

  try {
    const ctx = await requireCapability("sessions.manage");
    const zone = safeZone(input.timezone);

    const data = {
      tutorId: input.tutorId,
      dayOfWeek: input.dayOfWeek,
      startTime: input.startTime,
      endTime: input.endTime,
      timezone: zone,
      mode: input.mode,
      isActive: true,
      effectiveFrom,
      effectiveTo,
    };

    await mutateAs(ctx, {
      action: input.slotId ? "timetable.slot_update" : "timetable.slot_create",
      entityType: "TutorAvailability",
      entityId: input.slotId || undefined,
      reason: input.reason || undefined,
      after: data,
      run: async (tx) =>
        input.slotId
          ? tx.tutorAvailability.update({
              where: { id: input.slotId },
              data,
              select: { id: true },
            })
          : tx.tutorAvailability.create({ data, select: { id: true } }),
    });

    revalidatePath(TIMETABLE);
    return { ok: true, message: `Slot saved in ${zone}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Retire a slot.
 *
 * Deactivated and dated, never deleted. A deleted slot erases why last term's
 * classes were scheduled the way they were, which is what
 * `effectiveFrom`/`effectiveTo` were added for.
 */
export async function retireSlotAction(form: FormData): Promise<SessionActionResult> {
  const parsed = z
    .object({ slotId: idSchema, on: z.string({ message: "A date must be text." }).trim() })
    .safeParse({ slotId: form.get("slotId") ?? "", on: form.get("on") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    const ctx = await requireCapability("sessions.manage");
    const on = optionalDate(parsed.data.on) ?? new Date();

    await mutateAs(ctx, {
      action: "timetable.slot_retire",
      entityType: "TutorAvailability",
      entityId: parsed.data.slotId,
      after: { isActive: false, effectiveTo: on },
      run: async (tx) => {
        const applied = await tx.tutorAvailability.updateMany({
          where: { id: parsed.data.slotId, isActive: true },
          data: { isActive: false, effectiveTo: on },
        });
        if (applied.count === 0) {
          throw new SessionRefused("That slot is already retired.");
        }
        return { id: parsed.data.slotId };
      },
    });

    revalidatePath(TIMETABLE);
    return { ok: true, message: "Slot retired. Classes already booked in it are untouched." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* One-off earnings — explicit, audited, impossible to post twice             */
/* -------------------------------------------------------------------------- */

const oneOffEarningsSchema = z.object({
  sessionId: z.string({ message: "A class id is required." }).trim().min(1, {
    message: "A class id is required.",
  }),
  reason: z.string({ message: "A reason is required." }).trim().min(8, {
    message: "Say why in at least 8 characters — this posts money to the books.",
  }),
});

/**
 * Put a delivered one-off class into the books.
 *
 * ## Why this is a button and not automatic
 *
 * `markAttendanceAction` posts tutor earnings only for **package** sessions.
 * That looked like a gap and is not one: `recordPayment` credits
 * `tutor_payable` the moment a student pays, so a one-off class that was paid
 * for has already credited its tutor. Posting again on delivery would credit
 * them twice, and `/admin/payouts` would pay it.
 *
 * It also cannot be decided automatically. `Payment` carries no `sessionId`
 * and no `packageId` — there is no link from a class to the payment that
 * covered it, which is a Phase 5 modelling gap. So the two available guesses
 * are "always post" (pay some tutors twice) and "never post" (never pay a
 * tutor for an unpaid one-off), and both are silent and wrong.
 *
 * So an operator decides, with a reason, and the system makes it impossible to
 * do twice. That is the honest shape for a question the data cannot answer.
 *
 * ## Why the row lock
 *
 * The idempotency guard cannot live in a Prisma `where` here, because the
 * write is a `createMany` of ledger rows and `createMany` has no `where`. A
 * plain count-then-insert is not enough either: Postgres defaults to READ
 * COMMITTED, so two concurrent transactions both count zero and both insert,
 * and the tutor is credited twice — exactly the failure this action exists to
 * prevent.
 *
 * `SELECT ... FOR UPDATE` on the session row serialises attempts against the
 * same class, so the second one waits, then sees the first one's rows and
 * refuses. This is the first row lock in this codebase; it is here because
 * money is the one place where "unlikely" is not good enough.
 */
export async function postOneOffEarningsAction(form: FormData): Promise<SessionActionResult> {
  const parsed = oneOffEarningsSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    // `payouts.manage`, not `sessions.manage`: this credits a tutor's payable
    // and the person allowed to schedule a class is not necessarily the person
    // allowed to decide what the business owes.
    const ctx = await requireConfirmed("payouts.manage", input.reason);
    const now = new Date();

    const session = await prisma.teachingSession.findUnique({
      where: { id: input.sessionId },
      select: {
        id: true,
        status: true,
        subject: true,
        durationMinutes: true,
        packageId: true,
        tutorId: true,
        tutor: { select: { hourlyRate: true, currency: true, displayName: true } },
      },
    });
    if (!session) return { ok: false, error: "That class no longer exists." };

    if (session.packageId) {
      return {
        ok: false,
        error:
          "This class came from a package, so its earnings are posted when attendance is marked. Nothing to do here.",
      };
    }
    if (session.status !== "completed") {
      return {
        ok: false,
        error: `This class is ${session.status}, not completed. Mark attendance first — the books should not show earnings for teaching that has not happened.`,
      };
    }

    const rate = sessionValueOf({
      packageRate: null,
      tutorHourlyRate: session.tutor?.hourlyRate ?? null,
      durationMinutes: session.durationMinutes,
    });
    if (rate.isZero()) {
      return {
        ok: false,
        error:
          "This class has no value to post — the tutor has no hourly rate on file, so there is no figure to credit. Set their rate first.",
      };
    }

    const currency = session.tutor?.currency ?? "INR";
    const split = commissionFor(rate, await loadRules({ enabledOnly: true }), {
      tutorId: session.tutorId,
      subject: session.subject,
      // The tuition rung, never the package rung: this class has no package.
      appliesTo: "tuition",
      on: now,
    });

    // Deterministic, so the guard below can recognise an earlier posting of
    // this exact class rather than guessing from accounts and dates.
    const txnId = `oneoff_${session.id}`;

    const result = await mutateAs(ctx, {
      action: "session.earnings.post",
      entityType: "TeachingSession",
      entityId: session.id,
      reason: input.reason,
      metadata: {
        rate: toStored(rate),
        commission: toStored(split.commission),
        tutorShare: toStored(split.net),
        currency,
        txnId,
      },
      run: async (tx) => {
        /**
         * Serialise against this one class. See the note above: a
         * count-then-insert race double-credits the tutor under READ
         * COMMITTED, which is Postgres' default and therefore this app's.
         */
        await tx.$queryRaw`SELECT id FROM "TeachingSession" WHERE id = ${session.id} FOR UPDATE`;

        const already = await tx.ledgerEntry.count({ where: { txnId } });
        if (already > 0) {
          throw new SessionRefused(
            "These earnings are already in the books — somebody posted them. Check /admin/finance before posting again.",
          );
        }

        const drafts: EntryDraft[] = recordOneOffSessionDelivered({
          txnId,
          sessionId: session.id,
          rate,
          commission: split.commission,
          currency,
          entryDate: now,
          note: `${session.subject} — one-off class, posted by hand`,
        });
        await tx.ledgerEntry.createMany({ data: toStoredEntries(drafts) });

        return { posted: drafts.length, txnId };
      },
    });

    revalidatePath(SESSIONS);
    revalidatePath(`${SESSIONS}/${session.id}`);
    return {
      ok: true,
      message: `Posted ${toStored(rate)} ${currency} — ${toStored(split.net)} to ${session.tutor?.displayName ?? "the tutor"}, ${toStored(split.commission)} commission. ${result.posted} ledger rows.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** The instants (as epoch ms) a holiday covers for this tutor and student. */
async function blockedInstants(
  tutorId: string,
  studentId: string | null,
  instants: readonly Date[],
  durationMinutes: number,
): Promise<Set<number>> {
  if (instants.length === 0) return new Set();
  const times = instants.map((at) => at.getTime());
  const { holidays } = await loadHolidays(
    tutorId,
    studentId ? [studentId] : [],
    new Date(Math.min(...times)),
    new Date(Math.max(...times) + durationMinutes * 60_000),
  );
  if (holidays.length === 0) return new Set();
  return new Set(
    instants
      .filter((scheduledAt) => holidaysBlockingSession({ id: "candidate", scheduledAt, durationMinutes, tutorId, studentId }, holidays).length > 0)
      .map((at) => at.getTime()),
  );
}
