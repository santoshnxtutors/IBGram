"use server";

/**
 * T2 work supply — every write the four surfaces make.
 *
 * A `"use server"` file may export ONLY async functions. The result type lives
 * in `./t2-rules`, the loaders in `./t2-data`.
 *
 * House rules, all of them load-bearing:
 *
 * - **Nothing throws.** Every action returns `{ ok }` or `{ error }`. A thrown
 *   server action reaches the browser as an opaque digest.
 * - **The tutor is resolved from the session, never from the form.** Every id
 *   that arrives in a FormData is checked against the signed-in tutor before
 *   it is used, and a row belonging to somebody else is reported as missing,
 *   not as forbidden — the two answers must be indistinguishable or the form
 *   becomes a way to enumerate other tutors' work.
 * - **The rules are not reimplemented here.** `draftProblem`,
 *   `canSendProposal` and `canTransition` come from
 *   `@/lib/tutor/proposal-state`; availability comes from
 *   `@/lib/tutor/availability`, which sits on the tested session modules.
 */

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";

import { columnReady } from "@/lib/admin/schema-ready";
import { dispatchEvent } from "@/lib/notifications/event";
import { prisma } from "@/lib/db";
import { backendUrl } from "@/lib/backend-proxy";
import {
  describeHoliday,
  holidaysBlockingSession,
  isHolidayScope,
  type Holiday,
} from "@/lib/sessions/holidays";
import { inZone, safeZone } from "@/lib/sessions/timezone";
import { announceDemo, attachDemoSession, DEMO_MINUTES } from "@/lib/studio/demo-booking";
import { coveredByAvailability, exceptionFromRow, type AvailabilityException } from "@/lib/tutor/availability";
import { applyTransition, canSendProposal, draftProblem } from "@/lib/tutor/proposal-state";

import { applicationFrom, demoAnswerProblem, missingSchema, type T2Result } from "./t2-rules";
import { myProposals, requestInMyFeed, tutorContext, type TutorContext } from "./t2-data";

const WORK_PATHS = ["/tutor/work", "/tutor/requests", "/tutor/proposals", "/tutor/jobs", "/tutor"];

async function refresh(): Promise<void> {
  for (const path of WORK_PATHS) revalidatePath(path);
}

/**
 * The one sentence a tutor sees when a T2 table is not there yet.
 *
 * Returned instead of a 500 for the same reason `<NotMigrated/>` exists: the
 * feature is switched off on this environment, which is a fact, not a fault.
 */
function notMigrated(what: string): T2Result {
  return {
    ok: false,
    error: `${what} is not switched on here yet — the database migration for it has not run.`,
  };
}

/** A sentence written for the tutor. Anything else thrown is not shown to them. */
class Refused extends Error {}

