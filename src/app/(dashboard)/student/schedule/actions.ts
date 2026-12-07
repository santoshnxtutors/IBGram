"use server";

import { syncDemoFromSession } from "@/lib/studio/demo-booking";
import { revalidatePath } from "next/cache";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { recordCancellationFee, toStoredEntries } from "@/lib/money/ledger";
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
import { isMissingSchema } from "@/lib/student/payments";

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

async function studentId(): Promise<string | null> {
  const user = await getServerUser();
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
    throw error;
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
      data: { status: "cancelled", cancelledAt, cancelledById: viewer, cancellationNote: reason },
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
          cancellationNote: `${outcome.reason}${note ? ` — ${note}` : ""}`,
        },
      });
      if (applied.count === 0) {
        // Thrown so the transaction unwinds and no ledger row survives a write
        // that did not happen.
        throw new StaleClass();
      }
      await syncDemoFromSession(tx, found.id, { endedAs: "cancelled", at, reason: note || outcome.reason });

      let consumedPrepaidSession = false;
      if (outcome.consumesSession && found.packageId) {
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
 * It does not move the class, and it says so. Picking a new time needs the
 * tutor's real availability, which is Phase S3's work; until then a student
 * choosing a slot the tutor cannot teach is a worse outcome than a request
 * somebody answers. So this writes the ASK — an event the notification rules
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

  await event(viewer, "session.reschedule_requested", kind === "demo" ? "DemoBooking" : "TeachingSession", id, {
    subject,
    note,
  });
  await raiseWorkItem({
    type: "followup",
    title: `Reschedule asked for — ${subject}`,
    notes: note || "The student asked to move this class from their dashboard.",
    subjectType: kind === "demo" ? "DemoBooking" : "TeachingSession",
    subjectId: id,
    priority: 2,
  });

  revalidatePath("/student/schedule");
  return {
    ok: true,
    message:
      "Your tutor and the IBGram team have been asked to move this class. Nothing has changed yet — you will get a new time to confirm.",
  };
}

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
  await raiseWorkItem({
    type: "problem",
    title: `Nobody joined — ${subject}`,
    notes: "The student reported from their dashboard that the class started and the tutor had not joined.",
    subjectType: "TeachingSession",
    subjectId: id,
    // An empty classroom is happening NOW, so it outranks the queue.
    priority: 1,
  });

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
      select: { id: true, session: { select: { id: true, subject: true } } },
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

    revalidatePath("/student/schedule");
    return {
      ok: true,
      message: done ? "Marked done. Your tutor can see it." : "Marked as still to do.",
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, error: "Homework is not switched on for this account yet." };
    }
    throw error;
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
