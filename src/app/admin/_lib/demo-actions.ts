"use server";

import { columnReady } from "@/lib/admin/schema-ready";
import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { createDemoMeeting } from "@/lib/google-calendar";
import { dispatchEvent } from "@/lib/notifications/event";
import { findConflicts } from "@/lib/sessions/conflicts";
import { DEFAULT_TIMEZONE, inZone } from "@/lib/sessions/timezone";
import { studioPath } from "@/lib/studio/demo-booking";
import { ensureStudioRoom } from "@/lib/studio/provision";

import { AccessDeniedError, isMissingTableError, requireCapability } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { inTerritory } from "./record-scope";
import { describeConflicts, neighbouringSessions } from "./sessions";

/**
 * The demo booking lifecycle.
 *
 * The demo desk shipped as a ledger of requests with a status dropdown, which
 * records what somebody decided and nothing about what happened. These are the
 * four things that actually happen to a booked class: it moves, it is called
 * off, somebody did not turn up, or it needs a Meet link.
 *
 * A confirmed demo is also a class: a `TeachingSession` joined to it by
 * `bookingId`, which both timetables, the classroom and the tutor's clash
 * check read. A move or a cancellation written here therefore writes the class
 * too, in the same transaction. Writing only the booking leaves the old class
 * on both timetables with a working room, holding the tutor's hour.
 *
 * Every one returns `{ ok }` or `{ error }` and nothing throws, for the same
 * reason `lead-actions.ts` does it: a thrown server action reaches the browser
 * as an opaque digest, so the operator who just clicked "Cancel" would not
 * know whether the class is still on.
 */

export type DemoActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/demo-bookings";

/**
 * Statuses a booking can still be moved out of.
 *
 * A cancelled or finished demo is history. Rescheduling one would fork the
 * chain from a dead row, and marking one a no-show after it was cancelled
 * would blame a tutor for a class nobody expected them to attend.
 */
const LIVE_STATUSES: ReadonlySet<string> = new Set(["requested", "confirmed"]);

/**
 * The shortest reason worth storing.
 *
 * Three, not the audit spine's eight: real cancellation reasons are short —
 * "ill", "exam", "fees" — and a limit that rejects them teaches operators to
 * type "aaaaaaaa" instead, which is worse than a short true reason.
 */
const MIN_REASON = 3;

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The demo booking columns are not available on this environment yet — the Phase 4 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** Everything the lifecycle actions read before they write. */
const BOOKING_SELECT = {
  id: true,
  studentId: true,
  tutorId: true,
  subject: true,
  scheduledAt: true,
  status: true,
  notes: true,
  cancelReason: true,
  cancelledAt: true,
  noShowAt: true,
} as const;

/**
 * Move a demo to a new time.
 *
 * Creates a NEW booking pointing back at the old one through
 * `rescheduledFromId` and leaves the old row as `rescheduled`. A chain, not an
 * edited timestamp: an edit erases the fact that the class moved, and the
 * desk's two most common questions — "has this been moved before?" and "who
 * keeps moving it?" — are then unanswerable. Both writes are in one
 * transaction, because a chain with the old row still `confirmed` would show
 * the same class twice on the calendar.
 */
