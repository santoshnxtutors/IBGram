"use server";

import { emitLowBalance } from "@/lib/automation/emit";
import { columnReady } from "@/lib/admin/schema-ready";
import { syncDemoFromSession } from "@/lib/studio/demo-booking";
import { revalidatePath } from "next/cache";

import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { recordCancellationFee, toStoredEntries } from "@/lib/money/ledger";
import { notifyUsers } from "@/lib/notify/user";
import { statusAfterDelivery } from "@/lib/packages/balance";
import { activeCancellationPolicy } from "@/lib/settings/store";
import {
  cancellationOutcome,
  CancellationPolicyError,
  formatMinor,
  minorFromAmount,
  type StudentCancellationPolicy,
} from "@/lib/student/cancellation";
import { HOMEWORK_DONE, HOMEWORK_UNDONE } from "@/lib/student/classes-loader";
import { bookedBetween, openHoursBetween } from "@/lib/student/open-hours";
import { isMissingSchema } from "@/lib/student/payments";
import { freeSlots, RESCHEDULE_DAYS } from "@/lib/student/reschedule";
import { checkBooking } from "@/lib/tutor/availability";
import { z } from "zod";

/**
 * Everything the Classes page WRITES (studentplan.md §S2).
 *
 * Three writes, and one property they all hold: **the student comes from the
 * session cookie and goes into the `where`**. An id from a form is only ever
 * the second half of a scoped lookup, so another family's class is *not found*
 * rather than found-and-refused — there is no branch that could be written
 * backwards.
 *
 * ## The fee rule, which is the whole reason this file is careful
 *
 * §S2's named spec is "the fee shown equals the fee charged". The dialog
 * quotes with `cancellationOutcome`; this file charges with
 * `cancellationOutcome`. It does **not** trust the client's clock to get
 * there: the quote arrives as a number, the server recomputes from its own
 * clock and its own copy of the policy, and a disagreement REFUSES the
 * cancellation and hands back the new figure instead of charging it. So the
 * only two outcomes are "charged exactly what the student saw" and "charged
 * nothing and asked again", and a client sending a doctored `now` cannot buy
 * itself a cheaper window.
 */

/**
 * Not exported. A `"use server"` module's exports are all treated as callable
 * endpoints, so the repo keeps this type local in every actions file and the
 * callers read it off the function's own inferred return type.
 */
type Result =
  | { ok: true; message: string }
  | { ok: false; error: string; requote?: { feeLabel: string; reason: string } };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/**
 * An integer of minor units back to an exact decimal string.
 *
 * Integer arithmetic only — the same split `formatMinor` uses. `feeMinor / 100`
 * as a float and then `toFixed(2)` would round correctly today and is still
 * the wrong habit in a file that writes to a `Decimal` column.
 */
