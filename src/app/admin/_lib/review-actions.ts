"use server";

import { randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { notifyUsers } from "@/lib/notify/user";
import { describeSkips } from "@/lib/reviews/asks";
import { AFTER_CLASS_CAMPAIGN, CAMPAIGN_SCAN, draftReviewCampaign } from "@/lib/reviews/requests";
import { DEFAULT_TIMEZONE, fromZone } from "@/lib/sessions/timezone";
import {
  MIN_REJECTION_REASON,
  canRequestReview,
  isReviewModerationStatus,
  planModeration,
  type ModerationDecision,
} from "@/lib/reviews/moderation";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { inTerritory } from "./record-scope";
import { scopeWhere } from "./scope";
import { isMissingColumnError } from "./sessions";

/**
 * Moderating a review.
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no constants, no types, no sync helpers. The rules all live in
 * `@/lib/reviews/moderation`, which is pure and tested; this file is the thin
 * layer that reads a form, asks the rules what to do, and writes it with an
 * audit row in the same transaction.
 *
 * ## Why every decision goes through `planModeration`
 *
 * Because "approve" and "reject" are not symmetrical and the asymmetries are
 * easy to get wrong by hand: rejecting must clear `featured` (a rejected
 * review that is still flagged for the carousel is a bug waiting for a
 * deploy), approving must clear `rejectionReason` (a published review carrying
 * last month's rejection note reads, to the next operator, as a review that is
 * live by mistake), and approving must NOT silently change `featured` either
 * way. One function decides all of that, and it has tests.
 */

const REVIEWS = "/admin/reviews";
const TEACHER_REVIEWS = "/admin/teacher-reviews";

class ReviewRefused extends Error {}

type ReviewActionResult = { ok: true; message: string } | { ok: false; error: string };

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Please check the form.";
}