function describe(error: unknown): T2Result {
  if (missingSchema(error)) return notMigrated("This section");
  if (error instanceof Refused) return { ok: false, error: error.message };
  // Never a raw driver message: it names tables, columns and values.
  console.error("[tutor t2]", error);
  return { ok: false, error: "Something went wrong and nothing was saved. Try again in a minute." };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Duty — "taking new students" / "full"
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Stop (or restart) the flow of new requests.
 *
 * This is NOT `Tutor.status = paused` and NOT the hidden flag. A tutor who had
 * to pause themselves to stop new requests would vanish from search for the
 * fortnight their timetable is full and come back with their ranking
 * rebuilding from nothing. Duty is its own column for that reason, and the
 * copy on the control says exactly what it does and does not affect.
 */
export async function setDutyAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to change this." };

  const accepting = String(form.get("accepting") ?? "") === "true";

  try {
    const changed = await prisma.$executeRaw`
      UPDATE "Tutor" SET "acceptingStudents" = ${accepting} WHERE "id" = ${ctx.tutorId}
    `;
    if (changed === 0) return { ok: false, error: "Your tutor profile could not be found." };
  } catch (error) {
    if (missingSchema(error)) return notMigrated("Duty");
    return describe(error);
  }

  await refresh();
  return {
    ok: true,
    message: accepting
      ? "You are taking new students again. Matching requests will start reaching you."
      : "Marked full. New requests go to other tutors; your current students are unaffected.",
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Send a proposal
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Pitch for one request: a few sentences, a rate, and two or three times.
 *
 * The times are checked against the tutor's real weekly availability, not just
 * against the clock. Offering a family a slot the tutor does not actually work
 * is how a booked class becomes a cancelled one, and the tutor pays for that
 * twice — once in the lost class and once in the reliability measure.
 *
 * The rate is carried as a string the whole way and handed to Postgres as a
 * `Decimal(12,2)` cast. Nothing here parses it: this figure ends up on an
 * invoice, and a rate that arrives as a float arrives already wrong.
 */
export async function sendProposalAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to send a proposal." };
  if (!ctx.verified) {
    return { ok: false, error: "Finish your verification before pitching — families only see verified tutors." };
  }

  const requestId = String(form.get("requestId") ?? "").trim();
  if (!requestId) return { ok: false, error: "Which request?" };

  const slots = form
    .getAll("slot")
    .map((value) => String(value).trim())
    .filter(Boolean)
    .map((value) => new Date(value));

  const draft = {
    pitch: String(form.get("pitch") ?? ""),
    rate: String(form.get("rate") ?? "").trim() || null,
    slots,
  };

  // The shape rules first — they are the ones the tutor can fix in the box
  // they are already looking at.
  const problem = draftProblem(draft);
  if (problem) return { ok: false, error: problem };

  const unavailable = await slotsOutsideAvailability(ctx, slots);
  if (unavailable) return { ok: false, error: unavailable };

  try {
    const mine = await myProposals(ctx.tutorId);
    if (mine.state === "not-migrated") return notMigrated("Proposals");

    // The feed's own matcher, on this one request: a paused, unapproved or full
    // profile, or a subject the tutor does not teach, is refused here too.
    const feed = await requestInMyFeed(ctx, requestId);
    if (feed.state === "not-migrated") return notMigrated("Proposals");
    if (feed.verdict.blockedBy) return { ok: false, error: feed.verdict.emptyReason ?? "You cannot pitch right now." };
    if (!feed.verdict.requests.some((request) => request.id === requestId)) {
      return { ok: false, error: "That request has been closed or matched already, or it no longer matches your profile." };
    }

    // The one-per-request rule, from the module that owns it. The partial
    // unique index in the migration states the same rule where two concurrent
    // submits cannot race past it.
    const allowed = canSendProposal({ tutorId: ctx.tutorId, requestId, existing: mine.proposals });
    if (!allowed.ok) return { ok: false, error: allowed.reason };

    /**
     * The id is generated here rather than by `gen_random_uuid()` so the
     * statement does not depend on which Postgres major this environment is
     * on, and `slots` is built with `Prisma.join` inside an explicit
     * `ARRAY[...]` rather than handed over as a bare JS array — the cast is
     * then written in the SQL instead of inferred from a driver's guess about
     * what a `Date[]` parameter means. `draftProblem` has already guaranteed
     * two or three slots, so the ARRAY is never empty.
     */
    await prisma.$executeRaw`
      INSERT INTO "TutorProposal"
        ("id", "requestId", "tutorId", "pitch", "rate", "currency", "slots", "state", "sentAt", "createdAt", "updatedAt")
      VALUES
        (${randomUUID()}, ${requestId}, ${ctx.tutorId}, ${draft.pitch.trim()},
         ${draft.rate}::decimal(12,2), 'INR',
         ARRAY[${Prisma.join(slots.map((slot) => slot.toISOString()))}]::timestamp(3)[],
         'sent', now(), now(), now())
    `;
  } catch (error) {
    return describe(error);
  }

  await refresh();
  return { ok: true, message: "Sent. You will see it move to viewed or replied on your proposals screen." };
}

/**
 * Are all the offered times inside the tutor's declared availability?
 *
 * Returns a sentence naming the first one that is not, or null. The weekly
 * grid is `TutorAvailability` as stored, the one-day changes are
 * `TutorAvailabilityException` and the closures are `TeachingHoliday`;
 * `coveredByAvailability` does the zone and boundary arithmetic, which is the
 * tested code in `src/lib/sessions/*` and must not be re-derived here.
 *
 * The holidays are not decoration. `windowsOn` subtracts them from every
 * window, so an input without them does not mean "holidays are ignored" — it
 * means a closed day arrives at the arithmetic as fully open, and the tutor is
 * invited to offer a demo on a day their own timetable shows as shut. The
 * timetable loader (`t3-data.ts`) scopes the same read the same way.
 */
async function slotsOutsideAvailability(ctx: TutorContext, slots: Date[]): Promise<string | null> {
  const grid = await prisma.tutorAvailability.findMany({
    where: { tutorId: ctx.tutorId, isActive: true },
    select: {
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      timezone: true,
      isActive: true,
      effectiveFrom: true,
      effectiveTo: true,
    },
  });

  // No grid at all is not "everything is free" — it is a tutor who has not set
  // their hours. Saying so is more use than silently accepting a time they may
  // not work and will have to cancel.
  if (grid.length === 0) {
    return "Set your weekly availability first, so the times you offer are times you actually work.";
  }

  const zone = safeZone(grid[0]?.timezone);
  const [holidays, exceptions] = await Promise.all([
    tutorHolidays(ctx.tutorId, slots, zone),
    tutorExceptions(ctx.tutorId, slots, zone),
  ]);
  const input = { tutorId: ctx.tutorId, timezone: zone, grid, exceptions, holidays };

  for (const slot of slots) {
    // `tutorId` so the holiday scoping in `holidayCuts` and in
    // `holidaysBlockingSession` both resolve this tutor's own leave. Nothing in
    // `coveredByAvailability` reads it.
    const candidate = {
      id: "proposed",
      scheduledAt: slot,
      durationMinutes: DEMO_MINUTES,
      tutorId: ctx.tutorId,
    };
    if (coveredByAvailability(candidate, input)) continue;

    const when = slot.toLocaleString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });

    // Which refusal it is decides which screen fixes it, so the sentence has to
    // tell them apart: "widen the grid" sends a tutor to edit hours that were
    // never the problem when the real answer is on their holiday list — or is
    // a platform closure they cannot lift at all.
    const [blocked] = holidaysBlockingSession(candidate, holidays);
    if (blocked) {
      return `${when} falls inside a closure on your timetable — ${describeHoliday(blocked)}. Offer a time outside it.`;
    }

    // A one-day change replaces or cuts that date's grid, so "widen the grid"
    // would send the tutor to hours that do not apply on it.
    const day = inZone(slot, zone).date;
    if (exceptions.some((change) => change.date === day)) {
      return `${when} is outside the hours you set for ${day} on your availability page. Offer a time inside them, or change that day.`;
    }

    return `${when} is outside the hours on your availability grid. Offer a time you work, or widen the grid.`;
  }

  return null;
}

