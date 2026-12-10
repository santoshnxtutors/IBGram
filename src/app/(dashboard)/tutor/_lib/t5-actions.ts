"use server";

/**
 * Everything a tutor can CHANGE from the T5 surfaces.
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no constants, no types, no sync helpers. `T5Result` lives in `./t5-view`
 * for exactly that reason.
 *
 * Three rules every action below keeps:
 *
 *   1. **The signed-in tutor is the scope, always.** Nothing here takes an id
 *      from the client and trusts it. A student id is resolved through
 *      `loadStudent()`, which runs it past `studentFor()`; a review, a class
 *      and a device are all written with `updateMany` whose `where` carries
 *      the viewer's own id as well as the row's, so a guessed id updates zero
 *      rows instead of somebody else's.
 *   2. **Mail only through the guard.** The broadcast goes out via
 *      `dispatchEvent`, which reads each recipient's own
 *      `NotificationPreference` and then `sendGuardedEmail`. There is no
 *      `sendMail` in this file and there must never be one: a loop of direct
 *      sends honours the ceilings and ignores the opt-outs, which is the half
 *      of the guard that generates complaints.
 *   3. **Every Zod rule carries its own message.** The bundled version renders
 *      "Invalid input" otherwise, which is useless to the person reading it.
 */

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { blockersAmong } from "@/lib/chat/safety";
import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { CHANNELS } from "@/lib/notifications/types";
import { canRequestReview, isReviewModerationStatus, planModeration } from "@/lib/reviews/moderation";
import { allows, refusalReason } from "@/lib/tutor/roster-scope";

import { loadStanding } from "./t5-data";
import { toStandingPanelMeasures, type StandingPanelMeasure } from "./t5-view";

import { currentTutor, isMissingSchema, loadRoster, loadStudent, TUTOR_EVENTS } from "./t5-data";
import { BROADCAST_MAX_BODY, broadcastProblem, broadcastRecipients, type BroadcastFilter, type T5Result } from "./t5-view";

/* -------------------------------------------------------------------------- */
/* Shared plumbing                                                            */
/* -------------------------------------------------------------------------- */

function describe(caught: unknown): string {
  if (isMissingSchema(caught)) {
    return "That part of the database has not been migrated on this environment yet, so this could not be saved.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong. Please try again.";
}

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Please check the form.";
}

/* -------------------------------------------------------------------------- */
/* Notifications                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Mark one notification, or every unread one, as read.
 *
 * `updateMany` with `userId` in the `where`, not `update` by id: a bell is the
 * easiest place in a dashboard to pass somebody else's row id, and the answer
 * to that has to be "nothing happened", not "somebody else's notification is
 * now read".
 */