function describe(caught: unknown): string {
  if (caught instanceof ReviewRefused) return caught.message;
  if (caught instanceof AccessDeniedError) return "You do not have permission to moderate reviews.";
  if (caught instanceof AuditRequiredError) {
    return "That sign-in cannot be attributed, so this decision cannot be recorded. Sign in again.";
  }
  if (isMissingTableError(caught) || isMissingColumnError(caught)) {
    return "The Phase 8 reviews migration has not been run on this database yet.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

const idSchema = z.string({ message: "A review id is required." }).trim().min(1, {
  message: "A review id is required.",
});

const decideSchema = z.object({
  reviewId: idSchema,
  // `featured` is tri-state on purpose: absent means "leave it alone", which is
  // what `planModeration` needs to avoid silently promoting or demoting.
  featured: z.enum(["yes", "no", ""], { message: "Featured must be yes, no, or left alone." }).optional(),
  reason: z.string({ message: "A reason is required." }).trim(),
});

/**
 * Publish a review.
 *
 * `requireConfirmed` rather than `requireCapability`: publishing puts a named
 * stranger's words on a tutor's public profile, and the audit row should say
 * who decided that and why.
 */
export async function approveReviewAction(form: FormData): Promise<ReviewActionResult> {
  const parsed = decideSchema.safeParse({
    reviewId: form.get("reviewId") ?? "",
    featured: form.get("featured") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("reviews.moderate", input.reason);
    return await decide(ctx, input.reviewId, input.reason, {
      kind: "approve",
      actorId: ctx.userId,
      featured: input.featured === "yes" ? true : input.featured === "no" ? false : undefined,
    });
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const rejectSchema = z.object({
  reviewId: idSchema,
  reason: z.string({ message: "A reason is required." }).trim().min(MIN_REJECTION_REASON, {
    message: `Give a reason of at least ${MIN_REJECTION_REASON} characters — this hides the review from every public page, and the next operator needs to know why.`,
  }),
});

/** Hide a review. The reason is stored on the row, not only in the audit log. */
export async function rejectReviewAction(form: FormData): Promise<ReviewActionResult> {
  const parsed = rejectSchema.safeParse({
    reviewId: form.get("reviewId") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("reviews.moderate", input.reason);
    return await decide(ctx, input.reviewId, input.reason, {
      kind: "reject",
      actorId: ctx.userId,
      reason: input.reason,
    });
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const replySchema = z.object({
  reviewId: idSchema,
  body: z.string({ message: "Write the reply." }).trim().min(1, {
    message: "Write the reply before posting it.",
  }),
  reason: z.string({ message: "A reason is required." }).trim(),
});

/**
 * Reply as the business.
 *
 * Public text, written by staff, under somebody else's name on a tutor's
 * profile. Audited for that reason alone.
 */
export async function replyToReviewAction(form: FormData): Promise<ReviewActionResult> {
  const parsed = replySchema.safeParse({
    reviewId: form.get("reviewId") ?? "",
    body: form.get("body") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("reviews.moderate", input.reason || "Replied as the business");
    return await decide(ctx, input.reviewId, input.reason, {
      kind: "reply",
      actorId: ctx.userId,
      body: input.body,
    });
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * One write path for all three decisions.
 *
 * The status change is a compare-and-swap in the `where`: the row must still
 * hold the status this decision was taken against. Two operators clearing the
 * same queue would otherwise both succeed, and the second would overwrite the
 * first with no trace that it had happened — so the loser is told to reload
 * instead.
 */
async function decide(
  ctx: Awaited<ReturnType<typeof requireConfirmed>>,
  reviewId: string,
  reason: string,
  decision: ModerationDecision,
): Promise<ReviewActionResult> {
  if (!(await inTerritory(ctx, "tutorReview", reviewId))) return { ok: false, error: "That review no longer exists." };
  const row = await prisma.tutorReview.findUnique({
    where: { id: reviewId },
    select: {
      id: true,
      tutorId: true,
      authorName: true,
      rating: true,
      quote: true,
      status: true,
      createdAt: true,
      featured: true,
      authorUserId: true,
      sessionId: true,
      moderatedAt: true,
      rejectionReason: true,
      replyBody: true,
    },
  });
  if (!row) return { ok: false, error: "That review no longer exists." };

  const plan = planModeration(
    {
      id: row.id,
      tutorId: row.tutorId,
      authorName: row.authorName,
      rating: row.rating,
      quote: row.quote,
      status: isReviewModerationStatus(row.status) ? row.status : "draft",
      createdAt: row.createdAt,
      authorUserId: row.authorUserId,
      sessionId: row.sessionId,
      moderatedAt: row.moderatedAt,
      rejectionReason: row.rejectionReason,
      replyBody: row.replyBody,
    },
    decision,
    new Date(),
  );

  if (!plan.ok) return { ok: false, error: plan.error };

  await mutateAs(ctx, {
    action: `review.${decision.kind}`,
    entityType: "TutorReview",
    entityId: row.id,
    reason,
    before: { status: row.status, featured: row.featured, replyBody: row.replyBody },
    after: plan.patch,
    metadata: { tutorId: row.tutorId, summary: plan.auditSummary },
    run: async (tx) => {
      const applied = await tx.tutorReview.updateMany({
        // The compare-and-swap. A reply does not change status, so it claims
        // the status it read rather than asserting a transition.
        where: { id: row.id, status: row.status },
        data: plan.patch,
      });
      if (applied.count === 0) {
        throw new ReviewRefused(
          "This review changed while you were looking at it — somebody else decided it. Reload the queue.",
        );
      }
      return plan.patch;
    },
  });

  /**
   * Clear the cached public carousel.
   *
   * `src/lib/cms/public-reviews.ts` caches per tutor under this tag with a
   * 300-second revalidate. Without the bust, a rejected review stays visible
   * on the tutor's profile for up to five minutes after it was hidden — which
   * is exactly the window in which somebody checks whether the rejection
   * worked and concludes it did not.
   */
  applyRevalidationTargets(
    { tags: [`cms:tutor-reviews:${row.tutorId}`], paths: [], reason: "review moderated" },
    { expireNow: true },
  );
  revalidatePath(REVIEWS);
  revalidatePath(TEACHER_REVIEWS);

  // The tutor hears when a review goes live on their profile. After the commit;
  // `notifyUsers` never throws, and the lookup is caught for the same reason.
  if (decision.kind === "approve") {
    const tutor = await Promise.resolve()
      .then(() => prisma.tutor.findUnique({ where: { id: row.tutorId }, select: { userId: true } }))
      .catch(() => null);
    await notifyUsers(
      {
        kind: "review.published",
        title: `New ${row.rating}-star review published on your profile`,
        body: row.quote ? row.quote.slice(0, 200) : null,
        href: "/tutor/reviews",
        priority: "normal",
        subjectType: "TutorReview",
        subjectId: row.id,
      },
      [tutor?.userId],
    );
    await dispatchEvent({
      type: "review.published",
      subjectType: "TutorReview",
      subjectId: row.id,
      payload: { userIds: [tutor?.userId].filter(Boolean) as string[], tutorId: row.tutorId },
    }).catch(() => {});
  }

  return { ok: true, message: plan.auditSummary };
}

const requestSchema = z.object({
  sessionId: idSchema,
  reason: z.string({ message: "A reason is required." }).trim(),
});

/**
 * Ask a family for a review of one completed class.
 *
 * ## Why this creates a row and sends nothing
 *
 * The outbound mail path in this product goes through `sendGuardedEmail`
 * (`src/lib/notifications/send.ts`), which owns the kill switch, the
 * suppression list and both volume ceilings. A review-request campaign is the
 * highest-volume, lowest-urgency mail the platform would ever send — exactly
 * the traffic those guards exist for — and mailing around them would make the
 * whole guard inert for the one path most likely to damage the sending
 * reputation.
 *
 * Wiring a campaign through the guard properly means a queue, a worker and a
 * per-recipient delivery record, and that is Phase 6 automation work rather
 * than something to improvise here. So this action records an **eligible,
 * pending** request and sends nothing. The row is the asking; the delivery is
 * a separate, guarded job.
 *
 * That is a deliberate limit, not an oversight, and the surface says so rather
 * than implying mail went out.
 */
export async function requestReviewAction(form: FormData): Promise<ReviewActionResult> {
  const parsed = requestSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("reviews.moderate", input.reason || "Queued a review request");

    const session = await prisma.teachingSession.findUnique({
      where: { id: input.sessionId },
      select: { id: true, tutorId: true, status: true, studentId: true },
    });
    if (!session || !(await inTerritory(ctx, "tutor", session.tutorId))) {
      return { ok: false, error: "That class no longer exists." };
    }
    if (!session.studentId) {
      return { ok: false, error: "That class has no student attached, so there is nobody to ask." };
    }

    const [priorRequests, alreadyReviewed, recipient] = await Promise.all([
      /**
       * Every outstanding ask to this RECIPIENT, not just this tutor's.
       *
       * This read was scoped `{ tutorId, recipientId }`, which quietly turned
       * the per-family cooldown documented in `moderation.ts` into a per-tutor
       * one. A student who finished a term with three tutors could be asked by
       * all three on the same afternoon: each tutor's query returned an empty
       * list, each passed the check, and the family got three emails. The only
       * backstop was the per-address volume guard, which three mails do not
       * trip.
       *
       * Reading by recipient makes "we already asked this family" mean what it
       * says.
       */
      prisma.reviewRequest.findMany({
        where: { recipientId: session.studentId },
        select: { id: true, status: true, createdAt: true, sessionId: true },
      }),
      prisma.tutorReview.count({
        where: { tutorId: session.tutorId, authorUserId: session.studentId },
      }),
      prisma.user.findUnique({
        where: { id: session.studentId },
        select: { id: true, email: true },
      }),
    ]);

    /**
     * Consent, from the real source.
     *
     * My first version of this read a `User.marketingOptOutAt` column that
     * does not exist. The actual consent record in this product is Phase 7's
     * `EmailSuppression`: an address lands there from a hard bounce, a spam
     * complaint, or an operator putting it there, and `releasedAt` is set when
     * somebody deliberately lifted it.
     *
     * Asking a suppressed address for a review is the single worst mail this
     * platform could send — it is low-urgency, high-volume traffic aimed at
     * somebody who has already bounced or complained, which is how a sending
     * reputation dies. So an unreleased suppression is an opt-out.
     */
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

    const created = await mutateAs(ctx, {
      action: "review.request",
      entityType: "ReviewRequest",
      reason: input.reason,
      metadata: { tutorId: session.tutorId, sessionId: session.id, recipientId: session.studentId },
      run: async (tx) =>
        tx.reviewRequest.create({
          data: {
            tutorId: session.tutorId,
            recipientId: session.studentId,
            recipientEmail: recipient?.email ?? null,
            sessionId: session.id,
            status: "pending",
            /**
             * The single-use secret in the invitation link, so a parent can
             * answer without logging in.
             *
             * `randomBytes`, not a cuid and not a counter: this is a bearer
             * credential that attributes a review to an ask, and a guessable
             * one is a way to manufacture reviews for any tutor. 32 bytes of
             * CSPRNG, base64url, no padding.
             */
            token: randomBytes(32).toString("base64url"),
            /**
             * The token expires. `isRequestUsable` has always honoured
             * `expiresAt` and left the policy "to whoever creates the
             * request" — and no creator set one, so every invitation was a
             * permanently valid bearer credential. A link forwarded, or
             * sitting in a shared family inbox, would still authorise a
             * review attributed to that family and tutor years later.
             *
             * Ninety days: long enough for a delivery job that has not shipped
             * yet, short enough that a stale link stops working.
             */
            expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          },
          select: { id: true },
        }),
    });

    revalidatePath(REVIEWS);
    return {
      ok: true,
      message:
        `Request queued (${created.id}). Nothing has been emailed yet: the review-request run delivers it ` +
        `through the guarded mail path and the student's notifications. This click has not contacted the family.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** One campaign covers at most this many days of classes. */
const CAMPAIGN_DAYS = 92;

const campaignSchema = z.object({
  campaign: z
    .string({ message: "Name the campaign." })
    .trim()
    .min(3, { message: "Name the campaign in at least 3 characters, e.g. dec-2026-dp-cohort." })
    .max(60, { message: "Keep the campaign name under 60 characters." })
    .regex(/^[a-z0-9][a-z0-9-]*$/, { message: "Use lower-case letters, digits and hyphens, e.g. dec-2026-dp-cohort." })
    .refine((value) => value !== AFTER_CLASS_CAMPAIGN, {
      message: `"${AFTER_CLASS_CAMPAIGN}" is the label of the automatic after-class asks. Pick another name.`,
    }),
  from: z.string({ message: "Pick the first day." }).regex(DAY_PATTERN, { message: "Pick the first day." }),
  to: z.string({ message: "Pick the last day." }).regex(DAY_PATTERN, { message: "Pick the last day." }),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, { message: "Give a reason of at least 8 characters. It goes on the audit row." }),
});

/**
 * A review-request campaign: ask every family whose class was completed in a
 * date range (India days), under the same rules as a single ask.
 *
 * Writes pending rows under one campaign label with one audit row; the
 * review-request run (`sweepReviewRequests`) delivers them a batch at a time
 * through the guarded mail path, so a large campaign cannot flood anybody.
 */
export async function runReviewCampaignAction(form: FormData): Promise<ReviewActionResult> {
  const parsed = campaignSchema.safeParse({
    campaign: form.get("campaign") ?? "",
    from: form.get("from") ?? "",
    to: form.get("to") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  try {
    const ctx = await requireConfirmed("reviews.moderate", input.reason);

    const from = fromZone({ date: input.from, time: "00:00" }, DEFAULT_TIMEZONE);
    const lastDay = fromZone({ date: input.to, time: "00:00" }, DEFAULT_TIMEZONE);
    if (!from || !lastDay) return { ok: false, error: "Those are not real days. Pick them again." };
    const to = new Date(lastDay.getTime() + DAY_MS);
    const now = new Date();
    if (to <= from) return { ok: false, error: "The last day is before the first day." };
    if (to.getTime() - from.getTime() > CAMPAIGN_DAYS * DAY_MS) {
      return { ok: false, error: `Keep one campaign to ${CAMPAIGN_DAYS} days of classes or fewer.` };
    }
    if (from > now) return { ok: false, error: "That range has not happened yet. A campaign asks about finished classes." };

    // A territory-scoped operator asks only the families of tutors in their territory.
    const scope = scopeWhere(ctx, "reviews") as Prisma.TeachingSessionWhereInput | null;
    const draft = await draftReviewCampaign({ campaign: input.campaign, from, to, requestedById: ctx.userId, now, scope });
    const capped =
      draft.scanned >= CAMPAIGN_SCAN
        ? ` Only the newest ${CAMPAIGN_SCAN} classes in that range were read; run a narrower range for the rest.`
        : "";
    if (draft.data.length === 0) {
      return {
        ok: false,
        error: `Nobody to ask: ${draft.scanned} completed classes in that range, ${describeSkips(draft.skipped)}.${capped}`,
      };
    }

    await mutateAs(ctx, {
      action: "review.campaign",
      entityType: "ReviewRequest",
      entityId: input.campaign,
      reason: input.reason,
      metadata: {
        campaign: input.campaign,
        from: input.from,
        to: input.to,
        queued: draft.data.length,
        scanned: draft.scanned,
        skipped: draft.skipped,
      },
      run: async (tx) => tx.reviewRequest.createMany({ data: draft.data }),
    });

    revalidatePath(REVIEWS);
    return {
      ok: true,
      message:
        `Queued ${draft.data.length} review invitations as "${input.campaign}" from ${draft.scanned} completed classes ` +
        `(${describeSkips(draft.skipped)}). Nothing has been emailed by this click: the review-request run sends ` +
        `them a batch at a time through the guarded mail path, with an in-app notice.${capped}`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