function decimalFromMinor(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const absolute = Math.abs(minor);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

/**
 * `{ cancelledBy: "student" }` once phase14 has added the column, `{}` before.
 * Asked before the transaction: a write naming a missing column aborts the
 * whole Postgres transaction, so it cannot be caught around the one field.
 */
async function byStudent(): Promise<{ cancelledBy?: "student" }> {
  return (await columnReady("TeachingSession", "cancelledBy")) ? { cancelledBy: "student" } : {};
}

async function studentId(): Promise<string | null> {
  const user = await getStudentUser();
  return user?.id ?? null;
}

/**
 * The policy in force, with this class's own value folded into it.
 *
 * `sessionValueMinor` lives ON the policy (see `cancellation.ts`) so a caller
 * cannot quote against one value and charge against another. This is the only
 * place that builds one, which is what makes that guarantee hold here too.
 */
async function policyFor(sessionValue: string, currency: string): Promise<StudentCancellationPolicy> {
  const settings = await activeCancellationPolicy();
  return {
    freeHours: settings.freeHours,
    lateFeePercent: settings.lateFeePercent,
    sessionValueMinor: minorFromAmount(sessionValue),
    currency,
    consumesSession: settings.consumesSession,
  };
}

/* ------------------------------------------------------------------ cancel */

/**
 * "Can't make it" — cancel this class, at the fee the student was shown.
 *
 * A demo and a paid class are both handled, because a student does not think
 * of them as two kinds of thing. A demo prices at zero (it is free, and
 * `cancellation.ts` returns a waived outcome for a zero-value session), so
 * there is still exactly one function deciding what cancelling costs.
 */
export async function cancelClassAction(form: FormData): Promise<Result> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to change this class." };

  const id = text(form, "id");
  const kind = text(form, "kind");
  const quoted = Number(text(form, "quotedFeeMinor"));
  const note = text(form, "note").slice(0, 500);

  if (!id) return { ok: false, error: "That class could not be identified. Reload the page." };
  if (!Number.isSafeInteger(quoted) || quoted < 0) {
    return { ok: false, error: "That quote is unreadable. Reopen the dialog for a fresh figure." };
  }

  try {
    if (kind === "demo") return await cancelDemo(viewer, id, quoted, note);
    return await cancelSession(viewer, id, quoted, note);
  } catch (error) {
    if (error instanceof CancellationPolicyError) {
      // A misconfigured policy or an unreadable price refuses rather than
      // falling back to a default, because the fallback is what gets charged.
      return {
        ok: false,
        error: `We could not price this cancellation: ${error.message} Message the team and nothing will be charged.`,
      };
    }
    if (isMissingSchema(error)) {
      return { ok: false, error: "Classes are not switched on for this account yet." };
    }
    console.error("[student/schedule]", error);
    return { ok: false, error: "We could not cancel this class just now. Nothing has changed — please try again." };
  }
}

async function cancelDemo(
  viewer: string,
  id: string,
  quotedFeeMinor: number,
  note: string,
): Promise<Result> {
  const demo = await prisma.demoBooking.findFirst({
    where: { id, studentId: viewer },
    select: { id: true, subject: true, scheduledAt: true, status: true },
  });
  if (!demo) return { ok: false, error: "That class is not on your timetable." };
  if (demo.status !== "requested" && demo.status !== "confirmed") {
    return { ok: false, error: `This demo is already ${demo.status.replace("_", " ")}.` };
  }

  // A demo carries no price, so the outcome is waived in every window. It is
  // still computed rather than assumed: if demos ever stop being free, the
  // sentence the student reads and the fee they pay both move together.
  const outcome = cancellationOutcome({
    startsAt: demo.scheduledAt,
    now: new Date(),
    policy: await policyFor("0", "INR"),
    action: "cancel",
  });
  if (outcome.feeMinor !== quotedFeeMinor) {
    return {
      ok: false,
      error: "The fee has changed since it was quoted. Reopen the dialog.",
      requote: { feeLabel: outcome.feeLabel, reason: outcome.reason },
    };
  }

  const cancelledAt = new Date();
  const reason = note || "Cancelled by the student from their dashboard.";
  const attribution = await byStudent();
  /**
   * The booking AND its class, together. A demo is two rows now, and this
   * cancelled only the booking: the tutor's timetable kept a scheduled class
   * the student had cancelled, and the Studio room stayed open for it.
   */
  const applied = await prisma.$transaction(async (tx) => {
    const booking = await tx.demoBooking.updateMany({
      where: { id: demo.id, studentId: viewer, status: demo.status },
      data: { status: "cancelled", cancelledAt, cancelReason: reason },
    });
    if (booking.count === 0) return booking;
    await tx.teachingSession.updateMany({
      where: { bookingId: demo.id, status: "scheduled" },
      data: { status: "cancelled", cancelledAt, cancelledById: viewer, cancellationNote: reason, ...attribution },
    });
    return booking;
  });
  if (applied.count === 0) {
    return { ok: false, error: "This class changed while you were looking at it. Reload and try again." };
  }

  await event(viewer, "demo.cancelled_by_student", "DemoBooking", demo.id, {
    subject: demo.subject,
    note,
  });
  revalidatePath("/student/schedule");
  revalidatePath("/student");
  return { ok: true, message: `${demo.subject} is cancelled. Your tutor has been told.` };
}