/**
 * This tutor's own leave AND every platform closure, as `Holiday[]`.
 *
 * Both scopes, because a closure the tutor cannot see is a day they keep
 * offering. Floored a day before the earliest slot so the read stays small —
 * the day of slack covers `endDate` being a date in the HOLIDAY's zone rather
 * than this tutor's. Deliberately no `take`: a truncated closure list is a cut
 * that silently goes missing, which is the bug this function exists to stop.
 */
async function tutorHolidays(tutorId: string, slots: Date[], zone: string): Promise<Holiday[]> {
  // `draftProblem` has already guaranteed two or three finite slots.
  const earliest = Math.min(...slots.map((slot) => slot.getTime()));

  const rows = await prisma.teachingHoliday
    .findMany({
      where: {
        isActive: true,
        OR: [{ scope: "tutor", tutorId }, { scope: "platform" }],
        endDate: { gte: inZone(new Date(earliest - 86_400_000), zone).date },
      },
      select: {
        id: true,
        scope: true,
        tutorId: true,
        name: true,
        startDate: true,
        endDate: true,
        timezone: true,
        startTime: true,
        endTime: true,
        // Selected as well as filtered, so loosening the `where` one day cannot
        // quietly turn a lifted holiday back into a cut: `holidayWindows`
        // refuses an inactive row too, but only if it can see the flag.
        isActive: true,
      },
    })
    // An environment without the table has no closures, which is an answer, not
    // a fault. Any other error is left to throw, as the grid read above does.
    .catch((error: unknown) => (missingSchema(error) ? [] : Promise.reject(error)));

  return rows.map((row) => ({
    ...row,
    // The `where` only asks for two scopes, so this is the cast and not a rule.
    // A row that somehow holds a third falls to `platform`, i.e. it still cuts.
    scope: isHolidayScope(row.scope) ? row.scope : "platform",
    timezone: safeZone(row.timezone),
  }));
}

