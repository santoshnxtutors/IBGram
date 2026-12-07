"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import {
  describeHoliday,
  holidayKey,
  holidayProblem,
  holidayWindows,
  isHolidayScope,
  sessionsInHoliday,
  type Holiday,
} from "@/lib/sessions/holidays";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import type { SessionActionResult } from "./sessions-shared";

/**
 * Declaring and lifting holidays.
 *
 * Its own file rather than a third surface bolted onto `session-actions.ts`,
 * which is already the longest module in `_lib` and is being edited elsewhere.
 *
 * `"use server"` means this file may export async functions and NOTHING else —
 * no schema, no constant, no type-as-value. The zod schema below is a module
 * local for that reason; `page-exports.test.ts` fails the build otherwise, and
 * the real failure it is standing in for arrives twenty minutes into
 * `next build` naming only the route.
 *
 * ## What happens to a class already booked inside a new holiday
 *
 * It is NOT cancelled. Cancelling runs the fee policy in
 * `@/lib/sessions/cancellation` — which decides whether a family is charged,
 * whether a prepaid session is burned and what is posted to the ledger. Those
 * are money consequences, and they belong to a human with a written reason,
 * not to a side effect of saving a date.
 *
 * Nor is the holiday refused, because the closure is a real fact and refusing
 * to record it does not make the office open. So: the holiday saves, the
 * clashing classes are counted in the confirmation and recorded on the audit
 * row, and `/admin/timetable` carries a standing panel listing each one with a
 * link, so an operator cancels or reschedules them on their own terms. The
 * panel rather than only the message, because a class can also be booked into
 * an existing holiday afterwards — by somebody who did not look.
 *
 * Both actions take `requireConfirmed`, so both carry a reason of at least
 * eight characters onto the audit row. "Who closed us on the 26th, and why" is
 * a question somebody asks later, and a holiday that silently marks a week of
 * paid-for lessons unavailable is consequential enough to answer it.
 */

const HOLIDAYS = "/admin/timetable";