async function cancelSession(
  viewer: string,
  id: string,
  quotedFeeMinor: number,
  note: string,
): Promise<Result> {
  const found = await prisma.teachingSession.findFirst({
    where: { id, studentId: viewer },
    select: {
      id: true,
      subject: true,
      scheduledAt: true,
      status: true,
      packageId: true,
      package: { select: { ratePerSession: true, currency: true } },
    },
  });
  if (!found) return { ok: false, error: "That class is not on your timetable." };
  if (found.status !== "scheduled") {
    return { ok: false, error: `This class is already ${found.status.replace("_", " ")}.` };
  }

  const value = found.package?.ratePerSession.toString() ?? null;
  const currency = found.package?.currency ?? "INR";
  const at = new Date();

  /**
   * A class with no package behind it has no price in our records.
   *
   * It is cancelled, and `cancellationFee` is left NULL — which the schema
   * defines as "no fee was applied" — with the reason saying so. Pricing it at
   * zero would be a guess in the student's favour and pricing it at anything
   * else would be a guess against them; both are numbers nobody agreed.
   */
  const attribution = await byStudent();

  if (value === null) {
    /**
     * The class and its demo booking, together. Written one after the other, a
     * failure between them left the class cancelled and the booking Confirmed,
     * and a retry was refused as "already cancelled" — so the reminders went
     * out for a class the family had cancelled.
     */
    const applied = await prisma.$transaction(async (tx) => {
      const session = await tx.teachingSession.updateMany({
        where: { id: found.id, studentId: viewer, status: "scheduled" },
        data: {
          status: "cancelled",
          cancelledAt: at,
          cancelledById: viewer,
          ...attribution,
          cancellationNote:
            "Cancelled by the student. This class is not drawn from a package, so no fee was priced " +
            `automatically and the team will confirm any charge in writing.${note ? ` — ${note}` : ""}`,
        },
      });
      if (session.count === 0) return session;
      await syncDemoFromSession(tx, found.id, { endedAs: "cancelled", at, reason: note || "Cancelled by the student." });
      return session;
    });
    if (applied.count === 0) {
      return { ok: false, error: "This class changed while you were looking at it. Reload and try again." };
    }
    await event(viewer, "session.cancelled_by_student", "TeachingSession", found.id, {
      subject: found.subject,
      priced: false,
      note,
    });
    revalidatePath("/student/schedule");
    revalidatePath("/student");
    return {
      ok: true,
      message: `${found.subject} is cancelled. Nothing has been charged — the team will confirm in writing if anything is owed.`,
    };
  }

  const outcome = cancellationOutcome({
    startsAt: found.scheduledAt,
    now: at,
    policy: await policyFor(value, currency),
    action: "cancel",
  });

  if (outcome.feeMinor !== quotedFeeMinor) {
    return {
      ok: false,
      error:
        `The fee has changed since it was quoted — it is ${outcome.feeLabel} now, not ` +
        `${formatMinor(quotedFeeMinor, currency)}. Nothing has been cancelled or charged.`,
      requote: { feeLabel: outcome.feeLabel, reason: outcome.reason },
    };
  }

  const fee = decimalFromMinor(outcome.feeMinor);

  // The package this cancel burned a session from, for `package.low_balance`
  // after commit. Null when nothing was consumed.
  let burnedFrom: { id: string; sessionsTotal: number; sessionsUsed: number; status: string } | null = null;

  try {
    await prisma.$transaction(async (tx) => {
      const applied = await tx.teachingSession.updateMany({
        where: { id: found.id, studentId: viewer, status: "scheduled" },
        data: {
          status: "cancelled",
          // Decimal column, exact string. Never a float.
          cancellationFee: fee,
          cancelledAt: at,
          cancelledById: viewer,
          ...attribution,
          // `note`, not `reason`: staff without money access read this, and
          // the amount is in `cancellationFee` above.
          cancellationNote: `${outcome.note}${note ? ` — ${note}` : ""}`,
        },
      });
      if (applied.count === 0) {
        // Thrown so the transaction unwinds and no ledger row survives a write
        // that did not happen.
        throw new StaleClass();
      }
      await syncDemoFromSession(tx, found.id, { endedAs: "cancelled", at, reason: note || outcome.note });

      let consumedPrepaidSession = false;
      if (outcome.consumesSession && found.packageId) {
        // Locked before it is read, so a refund taking or giving back lessons cannot move it under this decision.
        await tx.$queryRaw`SELECT id FROM "TuitionPackage" WHERE id = ${found.packageId} FOR UPDATE`;
        const pkg = await tx.tuitionPackage.findUnique({
          where: { id: found.packageId },
          select: { id: true, sessionsUsed: true, sessionsTotal: true, status: true },
        });
        if (pkg && pkg.status === "active" && pkg.sessionsUsed < pkg.sessionsTotal) {
          const burned = await tx.tuitionPackage.updateMany({
            where: { id: pkg.id, sessionsUsed: pkg.sessionsUsed, status: "active" },
            data: { sessionsUsed: pkg.sessionsUsed + 1, status: statusAfterDelivery(pkg) },
          });
          // Read from the WRITE, not the intent: which ledger account the fee
          // lands in depends on whether a prepaid session was actually burned.
          consumedPrepaidSession = burned.count > 0;
          if (consumedPrepaidSession) burnedFrom = pkg;
        }
      }

      const entries = recordCancellationFee({
        txnId: `scxl_${found.id}_${at.getTime()}`,
        sessionId: found.id,
        fee,
        fromDeferred: consumedPrepaidSession,
        sessionValue: value,
        currency,
        entryDate: at,
        note: `${found.subject} — ${outcome.reason}`,
      });
      if (entries.length > 0) {
        await tx.ledgerEntry.createMany({ data: toStoredEntries(entries) });
      }

      await tx.auditLog.create({
        data: {
          actorId: viewer,
          action: "session.cancelled_by_student",
          entityType: "TeachingSession",
          entityId: found.id,
          beforeJson: { status: "scheduled" },
          afterJson: { status: "cancelled", cancellationFee: fee },
          metadata: {
            currency,
            consumedPrepaidSession,
            window: outcome.window,
            hoursBefore: Math.round(outcome.hoursBefore * 100) / 100,
            quotedFeeMinor,
            chargedFeeMinor: outcome.feeMinor,
          },
        },
      });
    });
  } catch (error) {
    if (error instanceof StaleClass) {
      return { ok: false, error: "This class changed while you were looking at it. Reload and try again." };
    }
    throw error;
  }

  // Committed. A late cancel that used up a session can be the one that takes
  // the package to its low-balance line, so the renewal rule hears about it.
  const burned = burnedFrom as { id: string; sessionsTotal: number; sessionsUsed: number; status: string } | null;
  if (burned) {
    await emitLowBalance(
      { id: burned.id, sessionsTotal: burned.sessionsTotal, status: burned.status, subject: found.subject, studentId: viewer },
      burned.sessionsUsed,
      burned.sessionsUsed + 1,
    );
  }

  await event(viewer, "session.cancelled_by_student", "TeachingSession", found.id, {
    subject: found.subject,
    feeMinor: outcome.feeMinor,
    currency,
    window: outcome.window,
  });

  revalidatePath("/student/schedule");
  revalidatePath("/student");
  revalidatePath("/student/payments");

  return {
    ok: true,
    message: outcome.waived
      ? `${found.subject} is cancelled and nothing has been charged.`
      : `${found.subject} is cancelled. ${outcome.feeLabel} has been charged, exactly as quoted.`,
  };
}