export async function markNotificationsRead(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const id = String(form.get("id") ?? "").trim();
  try {
    const result = await prisma.notification.updateMany({
      where: { userId: viewer.userId, readAt: null, ...(id ? { id } : {}) },
      data: { readAt: new Date() },
    });
    revalidatePath("/tutor/messages");
    return {
      ok: true,
      message: result.count === 0 ? "Nothing was unread." : `${result.count} marked as read.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const preferenceSchema = z.object({
  eventType: z
    .string({ message: "Pick which notification this setting is for." })
    .trim()
    .min(1, { message: "Pick which notification this setting is for." }),
  channels: z.array(
    z.enum(CHANNELS, { message: "A channel must be in-app, email or the weekly digest." }),
    { message: "Choose how you want to be told, or switch this notification off." },
  ),
});

/**
 * Save one event's channels.
 *
 * An empty array is a real, saved value and NOT a deletion: `effectiveChannels`
 * reads an absent row as "follow the platform rule" and a present row with no
 * channels as a deliberate opt-out. Deleting the row to mean "off" would
 * silently switch email back on for everybody who turned it off.
 *
 * The event type is checked against the catalogue's tutor audience, so a typed
 * or stale value cannot write a preference row for an event a tutor is never a
 * recipient of.
 */
export async function saveNotificationPreference(input: {
  eventType: string;
  channels: string[];
}): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = preferenceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  const known = TUTOR_EVENTS.find((event) => event.type === parsed.data.eventType);
  if (!known) return { ok: false, error: "That is not a notification tutors receive." };

  try {
    await prisma.notificationPreference.upsert({
      where: { userId_eventType: { userId: viewer.userId, eventType: known.type } },
      create: { userId: viewer.userId, eventType: known.type, channels: parsed.data.channels },
      update: { channels: parsed.data.channels },
    });
    revalidatePath("/tutor/messages");
    return {
      ok: true,
      message:
        parsed.data.channels.length === 0
          ? `${known.label} is off. We will not tell you about it anywhere.`
          : `${known.label} saved.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Broadcast                                                                  */
/* -------------------------------------------------------------------------- */

const broadcastSchema = z.object({
  subject: z
    .string({ message: "Give the message a subject." })
    .trim()
    .min(1, { message: "Give the message a subject — it is the line your students see first." }),
  body: z
    .string({ message: "Write the message." })
    .trim()
    .min(1, { message: "Write the message before sending it." })
    .max(BROADCAST_MAX_BODY, { message: `Keep the message under ${BROADCAST_MAX_BODY.toLocaleString("en-IN")} characters.` }),
  filter: z.enum(["all", "active", "subject"], {
    message: "Choose who this goes to: everyone, your active students, or one subject.",
  }),
  subjectName: z.string({ message: "That subject is not readable." }).trim().nullable().optional(),
});

/**
 * One message to a filtered set of the tutor's OWN students.
 *
 * The audience is re-derived here from `loadRoster()` — the client sends a
 * filter, never a list of ids. `broadcastRecipients` then works on
 * `RosterEntry`, which carries no `tutorId` and cannot be built from another
 * tutor's rows, so there is no path through this function that reaches a
 * student the sender does not teach.
 *
 * The email leg is one `dispatchEvent`, not a loop of sends. See the note at
 * the top of this file.
 */
export async function sendStudentBroadcast(input: {
  subject: string;
  body: string;
  filter: BroadcastFilter;
  subjectName?: string | null;
}): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = broadcastSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  const roster = await loadRoster();
  if (!roster) return { ok: false, error: "Your tutor profile could not be read, so there is nobody to message." };

  const draft = {
    subject: parsed.data.subject,
    body: parsed.data.body,
    filter: parsed.data.filter,
    subjectName: parsed.data.subjectName ?? null,
  };
  const recipients = broadcastRecipients(roster.rows, draft);
  const problem = broadcastProblem(draft, recipients.length);
  if (problem) return { ok: false, error: problem };

  try {
    /**
     * A student who blocked this tutor gets no copy, and the tutor is not told.
     *
     * The chat and the classroom already refuse a blocked tutor. Without this,
     * the thread seat and the `broadcast.sent` notification still carried the
     * tutor's words to the student who blocked them. The answer keeps counting
     * everyone the filter matched: the composer said "Send to N", so "Sent to
     * N-1" would tell the tutor that somebody blocked them.
     */
    const blockers = await blockersAmong(viewer.userId, recipients.map((entry) => entry.id));
    const reachable = recipients.filter((entry) => !blockers.has(entry.id));
    const sent = (rules: number, emails: number): T5Result => ({
      ok: true,
      message: `Sent to ${recipients.length} ${recipients.length === 1 ? "student" : "students"} in their messages. ${
        rules === 0 ? "No email rule matches a broadcast, so nothing was emailed." : `${emails} emailed.`
      }`,
    });

    if (reachable.length === 0) {
      // Nobody to send to, so nothing is written or dispatched: an empty
      // `userIds` would reach EVERY student (see the note on the dispatch).
      // The rule count keeps the answer word for word what a real send says.
      return sent(await prisma.notificationRule.count({ where: { eventType: "broadcast.sent", enabled: true } }), 0);
    }

    const now = new Date();
    const thread = await prisma.$transaction(async (tx) => {
      const created = await tx.thread.create({
        data: {
          kind: "broadcast",
          subject: draft.subject,
          status: "active",
          // So a later surface can find "the broadcasts this tutor sent"
          // without a second table to keep in step.
          contextType: "Tutor",
          contextId: viewer.tutorId,
          lastMessageAt: now,
        },
        select: { id: true },
      });

      await tx.threadParticipant.createMany({
        // Recipients only. The sender is identified by `Message.senderId`, so
        // "who was sent it" is exactly this set.
        data: reachable.map((entry) => ({
          threadId: created.id,
          userId: entry.id,
          role: "student",
          invisible: false,
        })),
        skipDuplicates: true,
      });

      await tx.message.create({
        data: { threadId: created.id, conversationId: null, senderId: viewer.userId, kind: "text", body: draft.body },
      });

      return created;
    });

    /**
     * `userIds` is load-bearing. Without it `namedUserIds` finds nobody, a
     * rule for audience "student" resolves to EVERY student, and one tutor's
     * class note emails the whole user base.
     */
    const dispatch = await dispatchEvent({
      type: "broadcast.sent",
      subjectType: "Thread",
      subjectId: thread.id,
      payload: {
        userIds: reachable.map((entry) => entry.id),
        broadcastId: thread.id,
        subject: draft.subject,
        body: draft.body,
      },
    });

    revalidatePath("/tutor/students");
    return sent(dispatch.rules, dispatch.emails);
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Progress sharing                                                           */
/* -------------------------------------------------------------------------- */

const shareSchema = z.object({
  studentId: z
    .string({ message: "A student is required." })
    .trim()
    .min(1, { message: "A student is required." }),
  subject: z
    .string({ message: "A subject is required." })
    .trim()
    .min(1, { message: "A subject is required." }),
  share: z.enum(["on", "off"], { message: "Say whether to share this progress or stop sharing it." }),
});

/**
 * Share (or un-share) this student's progress in one subject with their parent.
 *
 * Flips `LessonNote.sharedWithParent`, which is the column the parent's own
 * view reads. Only the SHARED half moves — `privateNote` is a separate column
 * precisely so the tutor's candid assessment of a child cannot be published by
 * one careless toggle.
 *
 * A past student is read-only: `allows()` says so and `refusalReason()`
 * supplies the sentence, rather than this file inventing a second copy of the
 * rule.
 */
export async function shareProgressWithParent(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = shareSchema.safeParse({
    studentId: form.get("studentId") ?? "",
    subject: form.get("subject") ?? "",
    share: form.get("share") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  const record = await loadStudent(parsed.data.studentId);
  if (!record) return { ok: false, error: "That student is not on your roster." };

  if (!allows(record.entry, "add-note")) {
    return { ok: false, error: refusalReason(record.entry, "add-note") ?? "That record is read-only." };
  }

  const share = parsed.data.share === "on";
  try {
    const result = await prisma.lessonNote.updateMany({
      where: {
        tutorId: viewer.tutorId,
        session: { tutorId: viewer.tutorId, studentId: record.entry.id, subject: parsed.data.subject },
      },
      data: { sharedWithParent: share },
    });
    revalidatePath(`/tutor/students/${record.entry.id}`);
    if (result.count === 0) {
      return { ok: false, error: "There are no lesson notes in that subject yet, so there is nothing to share." };
    }
    return {
      ok: true,
      message: share
        ? `${result.count} ${result.count === 1 ? "note is" : "notes are"} now visible to the parent. Your private notes are not.`
        : `Sharing stopped. The parent can no longer see ${result.count === 1 ? "that note" : "those notes"}.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Reviews                                                                    */
/* -------------------------------------------------------------------------- */

const replySchema = z.object({
  reviewId: z
    .string({ message: "A review is required." })
    .trim()
    .min(1, { message: "A review is required." }),
  body: z
    .string({ message: "Write your reply." })
    .trim()
    .min(1, { message: "Write your reply before posting it — an empty reply cannot be saved." }),
});

/**
 * The tutor's right to reply.
 *
 * `planModeration` writes the patch, so the tutor's reply and operations'
 * reply go through the same validated path and land in the same columns —
 * there is no second reply model to keep in step. `replyById` records that it
 * was the tutor, which is the only thing that distinguishes the two.
 *
 * An existing reply is never overwritten: a tutor silently replacing a reply
 * operations wrote on their behalf would be a surprise to both.
 */
export async function replyToMyReview(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = replySchema.safeParse({ reviewId: form.get("reviewId") ?? "", body: form.get("body") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    const review = await prisma.tutorReview.findFirst({
      // Scoped to this tutor's own reviews. A review id from the URL that
      // belongs to somebody else simply does not exist here.
      where: { id: parsed.data.reviewId, tutorId: viewer.tutorId },
      select: {
        id: true,
        tutorId: true,
        authorName: true,
        rating: true,
        quote: true,
        status: true,
        createdAt: true,
        replyBody: true,
      },
    });
    if (!review) return { ok: false, error: "That review is not one of yours." };
    if (review.replyBody) {
      return { ok: false, error: "There is already a reply on this review. Ask operations to change it." };
    }

    const plan = planModeration(
      {
        ...review,
        status: isReviewModerationStatus(review.status) ? review.status : "review",
      },
      { kind: "reply", actorId: viewer.userId, body: parsed.data.body },
      new Date(),
    );
    if (!plan.ok) return { ok: false, error: plan.error };

    await prisma.tutorReview.updateMany({
      where: { id: review.id, tutorId: viewer.tutorId },
      data: plan.patch,
    });

    applyRevalidationTargets(
      { tags: [`cms:tutor-reviews:${viewer.tutorId}`], paths: [], reason: "tutor moderated a review" },
      { expireNow: true },
    );
    revalidatePath("/tutor/reviews");
    return {
      ok: true,
      message:
        "Your reply is posted. It shows under the review on your public page whenever the review is published.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const askSchema = z.object({
  sessionId: z
    .string({ message: "Pick the class you want a review of." })
    .trim()
    .min(1, { message: "Pick the class you want a review of." }),
});

/**
 * Ask the family who sat in one completed class for a review.
 *
 * `canRequestReview` owns every reason not to — opted out, class not
 * completed, already reviewed, already asked, still inside the cooldown — so
 * this function reads the facts and records the ask.
 *
 * It creates an eligible, PENDING row and sends nothing, exactly as the admin
 * action does. Delivery goes through the guarded mail path, which is a
 * separate job; mailing from here would put the highest-volume, lowest-urgency
 * message on the platform outside the ceilings that exist for it. The surface
 * says so rather than implying mail went out.
 */
export async function requestReviewForClass(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = askSchema.safeParse({ sessionId: form.get("sessionId") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    const session = await prisma.teachingSession.findFirst({
      where: { id: parsed.data.sessionId, tutorId: viewer.tutorId },
      select: { id: true, tutorId: true, status: true, studentId: true },
    });
    if (!session) return { ok: false, error: "That class is not one of yours." };
    if (!session.studentId) return { ok: false, error: "That class has no student attached, so there is nobody to ask." };

    const [priorRequests, alreadyReviewed, recipient] = await Promise.all([
      prisma.reviewRequest.findMany({
        where: { tutorId: viewer.tutorId, recipientId: session.studentId },
        select: { id: true, status: true, createdAt: true, sessionId: true },
      }),
      prisma.tutorReview.count({ where: { tutorId: viewer.tutorId, authorUserId: session.studentId } }),
      prisma.user.findUnique({ where: { id: session.studentId }, select: { id: true, email: true } }),
    ]);

    // An unreleased suppression is an opt-out: the address has bounced or
    // complained, and a review nudge is the worst mail to send it.
    const suppressed = recipient?.email
      ? await prisma.emailSuppression.findFirst({
          where: { address: recipient.email.trim().toLowerCase(), releasedAt: null },
          select: { id: true },
        })
      : null;

    const eligibility = canRequestReview({
      session,
      priorRequests: priorRequests.map((req) => ({
        id: req.id,
        status: req.status as never,
        createdAt: req.createdAt,
        sessionId: req.sessionId,
      })),
      alreadyReviewed: alreadyReviewed > 0,
      optedOut: Boolean(suppressed),
      now: new Date(),
    });
    if (!eligibility.eligible) return { ok: false, error: eligibility.reason };

    await prisma.reviewRequest.create({
      data: {
        tutorId: viewer.tutorId,
        recipientId: session.studentId,
        recipientEmail: recipient?.email ?? null,
        sessionId: session.id,
        status: "pending",
        requestedById: viewer.userId,
        // A bearer credential that attributes a review to an ask. CSPRNG, not
        // a cuid: a guessable token is a way to manufacture reviews.
        token: randomBytes(32).toString("base64url"),
      },
      select: { id: true },
    });

    revalidatePath("/tutor/reviews");
    return {
      ok: true,
      message:
        "Queued. Nothing has been emailed yet — invitations go out on the guarded mail run, so this click has not contacted the family.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const disputeSchema = z.object({
  reviewId: z
    .string({ message: "A review is required." })
    .trim()
    .min(1, { message: "A review is required." }),
  reason: z
    .string({ message: "Tell us what is wrong with this review." })
    .trim()
    .min(20, { message: "Give us at least a couple of sentences — somebody has to read this and act on it." })
    .max(2000, { message: "Keep this under 2000 characters; the rest can go in the thread." }),
});

/**
 * Dispute a review.
 *
 * A support thread with the review attached as its context, not a new
 * "dispute" table. Operations already work support threads with an SLA clock
 * on them, so a dispute lands in a queue somebody is paid to empty — whereas a
 * flag column would be a row nobody is looking at.
 */
export async function disputeReview(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const parsed = disputeSchema.safeParse({
    reviewId: form.get("reviewId") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };

  try {
    const review = await prisma.tutorReview.findFirst({
      where: { id: parsed.data.reviewId, tutorId: viewer.tutorId },
      select: { id: true, authorName: true, rating: true },
    });
    if (!review) return { ok: false, error: "That review is not one of yours." };

    const open = await prisma.thread.count({
      where: {
        kind: "support",
        status: "active",
        contextType: "TutorReview",
        contextId: review.id,
        participants: { some: { userId: viewer.userId, leftAt: null } },
      },
    });
    if (open > 0) {
      return { ok: false, error: "You already have an open dispute about this review. Operations will reply in it." };
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: {
          kind: "support",
          subject: `Disputed review from ${review.authorName} (${review.rating}/5)`,
          status: "active",
          contextType: "TutorReview",
          contextId: review.id,
          lastMessageAt: now,
          participants: { create: { userId: viewer.userId, role: "tutor" } },
        },
        select: { id: true },
      });
      await tx.message.create({
        data: {
          threadId: thread.id,
          conversationId: null,
          senderId: viewer.userId,
          kind: "text",
          body: parsed.data.reason,
          createdAt: now,
        },
      });
    });

    revalidatePath("/tutor/reviews");
    revalidatePath("/tutor/messages");
    return {
      ok: true,
      message: "Raised with operations. It is in your messages — the reply comes back in that thread.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Policy and security                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Sign one device out.
 *
 * `updateMany` scoped by `userId`, so a session id belonging to anybody else
 * matches nothing. Revoking rather than deleting: the row is the evidence that
 * the sign-in happened, and a security log that erases itself when you use it
 * is not a security log.
 */
export async function revokeDevice(form: FormData): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  const id = String(form.get("sessionId") ?? "").trim();
  if (!id) return { ok: false, error: "Pick the device to sign out." };

  try {
    const result = await prisma.session.updateMany({
      where: { id, userId: viewer.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    revalidatePath("/tutor/policy");
    if (result.count === 0) return { ok: false, error: "That device is already signed out." };
    return { ok: true, message: "Signed out. That device has to sign in again." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Everything we hold about this tutor, as JSON they can keep.
 *
 * Built from the same scoped loaders the screen uses, so the file cannot
 * contain a row the tutor is not allowed to see. Returned as a string for the
 * browser to save — a download route would be a second place to get the
 * scoping right.
 */
export async function downloadMyData(): Promise<T5Result> {
  const viewer = await currentTutor();
  if (!viewer) return { ok: false, error: "Sign in as a tutor to do that." };

  try {
    const [roster, reviews, payouts, devices] = await Promise.all([
      loadRoster(),
      prisma.tutorReview.findMany({
        where: { tutorId: viewer.tutorId },
        select: { rating: true, quote: true, status: true, createdAt: true, replyBody: true },
      }),
      prisma.payout
        .findMany({
          where: { tutorId: viewer.tutorId, status: { in: ["approved", "paid"] } },
          select: { periodStart: true, periodEnd: true, netAmount: true, currency: true, status: true },
        })
        .catch(() => []),
      prisma.session.findMany({
        where: { userId: viewer.userId },
        select: { ipAddress: true, userAgent: true, createdAt: true, revokedAt: true },
      }),
    ]);

    return {
      ok: true,
      message: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          tutor: { id: viewer.tutorId, displayName: viewer.displayName, publicPage: `/tutor-profile/${viewer.tutorId}/` },
          students: (roster?.rows ?? []).map((row) => ({
            name: row.displayName,
            subject: row.subject,
            status: row.status,
            classesTaught: row.classesTaught,
            lastClass: row.lastSessionAt,
            nextClass: row.nextSessionAt,
          })),
          reviews,
          // Fixed-scale strings, never numbers: a money figure parsed back out
          // of this file must be the figure that was paid.
          payouts: payouts.map((row) => ({ ...row, netAmount: row.netAmount.toFixed(2) })),
          devices,
        },
        null,
        2,
      ),
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The standing panel, for a client surface that cannot import a loader.
 *
 * `/tutor` is a `"use client"` page, so it cannot call `loadStanding()` —
 * `t5-data.ts` opens with `server-only`. Without this action it drew its own
 * Quality band as `Math.round((rating / 5) * 7)`, a proxy from the public
 * review average, while `/tutor/standing` showed the real scored band.
 *
 * Two surfaces, two answers, about the number that decides how much work a
 * tutor is offered. A tutor who reads "Band 5" at home and "Band 3" on their
 * standing page does not conclude that one is an approximation — they
 * conclude the platform is marking them down and will not say why.
 *
 * Returns `null` rather than a default when the standing cannot be built, so
 * the caller renders "we cannot tell you" instead of a confident wrong band.
 * That distinction is the whole reason this is not a `?? []`.
 */
export async function loadStandingPanel(): Promise<StandingPanelMeasure[] | null> {
  try {
    const load = await loadStanding();
    if (!load || load.missing) return null;
    return toStandingPanelMeasures(load.standing.measures);
  } catch {
    // A tutor's home page must not 500 because their standing could not be
    // scored. The panel renders its own absent state.
    return null;
  }
}