/**
 * The one-day changes on the dates these slots fall on.
 *
 * A day of slack each side, because which local date a slot lands on depends
 * on the zone. Without them a Saturday the tutor opened reads as shut and an
 * afternoon they blocked reads as free. An environment without the table has
 * no changes, which is an answer, not a fault.
 */
async function tutorExceptions(tutorId: string, slots: Date[], zone: string): Promise<AvailabilityException[]> {
  const times = slots.map((slot) => slot.getTime());
  const from = inZone(new Date(Math.min(...times) - 86_400_000), zone).date;
  const to = inZone(new Date(Math.max(...times) + 86_400_000), zone).date;

  const rows = await prisma.tutorAvailabilityException
    .findMany({
      where: { tutorId, date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
      select: { id: true, date: true, kind: true, startTime: true, endTime: true, timezone: true, note: true },
    })
    .catch((error: unknown) => (missingSchema(error) ? [] : Promise.reject(error)));

  return rows.map(exceptionFromRow);
}

/**
 * Take a live proposal back.
 *
 * Withdrawn, not deleted: `proposal-state.ts` allows a re-send after a
 * withdrawal precisely because nobody said no, and that only holds if the
 * withdrawal is a recorded state rather than a missing row.
 */
export async function withdrawProposalAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to do that." };

  const proposalId = String(form.get("proposalId") ?? "").trim();
  if (!proposalId) return { ok: false, error: "Which proposal?" };

  try {
    // Loaded scoped by tutor id, so another tutor's proposal reads as missing
    // rather than as forbidden — the two answers must look the same.
    const mine = await myProposals(ctx.tutorId);
    if (mine.state === "not-migrated") return notMigrated("Proposals");

    const proposal = mine.proposals.find((row) => row.id === proposalId);
    if (!proposal) return { ok: false, error: "That proposal no longer exists." };

    const moved = applyTransition(proposal, "withdrawn", { at: new Date() });
    if (!moved.ok) return { ok: false, error: moved.reason };

    await prisma.$executeRaw`
      UPDATE "TutorProposal"
         SET "state" = 'withdrawn', "closedAt" = now(), "updatedAt" = now()
       WHERE "id" = ${proposalId} AND "tutorId" = ${ctx.tutorId}
    `;
  } catch (error) {
    return describe(error);
  }

  await refresh();
  return { ok: true, message: "Withdrawn. You can pitch this family again if the request is still open." };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Demo requests
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Accept, decline with a reason, or offer another time.
 *
 * Accept makes the demo a class, the way a family's free-slot booking and the
 * admin desk already do (`acceptIntoStudio`). Decline forwards to the Express
 * backend, which owns tearing down an older demo's calendar invite and cancels
 * the class with the booking.
 *
 * "Another time" is a chain, not an edited timestamp: a new booking pointing
 * back at the old one through `rescheduledFromId`, both written in one
 * transaction. An edit erases the fact that the class moved.
 *
 * Every answer to an ask that was waiting on the tutor stops its response
 * clock (`stampAnswered`).
 */
export async function answerDemoAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to answer this." };

  const id = String(form.get("bookingId") ?? "").trim();
  const choice = String(form.get("choice") ?? "");
  if (!id) return { ok: false, error: "Which demo?" };

  // DemoBooking.tutorId is a User id. Scoped here, and again in every write
  // below, so a booking id typed into the form by somebody else reads as gone.
  const booking = await prisma.demoBooking.findFirst({
    where: { id, tutorId: ctx.userId },
    select: { id: true, status: true, subject: true, studentId: true, scheduledAt: true, notes: true, meetLink: true },
  });
  if (!booking) return { ok: false, error: "That demo no longer exists." };
  if (booking.status !== "requested" && booking.status !== "confirmed") {
    return { ok: false, error: "This demo has already been closed. Book a new one instead." };
  }

  if (choice === "accept") {
    if (booking.status === "confirmed") return { ok: true, message: "Already accepted." };
    // Accepting now would put a class that has already ended on both timetables.
    if (booking.scheduledAt.getTime() <= Date.now()) {
      return { ok: false, error: "The time they asked for has passed. Offer them another time instead." };
    }
    // The desk already gave this one a Meet. A classroom beside it would be a
    // second room, so it is confirmed the way it was set up.
    if (booking.meetLink) {
      const sent = await forwardStatus(id, "confirmed");
      if (!sent.ok) return sent;
      await stampAnswered(id, ctx.userId);
      await refresh();
      await dispatchEvent({
        type: "demo.confirmed",
        subjectType: "DemoBooking",
        subjectId: id,
        payload: { userIds: [booking.studentId, ctx.userId], subject: booking.subject },
      }).catch(() => {});
      return { ok: true, message: "Accepted. The Meet link and the chat are open on your classes page." };
    }
    const accepted = await acceptIntoStudio(ctx, booking);
    if (accepted.ok) {
      await stampAnswered(id, ctx.userId);
      await refresh();
      await dispatchEvent({
        type: "demo.confirmed",
        subjectType: "DemoBooking",
        subjectId: id,
        payload: { userIds: [booking.studentId, ctx.userId], subject: booking.subject },
      }).catch(() => {});
    }
    return accepted;
  }

  if (choice === "decline") {
    const reason = String(form.get("reason") ?? "");
    const problem = demoAnswerProblem({ kind: "decline", reason }, Date.now());
    if (problem) return { ok: false, error: problem };

    const sent = await forwardStatus(id, "cancelled");
    if (!sent.ok) return sent;
    if (booking.status === "requested") await stampAnswered(id, ctx.userId);

    try {
      // Stamped after the cancellation, not before: a reason sitting on a
      // still-live booking would read, to the admin desk, as a class that was
      // called off when it was not.
      await prisma.demoBooking.updateMany({
        where: { id, tutorId: ctx.userId },
        data: { cancelReason: reason.trim(), cancelledAt: new Date() },
      });
    } catch {
      await refresh();
      return { ok: false, error: "The demo was declined, but the reason could not be saved. Add it from your classes page." };
    }

    await refresh();
    return { ok: true, message: "Declined, with your reason on the record." };
  }

  if (choice === "propose") {
    const at = new Date(String(form.get("at") ?? ""));
    const problem = demoAnswerProblem({ kind: "propose", at }, Date.now());
    if (problem) return { ok: false, error: problem };

    try {
      await prisma.$transaction([
        prisma.demoBooking.updateMany({
          where: { id, tutorId: ctx.userId, status: { in: ["requested", "confirmed"] } },
          data: { status: "rescheduled" },
        }),
        prisma.demoBooking.create({
          data: {
            studentId: booking.studentId,
            tutorId: ctx.userId,
            subject: booking.subject,
            scheduledAt: at,
            notes: booking.notes,
            status: "requested",
            rescheduledFromId: booking.id,
          },
        }),
        // A booked demo is already a class. Left `scheduled`, it would stay on
        // both timetables at the old time, with a working classroom, holding
        // the tutor's hour. The new time is a request, so it gets its class
        // when it is accepted.
        prisma.teachingSession.updateMany({
          where: { bookingId: booking.id, status: "scheduled" },
          data: { status: "rescheduled" },
        }),
      ]);
    } catch (error) {
      return describe(error);
    }

    if (booking.status === "requested") await stampAnswered(id, ctx.userId);
    await refresh();
    return { ok: true, message: "New time offered. It is on the family's dashboard for them to confirm." };
  }

  return { ok: false, error: "Pick accept, decline or another time." };
}