class StaleClass extends Error {}

/* -------------------------------------------------------------- reschedule */

/**
 * "Reschedule" — ask for this class to be moved, at the quoted fee.
 *
 * It does not move the class, and it says so. This is the fallback for a
 * demo booking with no class behind it, and for a tutor with no weekly hours
 * set — otherwise `rescheduleClassAction` moves it to a real free slot. So
 * this writes the ASK — an event the notification rules
 * route to the tutor, and a work item the desk can see — and changes nothing
 * about the class, which is what the student is told.
 */
export async function requestRescheduleAction(form: FormData): Promise<Result> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to change this class." };

  const id = text(form, "id");
  const kind = text(form, "kind");
  const note = text(form, "note").slice(0, 500);
  if (!id) return { ok: false, error: "That class could not be identified. Reload the page." };

  const subject =
    kind === "demo"
      ? (
          await prisma.demoBooking.findFirst({
            where: { id, studentId: viewer },
            select: { subject: true },
          })
        )?.subject
      : (
          await prisma.teachingSession.findFirst({
            where: { id, studentId: viewer },
            select: { subject: true },
          })
        )?.subject;

  if (!subject) return { ok: false, error: "That class is not on your timetable." };

  const subjectType = kind === "demo" ? "DemoBooking" : "TeachingSession";
  const raised = await raiseRescheduleAsk({
    subjectType,
    subjectId: id,
    title: `${RESCHEDULE_TITLE}${subject}`,
    notes: note || "The student asked to move this class from their dashboard.",
  });
  if (!raised) {
    return {
      ok: true,
      message: "You have already asked to move this class. Your tutor and the IBGram team will come back to you with a new time.",
    };
  }
  await event(viewer, "session.reschedule_requested", subjectType, id, { subject, note });

  revalidatePath("/student/schedule");
  return {
    ok: true,
    message:
      "Your tutor and the IBGram team have been asked to move this class. Nothing has changed yet — you will get a new time to confirm.",
  };
}