export async function rescheduleDemoAction(form: FormData): Promise<DemoActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const at = String(form.get("scheduledAt") ?? "");
    if (!id) return { ok: false, error: "Which demo?" };
    if (!(await inTerritory(ctx, "demoBooking", id))) return { ok: false, error: "That demo no longer exists." };

    const when = new Date(at);
    if (!at || Number.isNaN(when.getTime())) return { ok: false, error: "Pick a new date and time." };
    if (when.getTime() <= Date.now()) return { ok: false, error: "Pick a time in the future." };

    const before = await prisma.demoBooking.findUnique({ where: { id }, select: BOOKING_SELECT });
    if (!before) return { ok: false, error: "That demo no longer exists." };
    if (!LIVE_STATUSES.has(before.status)) {
      return {
        ok: false,
        error: "A cancelled or finished demo cannot be moved. Book a new demo instead.",
      };
    }
    if (before.scheduledAt.getTime() === when.getTime()) {
      return { ok: true, message: "Already at that time." };
    }

    // The class this demo already is, when it is one. It moves with the
    // booking, so the new time is refused where any class would be: over
    // another class the tutor or the student already has.
    const lesson = await prisma.teachingSession.findFirst({
      where: { bookingId: id, status: "scheduled" },
      select: { id: true, tutorId: true, studentId: true, subject: true, durationMinutes: true, mode: true },
    });
    if (lesson) {
      const conflicts = findConflicts(
        {
          id: lesson.id,
          scheduledAt: when,
          durationMinutes: lesson.durationMinutes,
          tutorId: lesson.tutorId,
          studentId: lesson.studentId,
        },
        await neighbouringSessions({
          tutorId: lesson.tutorId,
          studentId: lesson.studentId,
          at: when,
          durationMinutes: lesson.durationMinutes,
        }),
      );
      if (conflicts.length > 0) {
        return {
          ok: false,
          error: `That time is not free. ${describeConflicts(conflicts, DEFAULT_TIMEZONE)} Times are ${DEFAULT_TIMEZONE}.`,
        };
      }
    }

    const moved = await mutateAs(ctx, {
      action: "demo.reschedule",
      entityType: "DemoBooking",
      entityId: id,
      before,
      // Stated explicitly, because `run` returns the moved class's id, not
      // this row. The audited entity is the old booking, and the only thing
      // that happened to it is its status.
      after: { ...before, status: "rescheduled" },
      metadata: {
        from: before.scheduledAt.toISOString(),
        to: when.toISOString(),
      },
      run: async (tx) => {
        const created = await tx.demoBooking.create({
          data: {
            studentId: before.studentId,
            tutorId: before.tutorId,
            subject: before.subject,
            scheduledAt: when,
            // The new class is in whatever state the old one was: a request
            // that moves is still a request, not a confirmation nobody gave.
            status: before.status as "requested" | "confirmed",
            notes: before.notes,
            rescheduledFromId: before.id,
            // Reminder columns stay null on purpose. A new time needs a new
            // reminder, and copying the stamps forward would silence it.
          },
          select: { id: true, scheduledAt: true, status: true },
        });
        await tx.demoBooking.update({ where: { id }, data: { status: "rescheduled" }, select: { id: true } });
        if (!lesson) return { classId: null };

        // The guard is the `where`: a class moved or cancelled from a
        // timetable since it was read above is not moved again from here.
        const released = await tx.teachingSession.updateMany({
          where: { bookingId: id, status: "scheduled" },
          data: { status: "rescheduled" },
        });
        if (released.count === 0) {
          throw new Error("This demo's class changed while you were looking at it. Reload and check it before moving it again.");
        }
        // A new row pointing back at the old one, as a timetable move writes
        // it, on the NEW booking: that join is what keeps the pair one row on
        // the family's schedule.
        const replacement = await tx.teachingSession.create({
          data: {
            tutorId: lesson.tutorId,
            studentId: lesson.studentId,
            bookingId: created.id,
            subject: lesson.subject,
            scheduledAt: when,
            durationMinutes: lesson.durationMinutes,
            mode: lesson.mode,
            status: "scheduled",
            rescheduledFromId: lesson.id,
            createdById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          },
          select: { id: true },
        });
        await tx.demoBooking.update({ where: { id: created.id }, data: { meetLink: studioPath(replacement.id) } });
        // Neither of them moved it, and a Studio class sends no calendar
        // invite, so this is how both hear.
        await tx.notification.createMany({
          data: [before.studentId, before.tutorId].map((userId) => ({
            userId,
            kind: "session.rescheduled",
            title: `${before.subject} demo — moved`,
            body: `The demo is now ${inZone(when, DEFAULT_TIMEZONE).label} (${DEFAULT_TIMEZONE}). The classroom link is on your timetable.`,
            href: userId === before.tutorId ? "/tutor/schedule" : "/student/schedule",
            priority: "urgent",
            subjectType: "TeachingSession",
            subjectId: replacement.id,
          })),
        });
        return { classId: replacement.id };
      },
    });

    // After the commit and never fatal: the room is provisioned again at join.
    if (moved.classId) await ensureStudioRoom(moved.classId).catch(() => undefined);

    revalidatePath(PATH);
    return {
      ok: true,
      message: moved.classId
        ? "Moved, with its class: the new time is on both timetables with its classroom, and both sides have been told."
        : before.status === "requested"
          ? "Moved. It is still a request, and becomes a class when the tutor accepts."
          : "Moved. The new class has no Meet link yet — create one when the time is settled.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Call a demo off, with a reason.
 *
 * The reason is required and stored in its own column rather than appended to
 * the notes. "Cancellations: 41" is a number nobody can act on; "fees unpaid:
 * 22, tutor unavailable: 11" is a decision. The reason also goes to the audit
 * spine verbatim.
 */
export async function cancelDemoAction(form: FormData): Promise<DemoActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const reason = String(form.get("reason") ?? "").trim();
    if (!id) return { ok: false, error: "Which demo?" };
    if (!(await inTerritory(ctx, "demoBooking", id))) return { ok: false, error: "That demo no longer exists." };
    if (reason.length < MIN_REASON) {
      return { ok: false, error: "Say why it was cancelled — a cancellation with no reason is a number nobody can act on." };
    }

    const before = await prisma.demoBooking.findUnique({ where: { id }, select: BOOKING_SELECT });
    if (!before) return { ok: false, error: "That demo no longer exists." };
    if (before.status === "cancelled") return { ok: true, message: "Already cancelled." };
    if (!LIVE_STATUSES.has(before.status)) {
      return { ok: false, error: "That demo has already finished, so there is nothing to cancel." };
    }

    const now = new Date();
    // Probed before the transaction: a missing column would abort it whole.
    const attribute = await columnReady("TeachingSession", "cancelledBy");
    const classesCancelled = await mutateAs(ctx, {
      action: "demo.cancel",
      entityType: "DemoBooking",
      entityId: id,
      before,
      // Stated, because `run` returns the class count rather than the row.
      after: { ...before, status: "cancelled", cancelledAt: now, cancelReason: reason },
      reason,
      metadata: { scheduledAt: before.scheduledAt.toISOString() },
      run: async (tx) => {
        await tx.demoBooking.update({
          where: { id },
          data: { status: "cancelled", cancelledAt: now, cancelReason: reason },
          select: { id: true },
        });
        const classes = await tx.teachingSession.updateMany({
          where: { bookingId: id, status: "scheduled" },
          data: {
            status: "cancelled",
            cancelledAt: now,
            cancelledById: ctx.userId.startsWith("env:") ? null : ctx.userId,
            // No fee: a demo is free, and a null `cancellationFee` is the
            // schema's "none applied".
            cancellationNote: `Demo cancelled by IB Gram: ${reason}`,
            ...(attribute ? { cancelledBy: "admin" } : {}),
          },
        });
        return classes.count;
      },
    });
    // After the commit; never throws. Both ids bound the audience.
    await dispatchEvent({
      type: "demo.cancelled",
      subjectType: "DemoBooking",
      subjectId: id,
      payload: { userIds: [before.studentId, before.tutorId], scheduledAt: before.scheduledAt.toISOString() },
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message:
        classesCancelled > 0
          ? "Cancelled, with the reason recorded. Its class is off both timetables."
          : "Cancelled, with the reason recorded.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** The two ways a class that was supposed to happen ends. */
const ATTENDANCE = {
  completed: { status: "completed", action: "demo.complete", message: "Marked as held." },
  no_show: { status: "no_show", action: "demo.no_show", message: "Marked as a no-show." },
} as const;

/**
 * Say what happened at the class.
 *
 * A no-show is NOT a cancellation and the schema keeps them apart on purpose:
 * somebody chose a cancellation, and a no-show is a quality signal about a
 * tutor or a student. Folding them together is how a tutor with a 30% no-show
 * rate reads as "lots of cancellations, not their fault".
 *
 * Both outcomes need the class to have started. Marking a demo three days out
 * as a no-show is not a thing that can be true, and allowing it would let one
 * mis-click poison the signal this column exists to carry.
 */
export async function markDemoAttendanceAction(form: FormData): Promise<DemoActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const outcome = String(form.get("outcome") ?? "");
    if (!id) return { ok: false, error: "Which demo?" };
    if (!(await inTerritory(ctx, "demoBooking", id))) return { ok: false, error: "That demo no longer exists." };
    // `Object.hasOwn`, never a bare lookup: `outcome` comes off a form, and
    // `ATTENDANCE["__proto__"]` is truthy.
    if (!Object.hasOwn(ATTENDANCE, outcome)) return { ok: false, error: "Choose what happened." };
    const chosen = ATTENDANCE[outcome as keyof typeof ATTENDANCE];

    const before = await prisma.demoBooking.findUnique({ where: { id }, select: BOOKING_SELECT });
    if (!before) return { ok: false, error: "That demo no longer exists." };
    if (!LIVE_STATUSES.has(before.status)) {
      return { ok: false, error: "That demo is already closed." };
    }
    const now = new Date();
    if (before.scheduledAt.getTime() > now.getTime()) {
      return { ok: false, error: "That class has not started yet." };
    }

    await mutateAs(ctx, {
      action: chosen.action,
      entityType: "DemoBooking",
      entityId: id,
      before,
      metadata: { scheduledAt: before.scheduledAt.toISOString() },
      run: (tx) =>
        tx.demoBooking.update({
          where: { id },
          data: {
            status: chosen.status,
            // Stamped only for a no-show: `completed` needs no second column,
            // and a noShowAt on a held class would be read as one later.
            noShowAt: chosen.status === "no_show" ? now : null,
          },
        }),
    });
    if (chosen.status === "no_show") {
      await dispatchEvent({
        type: "demo.no_show",
        subjectType: "DemoBooking",
        subjectId: id,
        payload: { userIds: [before.studentId, before.tutorId], scheduledAt: before.scheduledAt.toISOString() },
      });
    }

    revalidatePath(PATH);
    return { ok: true, message: chosen.message };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Create the Google Meet link for a booking.
 *
 * Degrades, never fakes. `createDemoMeeting` returns null when the DCC_GOOGLE_*
 * credentials are absent or Google refuses, and this says so in a sentence the
 * operator can act on. The one thing it must not do is invent a URL: a
 * meetLink that stays null is honest, and a made-up link is a demo nobody can
 * join and twenty minutes of two people refreshing a dead page.
 */
export async function createMeetLinkAction(form: FormData): Promise<DemoActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which demo?" };
    if (!(await inTerritory(ctx, "demoBooking", id))) return { ok: false, error: "That demo no longer exists." };

    const booking = await prisma.demoBooking.findUnique({
      where: { id },
      // Named columns: a blanket select on either User relation carries a
      // passwordHash.
      select: {
        id: true,
        subject: true,
        scheduledAt: true,
        status: true,
        meetLink: true,
        meetEventId: true,
        student: { select: { email: true, firstName: true, lastName: true } },
        tutor: { select: { email: true, firstName: true, lastName: true } },
      },
    });
    if (!booking) return { ok: false, error: "That demo no longer exists." };
    if (booking.meetLink) {
      return {
        ok: true,
        message: booking.meetLink.startsWith("/studio/")
          ? "It has a classroom already, so it needs no Meet."
          : "It already has a Meet link.",
      };
    }
    if (!LIVE_STATUSES.has(booking.status)) {
      return { ok: false, error: "That demo is closed, so it needs no Meet link." };
    }

    const name = (person: { firstName: string | null; lastName: string | null; email: string }) =>
      [person.firstName, person.lastName].filter(Boolean).join(" ") || person.email;

    // Outside the transaction: a Google call can take seconds and holding a
    // Postgres transaction open across it is how connection slots run out.
    const meeting = await createDemoMeeting({
      summary: `IB Gram demo: ${booking.subject}`,
      description: `Demo class between ${name(booking.tutor)} (tutor) and ${name(booking.student)} (student).`,
      startsAt: booking.scheduledAt,
      durationMinutes: 45,
      attendees: [booking.student.email, booking.tutor.email],
    });

    if (!meeting) {
      return {
        ok: false,
        error:
          "Google Calendar is not configured on this environment (DCC_GOOGLE_ENABLED and DCC_GOOGLE_CREDENTIALS_JSON), so no Meet link could be created. Send a link by hand for now.",
      };
    }
    if (!meeting.meetLink) {
      // The event exists but Google had not attached a conference yet. Keeping
      // the event id means the next press can find it rather than making a
      // second calendar entry for the same class.
      //
      // Through `mutateAs` like every other write in this file. A bare
      // `prisma.update` here left the one path that creates a real calendar
      // entry — with a student and a tutor invited to it — as the only
      // unlogged mutation on the demo desk, which is precisely what the audit
      // spine exists to make impossible.
      await mutateAs(ctx, {
        action: "demo.meet_event_created",
        entityType: "DemoBooking",
        entityId: id,
        before: { meetEventId: booking.meetEventId },
        metadata: { eventId: meeting.eventId, conference: "not issued by Google yet" },
        run: (tx) =>
          tx.demoBooking.update({ where: { id }, data: { meetEventId: meeting.eventId } }),
      });
      return {
        ok: false,
        error: "The calendar event was created but Google has not issued a Meet link yet. Try again in a minute.",
      };
    }

    await mutateAs(ctx, {
      action: "demo.meet_created",
      entityType: "DemoBooking",
      entityId: id,
      before: { meetLink: null },
      metadata: { eventId: meeting.eventId },
      run: (tx) =>
        tx.demoBooking.update({
          where: { id },
          data: { meetLink: meeting.meetLink, meetEventId: meeting.eventId },
        }),
    });

    revalidatePath(PATH);
    return { ok: true, message: "Meet link created." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