/**
 * The demo response clock (gap 126): when the tutor first answered a family's
 * ask, read into the reply-speed median by `src/lib/quality/inputs.ts`. Only an
 * ask that was waiting on them (`requested`) has a clock, and the first answer
 * is the one kept. Not a moved booking (`rescheduledFromId`): "another time"
 * writes one as the tutor's own offer, and its age measures the family, not
 * the tutor. Nothing is stamped before the column exists, and a failed stamp
 * loses one measurement rather than failing an answer already recorded (house
 * rule: nothing here throws).
 */
async function stampAnswered(bookingId: string, tutorUserId: string): Promise<void> {
  if (!(await columnReady("DemoBooking", "answeredAt"))) return;
  try {
    await prisma.demoBooking.updateMany({
      where: { id: bookingId, tutorId: tutorUserId, answeredAt: null, rescheduledFromId: null },
      data: { answeredAt: new Date() },
    });
  } catch (error) {
    console.error("[t2] demo answer time not stamped", bookingId, error);
  }
}

/**
 * Give a `DemoRequest` the `DemoBooking` it never got.
 *
 * `createBooking` in the Express service writes the request for every demo a
 * family asks for, but the booking **only if `Tutor.userId` is already set**.
 * A tutor whose login came later has real families sitting in `DemoRequest`
 * with `demoBookingId` null, and no amount of patching a booking will answer
 * them because there is no booking. So this creates the missing one and links
 * it, after which Accept, Decline and Another time all work on it normally.
 *
 * The time is the one the FAMILY asked for (`preferredAt`), not a time this
 * action invents. `at` is only read when that has passed — and then it still
 * goes through `demoAnswerProblem`, so a past time is refused here exactly as
 * it is refused on the propose path.
 */