/**
 * The free times this class can move to in the next fortnight, from the
 * tutor's real hours minus everything already booked, or `slots: null` when
 * the tutor has no weekly hours set (the sheet then falls back to asking).
 * Only for a scheduled `TeachingSession` on the viewer's own timetable.
 */
export async function loadRescheduleSlotsAction(
  id: string,
): Promise<{ ok: true; slots: string[] | null } | { ok: false; error: string }> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to change this class." };
  if (typeof id !== "string" || !id || id.length > 64) return { ok: false, error: "Reload the page and try again." };

  try {
    const found = await prisma.teachingSession.findFirst({
      where: { id, studentId: viewer, status: "scheduled" },
      select: { id: true, tutorId: true, durationMinutes: true, tutor: { select: { userId: true } } },
    });
    if (!found) return { ok: false, error: "That class is not on your timetable." };
    if (!found.tutor.userId) return { ok: true, slots: null };

    const now = new Date();
    const until = new Date(now.getTime() + (RESCHEDULE_DAYS + 1) * 86_400_000);
    const hours = await openHoursBetween(found.tutorId, viewer, now, until);
    if (hours.grid.length === 0) return { ok: true, slots: null };

    const booked = await bookedBetween(
      prisma,
      { tutorId: found.tutorId, tutorUserId: found.tutor.userId, studentId: viewer },
      { gte: new Date(now.getTime() - 86_400_000), lt: until },
    );
    const slots = freeSlots({
      hours,
      booked,
      klass: { id: found.id, durationMinutes: found.durationMinutes, tutorId: found.tutorId, studentId: viewer },
      now,
    });
    return { ok: true, slots: slots.map((at) => at.toISOString()) };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: true, slots: null };
    return { ok: false, error: "We could not read your tutor's free times. Please try again." };
  }
}

const RescheduleForm = z.object({
  id: z.string({ message: "That class could not be identified. Reload the page." }).min(1, {
    message: "That class could not be identified. Reload the page.",
  }).max(64, { message: "That class could not be identified. Reload the page." }),
  to: z.iso.datetime({ message: "Pick one of the free times." }),
  quotedFeeMinor: z.coerce
    .number({ message: "Reload the page to see the fee again." })
    .int({ message: "Reload the page to see the fee again." })
    .min(0, { message: "Reload the page to see the fee again." }),
});

/**
 * Move a class to one of the tutor's free times, at the fee the sheet showed.
 *
 * The clash is re-read with the tutor's row locked, as `bookDemo` does, so two
 * families cannot both take the hour. The class keeps its id, so its Studio
 * link still works; a demo's booking is moved with it. A late-move fee is
 * written to the class and the ledger exactly as quoted, or the move is
 * refused and re-quoted.
 */