/** A refusal raised INSIDE a transaction, to roll it back. */
class HolidayRefused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof HolidayRefused) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "Holidays are not available on this environment yet — database/migrations/phase8/004-holidays.sql has not been run.";
  }
  // Prisma's unique-constraint code, matched by CODE and never by message text.
  // The only unique index on the table is the natural key, so this can mean
  // exactly one thing.
  if ((caught as { code?: unknown } | null)?.code === "P2002") {
    return "That holiday is already recorded — same scope, same dates, same hours. Nothing to add.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * The bundled zod answers "Invalid input" for any rule without its own message,
 * which tells an operator nothing. Every rule here carries one — and the
 * SEMANTIC rules (which scope needs which id, what a valid date range is, what
 * a half-day means) live in `holidayProblem`, so the form, this action and the
 * tests all read one source rather than three that can drift.
 */
const holidaySchema = z.object({
  scope: z
    .string({ message: "Say whose holiday this is." })
    .trim()
    .refine(isHolidayScope, "Say whose holiday this is: IB Gram's, a tutor's, or a family's."),
  tutorId: z.string({ message: "A tutor must be an id." }).trim(),
  studentId: z.string({ message: "A student must be an id." }).trim(),
  name: z
    .string({ message: "Give the holiday a name." })
    .trim()
    .min(2, "Give the holiday a name of at least 2 characters.")
    .max(120, "Keep the name under 120 characters."),
  startDate: z
    .string({ message: "Pick the first day." })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Give the first day as YYYY-MM-DD."),
  endDate: z
    .string({ message: "Pick the last day." })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Give the last day as YYYY-MM-DD."),
  timezone: z
    .string({ message: "Which timezone are those dates in?" })
    .trim()
    .min(1, "Which timezone are those dates in? A date means a different 24 hours in each one."),
  startTime: z.string({ message: "A time must be text." }).trim(),
  endTime: z.string({ message: "A time must be text." }).trim(),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit row."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/**
 * Declare a holiday.
 *
 * The create is a plain `create` and the idempotency guard is the DATABASE's:
 * `TeachingHoliday.key` is unique and `holidayKey` builds it with the nulls
 * collapsed, so two concurrent submits of the same closure produce one row and
 * the loser gets P2002. A count-then-insert `if` would let both through —
 * Postgres defaults to READ COMMITTED, so neither transaction sees the other's
 * uncommitted row.
 */
export async function saveHolidayAction(form: FormData): Promise<SessionActionResult> {
  const parsed = holidaySchema.safeParse({
    scope: form.get("scope") ?? "",
    tutorId: form.get("tutorId") ?? "",
    studentId: form.get("studentId") ?? "",
    name: form.get("name") ?? "",
    startDate: form.get("startDate") ?? "",
    endDate: form.get("endDate") ?? "",
    timezone: form.get("timezone") ?? "",
    startTime: form.get("startTime") ?? "",
    endTime: form.get("endTime") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  /**
   * A platform closure names nobody, whatever the form happened to carry.
   *
   * The scope `<select>` and the tutor `<select>` are independent controls, so
   * picking a tutor and then switching to "IB Gram closed" leaves a stale
   * tutor id in the payload. `holidayProblem` would refuse that row — correctly,
   * since a platform row with a tutor id reads two different ways — but
   * refusing it here is an error message about a field the operator is no
   * longer looking at. Clearing it is what they meant.
   */
  const holiday: Holiday = {
    id: "new",
    scope: input.scope as Holiday["scope"],
    tutorId: input.scope === "tutor" ? input.tutorId : null,
    studentId: input.scope === "student" ? input.studentId : null,
    name: input.name,
    startDate: input.startDate,
    endDate: input.endDate,
    timezone: input.timezone,
    startTime: input.startTime || null,
    endTime: input.endTime || null,
    isActive: true,
  };

  const problem = holidayProblem(holiday);
  if (problem) return { ok: false, error: problem };

  const windows = holidayWindows(holiday);
  if (windows.length === 0) {
    return {
      ok: false,
      error: "Those dates do not resolve to any real hours in that timezone. Check the dates and the zone.",
    };
  }

  try {
    const ctx = await requireConfirmed("sessions.manage", input.reason);

    /**
     * The classes this closure would sit on top of.
     *
     * Fetched for the holiday's own span, narrowed by scope — a tutor's leave
     * only ever clashes with that tutor's classes — and then filtered by
     * `sessionsInHoliday`, which reads the same windows the calendar will.
     * Bounded with `take`, because a platform closure over a term legitimately
     * covers more classes than anybody will read in a message; the count is
     * what the operator needs here and the full list is on the page.
     */
    const span = {
      gte: windows[0]!.start,
      lt: windows.at(-1)!.end,
    };
    const booked = await prisma.teachingSession.findMany({
      where: {
        scheduledAt: span,
        status: { in: ["scheduled", "completed", "no_show"] },
        ...(holiday.scope === "tutor" ? { tutorId: holiday.tutorId! } : {}),
        ...(holiday.scope === "student" ? { studentId: holiday.studentId! } : {}),
      },
      orderBy: [{ scheduledAt: "asc" }],
      take: 201,
      select: {
        id: true,
        scheduledAt: true,
        durationMinutes: true,
        status: true,
        tutorId: true,
        studentId: true,
      },
    });
    const clashes = sessionsInHoliday(holiday, booked);
    // `take` hit its ceiling, so the real figure is at least this. Said as
    // "12+" rather than "12", because a number that is quietly a floor is worse
    // than an honest approximation.
    const moreThanFetched = booked.length === 201;
    const howMany = `${clashes.length}${moreThanFetched ? "+" : ""}`;

    await mutateAs(ctx, {
      action: "timetable.holiday_create",
      entityType: "TeachingHoliday",
      reason: input.reason,
      after: {
        scope: holiday.scope,
        name: holiday.name,
        startDate: holiday.startDate,
        endDate: holiday.endDate,
        timezone: holiday.timezone,
      },
      metadata: {
        tutorId: holiday.tutorId,
        studentId: holiday.studentId,
        startTime: holiday.startTime,
        endTime: holiday.endTime,
        blocksFrom: windows[0]!.start.toISOString(),
        blocksUntil: windows.at(-1)!.end.toISOString(),
        // The classes that were already booked inside it, recorded at the
        // moment it was declared. Nothing was done to them on purpose, so the
        // audit row has to say which ones they were.
        clashingSessionIds: clashes.map((session) => session.id),
        clashCount: clashes.length,
      },
      run: async (tx) =>
        tx.teachingHoliday.create({
          data: {
            scope: holiday.scope,
            tutorId: holiday.tutorId,
            studentId: holiday.studentId,
            name: holiday.name,
            startDate: holiday.startDate,
            endDate: holiday.endDate,
            timezone: holiday.timezone,
            startTime: holiday.startTime,
            endTime: holiday.endTime,
            key: holidayKey(holiday),
            isActive: true,
            note: input.reason,
            createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          },
          select: { id: true },
        }),
    });

    revalidatePath(HOLIDAYS);

    if (clashes.length === 0) {
      return { ok: true, message: `Saved. ${describeHoliday(holiday)}` };
    }
    return {
      ok: true,
      message:
        `Saved, and ${clashes.length === 201 ? "200+" : clashes.length} class${clashes.length === 1 ? " is" : "es are"} already booked inside it. ` +
        "Nothing was cancelled — cancelling charges a fee and may burn a prepaid session, so each one needs a decision. " +
        'They are listed under "Booked inside a holiday" below.',
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Lift a holiday.
 *
 * Deactivated and kept, never deleted — the same rule as retiring an
 * availability slot. A deleted holiday erases why a week of classes was moved,
 * and that is the one question anybody asks about a holiday after the fact.
 *
 * The guard is the `where`, not an `if` above it: two operators lifting the
 * same holiday at once would both pass a status check in application code,
 * while only one matches a `where` evaluated under the row lock — and the
 * loser's whole transaction, audit row included, unwinds.
 */
export async function liftHolidayAction(form: FormData): Promise<SessionActionResult> {
  const parsed = z
    .object({
      holidayId: z.string({ message: "Which holiday?" }).trim().min(1, "Which holiday?"),
      reason: z
        .string({ message: "A reason is required." })
        .trim()
        .min(8, "Say why in at least 8 characters — it goes on the audit row."),
    })
    .safeParse({ holidayId: form.get("holidayId") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("sessions.manage", input.reason);

    await mutateAs(ctx, {
      action: "timetable.holiday_lift",
      entityType: "TeachingHoliday",
      entityId: input.holidayId,
      reason: input.reason,
      before: { isActive: true },
      after: { isActive: false },
      run: async (tx) => {
        const applied = await tx.teachingHoliday.updateMany({
          where: { id: input.holidayId, isActive: true },
          data: { isActive: false },
        });
        if (applied.count === 0) {
          throw new HolidayRefused("That holiday has already been lifted.");
        }
        return { id: input.holidayId };
      },
    });

    revalidatePath(HOLIDAYS);
    return {
      ok: true,
      message: "Holiday lifted. Classes booked in it are untouched — they were never cancelled.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