export async function scheduleDemoAskAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to answer this." };

  const id = String(form.get("requestId") ?? "").trim();
  if (!id) return { ok: false, error: "Which request?" };

  // `DemoRequest.tutorId` is a Tutor id. Scoped by it, and by the null
  // booking: a request somebody else's form named reads as gone, and one that
  // already has a booking is answered through `answerDemoAction`.
  const found = await prisma.demoRequest
    .findFirst({
      where: { id, tutorId: ctx.tutorId, demoBookingId: null, status: { in: ["new", "contacted"] } },
      select: { studentId: true, subject: true, preferredAt: true, notes: true },
    })
    .catch((error: unknown) => (missingSchema(error) ? null : Promise.reject(error)));
  if (!found) return { ok: false, error: "That request is no longer waiting — reload the page." };
  // Held in a const: `found` is read inside the transaction callback, and the
  // repo's narrowing does not survive a closure.
  const ask = found;

  const typed = String(form.get("at") ?? "").trim();
  const at = typed ? new Date(typed) : ask.preferredAt;
  const problem = demoAnswerProblem({ kind: "propose", at }, Date.now());
  if (problem) {
    return typed
      ? { ok: false, error: problem }
      : {
          ok: false,
          error: `The time this family asked for has already passed. Offer them another one. (${problem})`,
        };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const booking = await tx.demoBooking.create({
        data: {
          studentId: ask.studentId,
          tutorId: ctx.userId,
          subject: ask.subject,
          scheduledAt: at,
          notes: ask.notes,
          status: "requested",
        },
        select: { id: true },
      });
      // `updateMany` with the null guard again, not `update` by id: two tabs
      // on this page must not produce two bookings for one request, and
      // `demoBookingId` is unique so the second write would throw instead.
      const linked = await tx.demoRequest.updateMany({
        where: { id, tutorId: ctx.tutorId, demoBookingId: null },
        data: { demoBookingId: booking.id, status: "scheduled" },
      });
      if (linked.count !== 1) {
        throw new Refused("Somebody scheduled this request a moment ago. Reload the page.");
      }
    });
  } catch (error) {
    return describe(error);
  }

  await refresh();
  return {
    ok: true,
    message: "On your queue now, and on the family's dashboard. Accept it to put the class on your timetable and open the chat.",
  };
}

/**
 * Confirm a requested demo as a Studio class.
 *
 * The booking and its class in one transaction (`attachDemoSession`), then the
 * room, the chat and both emails (`announceDemo`): the same two calls the
 * free-slot booking and the admin desk make, so a demo means the same thing
 * whoever said yes. Not forwarded to the backend, whose accept writes no class
 * and mints a Google Meet, the second room this replaces.
 */