export async function rescheduleClassAction(form: FormData): Promise<Result> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to change this class." };

  const parsed = RescheduleForm.safeParse({
    id: text(form, "id"),
    to: text(form, "to"),
    quotedFeeMinor: text(form, "quotedFeeMinor"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please try again." };
  const { id, quotedFeeMinor } = parsed.data;
  const to = new Date(parsed.data.to);
  const at = new Date();
  if (to.getTime() <= at.getTime()) return { ok: false, error: "Pick a time in the future." };

  const found = await prisma.teachingSession.findFirst({
    where: { id, studentId: viewer },
    select: {
      id: true,
      tutorId: true,
      subject: true,
      scheduledAt: true,
      durationMinutes: true,
      status: true,
      tutor: { select: { userId: true } },
      package: { select: { ratePerSession: true, currency: true } },
    },
  });
  if (!found) return { ok: false, error: "That class is not on your timetable." };
  if (found.status !== "scheduled") {
    return { ok: false, error: `This class is already ${found.status.replace("_", " ")}.` };
  }
  const tutorUserId = found.tutor.userId;
  if (!tutorUserId) return { ok: false, error: "Your tutor's calendar is not set up yet. Ask to move it instead." };

  const value = found.package?.ratePerSession.toString() ?? null;
  const currency = found.package?.currency ?? "INR";
  const outcome =
    value === null
      ? null
      : cancellationOutcome({
          startsAt: found.scheduledAt,
          now: at,
          policy: await policyFor(value, currency),
          action: "reschedule",
        });
  const feeMinor = outcome?.feeMinor ?? 0;
  if (feeMinor !== quotedFeeMinor) {
    return {
      ok: false,
      error:
        `The fee has changed since it was quoted — it is ${outcome?.feeLabel ?? formatMinor(0, currency)} now, not ` +
        `${formatMinor(quotedFeeMinor, currency)}. Nothing has been moved or charged.`,
      ...(outcome ? { requote: { feeLabel: outcome.feeLabel, reason: outcome.reason } } : {}),
    };
  }
  const fee = feeMinor > 0 ? decimalFromMinor(feeMinor) : null;

  const hours = await openHoursBetween(
    found.tutorId,
    viewer,
    new Date(to.getTime() - 86_400_000),
    new Date(to.getTime() + 86_400_000),
  );
  if (hours.grid.length === 0) {
    return { ok: false, error: "Your tutor has not set their weekly hours. Ask to move it instead." };
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Tutor" WHERE id = ${found.tutorId} FOR UPDATE`;
      const booked = await bookedBetween(
        tx,
        { tutorId: found.tutorId, tutorUserId, studentId: viewer },
        { gte: new Date(to.getTime() - 43_200_000), lt: new Date(to.getTime() + 43_200_000) },
      );
      const verdict = checkBooking(
        { id: found.id, scheduledAt: to, durationMinutes: found.durationMinutes, tutorId: found.tutorId, studentId: viewer },
        hours,
        { booked: booked.filter((row) => row.id !== found.id) },
      );
      if (!verdict.ok) throw new SlotTaken();

      const moved = await tx.teachingSession.updateMany({
        where: { id: found.id, studentId: viewer, status: "scheduled", scheduledAt: found.scheduledAt },
        data: {
          scheduledAt: to,
          ...(fee ? { cancellationFee: fee, cancellationNote: `Moved late. ${outcome?.note ?? ""}`.trim() } : {}),
        },
      });
      if (moved.count === 0) throw new StaleClass();
      await syncDemoFromSession(tx, found.id, { movedTo: to });

      if (fee && value !== null) {
        const entries = recordCancellationFee({
          txnId: `sresch_${found.id}_${at.getTime()}`,
          sessionId: found.id,
          fee,
          fromDeferred: false,
          sessionValue: value,
          currency,
          entryDate: at,
          note: `${found.subject} — moved late`,
        });
        if (entries.length > 0) await tx.ledgerEntry.createMany({ data: toStoredEntries(entries) });
      }

      await tx.auditLog.create({
        data: {
          actorId: viewer,
          action: "session.rescheduled_by_student",
          entityType: "TeachingSession",
          entityId: found.id,
          beforeJson: { scheduledAt: found.scheduledAt.toISOString() },
          afterJson: { scheduledAt: to.toISOString(), cancellationFee: fee },
          metadata: { currency, quotedFeeMinor, chargedFeeMinor: feeMinor },
        },
      });
    });
  } catch (error) {
    if (error instanceof SlotTaken) {
      return { ok: false, error: "That time has just been taken or is no longer free. Pick another." };
    }
    if (error instanceof StaleClass) {
      return { ok: false, error: "This class changed while you were looking at it. Reload and try again." };
    }
    console.error("[student/schedule]", error);
    return { ok: false, error: "We could not move this class just now. Nothing has changed — please try again." };
  }

  await event(viewer, "session.rescheduled", "TeachingSession", found.id, {
    subject: found.subject,
    tutorUserId,
    from: found.scheduledAt.toISOString(),
    to: to.toISOString(),
    feeMinor,
    currency,
  });

  // In-app, after the commit; never throws, so it cannot undo the move. Keyed
  // to the new time, so a second move of the same class is announced too.
  await notifyUsers(
    {
      kind: "session.rescheduled",
      title: `${found.subject} — moved by the student`,
      body: `Now at ${to.toISOString().slice(0, 16).replace("T", " ")} UTC. It is on your schedule.`,
      href: "/tutor/schedule",
      priority: "urgent",
      subjectType: "TeachingSession",
      subjectId: `${found.id}@${to.toISOString()}`,
    },
    [tutorUserId],
  );

  revalidatePath("/student/schedule");
  revalidatePath("/student");
  if (fee) revalidatePath("/student/payments");
  return {
    ok: true,
    message: fee
      ? `${found.subject} is moved. ${outcome?.feeLabel} has been charged, exactly as quoted. Your tutor has been told.`
      : `${found.subject} is moved and nothing has been charged. Your tutor has been told.`,
  };
}

class SlotTaken extends Error {}

/* ------------------------------------------------------------- tell IBGram */

/**
 * "Tell IBGram" — the second half of the §S2 "your tutor hasn't joined" state.
 *
 * A row in the operations queue, unassigned, so it lands in the open list
 * rather than depending on this code knowing who is on shift. §S2 asks for an
 * escalation here and this is the smallest thing that is actually one: a
 * notification to nobody in particular would be seen by nobody in particular.
 */
export async function reportNobodyJoinedAction(form: FormData): Promise<Result> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to report this." };

  const id = text(form, "id");
  const subject = text(form, "subject").slice(0, 120) || "a class";
  if (!id) return { ok: false, error: "That class could not be identified. Reload the page." };

  const owned =
    (await prisma.teachingSession.count({ where: { id, studentId: viewer } })) > 0 ||
    (await prisma.demoBooking.count({ where: { id, studentId: viewer } })) > 0;
  if (!owned) return { ok: false, error: "That class is not on your timetable." };

  await event(viewer, "session.tutor_absent_reported", "TeachingSession", id, { subject });
  // One open row per class: a second press, a second tab, or the scheduler's
  // own five-minute escalation already put it in the queue.
  const already = await prisma.workItem
    .count({ where: { type: "problem", subjectType: "TeachingSession", subjectId: id, status: "open" } })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return 0;
      throw error;
    });
  if (already === 0) {
    await raiseWorkItem({
      type: "problem",
      title: `Nobody joined — ${subject}`,
      notes: "The student reported that the class started and the tutor had not joined.",
      subjectType: "TeachingSession",
      subjectId: id,
      // An empty classroom is happening NOW, so it outranks the queue.
      priority: 1,
    });
  }

  return {
    ok: true,
    message: "Reported. The IBGram team is looking at it now — keep this page open.",
  };
}

/* ---------------------------------------------------------------- homework */

/**
 * *Mark done*, and undo.
 *
 * Written as an `EventLog` row against the note, not a column. `Homework`
 * rows now exist for homework a tutor chose to track, but most homework is
 * still the free text on `LessonNote`, and this works for both. It is
 * append-only, so a student changing their mind leaves both facts behind
 * instead of overwriting one, and `NotificationRule` matches on
 * `EventLog.type`, which is how the tutor hears about it without this file
 * knowing who they are.
 *
 * The page reads the LATEST event per note, so done/undone is a toggle.
 */