async function acceptIntoStudio(
  ctx: TutorContext,
  booking: { id: string; studentId: string; subject: string; scheduledAt: Date },
): Promise<T2Result> {
  try {
    const [student, slot] = await Promise.all([
      prisma.user.findUnique({
        where: { id: booking.studentId },
        select: { email: true, firstName: true, lastName: true },
      }),
      // The tutor's zone, derived the way `tutorScope` derives it, so the time
      // in the notification and the emails is the time on their timetable.
      prisma.tutorAvailability.findFirst({
        where: { tutorId: ctx.tutorId, isActive: true },
        orderBy: { createdAt: "asc" },
        select: { timezone: true },
      }),
    ]);
    if (!student) return { ok: false, error: "That family's account no longer exists." };
    const zone = safeZone(slot?.timezone);
    const studentName = [student.firstName, student.lastName].filter(Boolean).join(" ").trim() || student.email;

    const sessionId = await prisma.$transaction(async (tx) => {
      // The guard is the `where`: two tabs pressing Accept make one class, and
      // a Meet the desk added a moment ago is not overwritten by a classroom.
      const accepted = await tx.demoBooking.updateMany({
        where: { id: booking.id, tutorId: ctx.userId, status: "requested", meetLink: null },
        data: { status: "confirmed" },
      });
      if (accepted.count !== 1) {
        throw new Refused("This demo changed while you were looking at it. Reload the page.");
      }
      return attachDemoSession(tx, {
        bookingId: booking.id,
        tutorId: ctx.tutorId,
        tutorUserId: ctx.userId,
        studentId: booking.studentId,
        studentName,
        subject: booking.subject,
        scheduledAt: booking.scheduledAt,
        durationMinutes: DEMO_MINUTES,
        createdById: ctx.userId,
        zone,
      });
    });

    await announceDemo({
      sessionId,
      subject: booking.subject,
      startsAt: booking.scheduledAt,
      minutes: DEMO_MINUTES,
      zone,
      student: { id: booking.studentId, email: student.email, name: studentName },
      tutor: { userId: ctx.userId, email: ctx.applicant.email ?? "", name: ctx.displayName },
    });
  } catch (error) {
    return describe(error);
  }

  return { ok: true, message: "Accepted. It is on your timetable with its classroom, and the chat with the family is open." };
}

/**
 * Hand the status change to the backend that owns it, with this tutor's own
 * session cookie — so the backend applies its own permission check too rather
 * than trusting this process.
 */
async function forwardStatus(id: string, status: "confirmed" | "cancelled"): Promise<T2Result> {
  const cookie = (await cookies()).toString();
  try {
    const res = await fetch(`${backendUrl()}/api/bookings/${encodeURIComponent(id)}/`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ status }),
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
      const message = typeof body?.error === "string" ? body.error : body?.error?.message;
      return { ok: false, error: message ?? "That demo could not be updated. Try again in a moment." };
    }
    return { ok: true, message: "Done." };
  } catch {
    return { ok: false, error: "We could not reach the booking service. Nothing was changed — try again." };
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Job board
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Apply for a listed role in one click.
 *
 * This replaces the dead per-role form for a tutor who is already signed up:
 * the application is built from what they have already told us, so there is
 * nothing to re-type. A tutor who tries twice gets the first application back,
 * not a duplicate — a desk working through 60 roles should not be reading the
 * same person twice because they tapped twice.
 */
export async function applyToRoleAction(form: FormData): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to apply." };

  if (ctx.applyGaps.length > 0) {
    return { ok: false, error: `Add ${ctx.applyGaps.join(" and ")} to your profile first — the role needs it.` };
  }

  const jobId = String(form.get("jobId") ?? "").trim();
  if (!jobId) return { ok: false, error: "Which role?" };

  try {
    const now = new Date();
    const job = await prisma.job.findFirst({
      where: { id: jobId, status: "published", OR: [{ closesAt: null }, { closesAt: { gte: now } }] },
      select: { id: true, title: true, slug: true },
    });
    if (!job) return { ok: false, error: "That role has closed." };

    const already = await prisma.jobApplication.findFirst({
      where: { jobId: job.id, email: ctx.applicant.email ?? "" },
      select: { id: true },
    });
    if (already) return { ok: false, error: "You have already applied for this role. We will be in touch." };

    await prisma.jobApplication.create({
      data: applicationFrom(ctx.applicant, job, ctx.tutorId),
    });
  } catch (error) {
    return describe(error);
  }

  await refresh();
  return { ok: true, message: "Applied. Our team has your profile — nothing else to fill in." };
}