export async function setHomeworkDoneAction(form: FormData): Promise<Result> {
  const viewer = await studentId();
  if (!viewer) return { ok: false, error: "Sign in again to update your homework." };

  const noteId = text(form, "lessonNoteId");
  const done = text(form, "done") === "true";
  if (!noteId) return { ok: false, error: "That homework could not be identified. Reload the page." };

  try {
    /**
     * Scoped through the session, not by the note id alone.
     *
     * `sharedWithParent` is in the `where` as well: a note the tutor has not
     * shared is not visible to this student, so they cannot mark its homework
     * done and cannot discover that it exists by trying.
     */
    const note = await prisma.lessonNote.findFirst({
      where: { id: noteId, sharedWithParent: true, session: { studentId: viewer } },
      select: { id: true, session: { select: { id: true, subject: true, tutor: { select: { userId: true } } } } },
    });
    if (!note) return { ok: false, error: "That homework is not on your account." };

    await prisma.eventLog.create({
      data: {
        type: done ? HOMEWORK_DONE : HOMEWORK_UNDONE,
        actorType: "user",
        actorId: viewer,
        subjectType: "LessonNote",
        subjectId: note.id,
        payload: { sessionId: note.session.id, subject: note.session.subject },
      },
    });

    // No starter rule matches `homework.done`, so the tutor is told directly.
    // Deduped per note by notifyUsers; never fails the student's tick.
    if (done) {
      await notifyUsers(
        {
          kind: "homework.done",
          title: `${note.session.subject} — homework marked done`,
          body: "Your student marked this lesson's homework as done.",
          href: "/tutor/schedule",
          priority: "normal",
          subjectType: "LessonNote",
          subjectId: note.id,
        },
        [note.session.tutor?.userId],
      ).catch(() => null);
    }

    revalidatePath("/student/schedule");
    return {
      ok: true,
      message: done ? "Marked done. Your tutor can see it." : "Marked as still to do.",
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, error: "Homework is not switched on for this account yet." };
    }
    console.error("[student/schedule]", error);
    return { ok: false, error: "We could not update your homework just now. Please try again." };
  }
}

/* ----------------------------------------------------------------- plumbing */

/**
 * One `EventLog` row, and a missing table never fails the thing it describes.
 *
 * The event is how other people hear about what just happened; it is not the
 * fact itself. A cancellation that succeeded and then threw while writing its
 * own announcement would tell the student their class was not cancelled when
 * it was — which is the worse of the two failures by a distance.
 */
async function event(
  actorId: string,
  type: string,
  subjectType: string,
  subjectId: string,
  // Narrow on purpose: Prisma's `Json` column takes JSON, and a `Record<string,
  // unknown>` would let a `Date` or a `Decimal` through to be stringified
  // however the driver felt like.
  payload: Record<string, string | number | boolean | null>,
): Promise<void> {
  try {
    await prisma.eventLog.create({
      data: { type, actorType: "user", actorId, subjectType, subjectId, payload: { ...payload } },
    });
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }
}

const RESCHEDULE_TITLE = "Reschedule asked for — ";

/**
 * One open reschedule ask per class. The check and the insert run under an
 * advisory lock on the class id, so a double press or two tabs make one work
 * item, not two. False when one is already open (`open` or `blocked`).
 */
async function raiseRescheduleAsk(input: {
  subjectType: string;
  subjectId: string;
  title: string;
  notes: string;
}): Promise<boolean> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`reschedule:${input.subjectId}`}))`;
      const open = await tx.workItem.findFirst({
        where: {
          type: "followup",
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          status: { in: ["open", "blocked"] },
          title: { startsWith: RESCHEDULE_TITLE },
        },
        select: { id: true },
      });
      if (open) return false;
      await tx.workItem.create({
        data: {
          type: "followup",
          title: input.title,
          notes: input.notes,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          priority: 2,
          status: "open",
        },
      });
      return true;
    });
  } catch (error) {
    if (isMissingSchema(error)) return true;
    throw error;
  }
}

async function raiseWorkItem(input: {
  type: string;
  title: string;
  notes: string;
  subjectType: string;
  subjectId: string;
  priority: number;
}): Promise<void> {
  try {
    await prisma.workItem.create({
      data: {
        type: input.type,
        title: input.title,
        notes: input.notes,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        priority: input.priority,
        status: "open",
      },
    });
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }
}
