import "server-only";

import { createHash, randomBytes } from "node:crypto";

import type { Curriculum, Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";
import { automationEmail } from "@/lib/emails";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { effectiveChannels } from "@/lib/notifications/types";
import { notifyUsers } from "@/lib/notify/user";

import { pairKey, planReviewAsks, requestStatus, type AskPrior } from "./asks";
import { isRequestUsable, summariseCampaign } from "./moderation";

/**
 * Review requests: asking after a class, delivering the ask, and the signed
 * link that lets the family answer without signing in.
 *
 * The link's token is the request's own `token` column: 32 bytes of CSPRNG,
 * looked up rather than decoded, so it can be revoked (cancel the row), it
 * expires (`expiresAt`), and it works once (the submit claims the row with a
 * compare-and-swap). A token that fails any of those is refused, and the form
 * falls back to an ordinary moderated review.
 */

const SITE = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

/** The batch label automatic asks carry, so the admin board shows them as one campaign. */
export const AFTER_CLASS_CAMPAIGN = "after-class";

/** How long a delivered link works. */
export const LINK_DAYS = 30;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Classes older than this are not asked about: a review of a class from months ago helps nobody. */
const LOOKBACK_MS = 7 * DAY;
/** A class has to be over (and the family home) before we ask. */
const SETTLE_MS = 2 * HOUR;
/** Completed classes read per run, asks created per run, asks delivered per run. */
const SCAN = 300;
const CREATE_PER_RUN = 50;
const SEND_PER_RUN = 25;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;

const LIVE: string[] = ["pending", "sent", "opened"];

export const newReviewToken = () => randomBytes(32).toString("base64url");

/**
 * The id an automatic ask is written under: one per student-tutor pair.
 *
 * Two overlapping runs that both decide to ask the same pair collide on the
 * primary key, so "never repeated" holds in the database and not only in the
 * read before the write.
 */
export function afterClassRequestId(studentId: string, tutorId: string): string {
  return `rra_${createHash("sha256").update(pairKey(studentId, tutorId)).digest("base64url").slice(0, 24)}`;
}

export function reviewLink(slug: string, token: string, absolute: boolean): string {
  const path = `/review/${encodeURIComponent(slug)}/?t=${encodeURIComponent(token)}`;
  return absolute ? `${SITE}${path}` : path;
}

const notMigrated = (error: unknown) => isMissingTableError(error) || isMissingColumnError(error);

/* ────────────────────────────────────────────────────────────────────────────
 * Who to ask: shared by the sweep and the admin campaign
 * ──────────────────────────────────────────────────────────────────────────── */

type CompletedClass = { id: string; tutorId: string; studentId: string | null; status: string; scheduledAt: Date };

/**
 * The facts `planReviewAsks` needs about the students in these classes: every
 * earlier ask to them, which tutors they have reviewed, which addresses are
 * suppressed, and their email.
 */
async function askFacts(classes: readonly CompletedClass[]) {
  const sessions = classes.flatMap((row) => (row.studentId ? [{ ...row, studentId: row.studentId }] : []));
  const students = [...new Set(sessions.map((row) => row.studentId))];
  if (students.length === 0) {
    return { sessions, priors: [], reviewedPairs: new Set<string>(), optedOut: new Set<string>(), emails: new Map<string, string>() };
  }

  const [priorRows, reviewed, users] = await Promise.all([
    prisma.reviewRequest.findMany({
      where: { recipientId: { in: students } },
      select: { id: true, status: true, createdAt: true, sessionId: true, tutorId: true, recipientId: true },
    }),
    prisma.tutorReview.findMany({
      where: { authorUserId: { in: students } },
      select: { tutorId: true, authorUserId: true },
    }),
    prisma.user.findMany({ where: { id: { in: students }, deletedAt: null }, select: { id: true, email: true } }),
  ]);

  const emails = new Map(users.map((user) => [user.id, user.email.trim().toLowerCase()]));
  const suppressed = await prisma.emailSuppression.findMany({
    where: { address: { in: [...emails.values()] }, releasedAt: null },
    select: { address: true },
  });
  const blocked = new Set(suppressed.map((row) => row.address));

  const priors: AskPrior[] = priorRows.flatMap((row) =>
    row.recipientId
      ? [{ ...row, recipientId: row.recipientId, status: requestStatus(row.status) }]
      : [],
  );

  return {
    // A deleted account is nobody to ask.
    sessions: sessions.filter((row) => emails.has(row.studentId)),
    priors,
    reviewedPairs: new Set(
      reviewed.flatMap((row) => (row.authorUserId ? [pairKey(row.authorUserId, row.tutorId)] : [])),
    ),
    optedOut: new Set([...emails].filter(([, address]) => blocked.has(address)).map(([id]) => id)),
    emails,
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * The sweep
 * ──────────────────────────────────────────────────────────────────────────── */

export type ReviewSweepResult =
  | { state: "not-migrated" }
  | { state: "ran"; asked: number; skipped: number; sent: number; cancelled: number; expired: number; failed: number };

/**
 * Ask after completed classes, deliver what is pending, expire what is stale.
 *
 * Safe every five minutes: an ask is keyed per pair (`afterClassRequestId`),
 * delivery claims each row before it sends, and every step is bounded. One bad
 * row is counted in `failed` and never stops the rest. Missing tables answer
 * `not-migrated` instead of throwing every tick.
 */
export async function sweepReviewRequests(now: Date): Promise<ReviewSweepResult> {
  try {
    const result = { asked: 0, skipped: 0, sent: 0, cancelled: 0, expired: 0, failed: 0 };

    const expired = await prisma.reviewRequest.updateMany({
      where: { status: { in: LIVE }, expiresAt: { lte: now } },
      data: { status: "expired" },
    });
    result.expired = expired.count;

    await askAfterClasses(now, result);
    await deliverPending(now, result);

    return { state: "ran", ...result };
  } catch (error) {
    if (notMigrated(error)) return { state: "not-migrated" };
    throw error;
  }
}

async function askAfterClasses(now: Date, result: { asked: number; skipped: number; failed: number }) {
  const classes = await prisma.teachingSession.findMany({
    where: {
      status: "completed",
      studentId: { not: null },
      scheduledAt: { gte: new Date(now.getTime() - LOOKBACK_MS), lte: new Date(now.getTime() - SETTLE_MS) },
      tutor: { deletedAt: null },
    },
    orderBy: { scheduledAt: "desc" },
    take: SCAN,
    select: { id: true, tutorId: true, studentId: true, status: true, scheduledAt: true },
  });
  if (classes.length === 0) return;

  const facts = await askFacts(classes);
  const plan = planReviewAsks({ ...facts, now, oncePerPair: true, limit: CREATE_PER_RUN });
  result.skipped += plan.skipped.reduce((sum, entry) => sum + entry.count, 0);

  for (const ask of plan.asks) {
    try {
      await prisma.reviewRequest.create({
        data: {
          id: afterClassRequestId(ask.studentId, ask.tutorId),
          tutorId: ask.tutorId,
          recipientId: ask.studentId,
          recipientEmail: facts.emails.get(ask.studentId) ?? null,
          sessionId: ask.id,
          campaign: AFTER_CLASS_CAMPAIGN,
          status: "pending",
          token: newReviewToken(),
        },
        select: { id: true },
      });
      result.asked += 1;
    } catch (error) {
      if (notMigrated(error)) throw error;
      // P2002 is an overlapping run that asked first: the pair is asked, which is the point.
      if ((error as { code?: unknown })?.code !== "P2002") {
        result.failed += 1;
        console.error(`[reviews] could not ask ${ask.studentId} about tutor ${ask.tutorId}:`, error);
      }
    }
  }
}

async function deliverPending(now: Date, result: { sent: number; cancelled: number; failed: number }) {
  const due = await prisma.reviewRequest.findMany({
    where: { status: "pending", channel: "email" },
    orderBy: { createdAt: "asc" },
    take: SEND_PER_RUN,
    select: {
      id: true,
      token: true,
      expiresAt: true,
      recipientId: true,
      tutor: { select: { slug: true, displayName: true, deletedAt: true } },
      recipient: { select: { email: true, firstName: true, lastName: true, deletedAt: true } },
      session: { select: { subject: true } },
    },
  });

  for (const row of due) {
    try {
      const outcome = await deliverOne(row, now);
      if (outcome !== "raced") result[outcome] += 1;
    } catch (error) {
      if (notMigrated(error)) throw error;
      result.failed += 1;
      console.error(`[reviews] could not deliver review request ${row.id}:`, error);
    }
  }
}

type DueRow = {
  id: string;
  token: string;
  expiresAt: Date | null;
  recipientId: string | null;
  tutor: { slug: string; displayName: string; deletedAt: Date | null };
  recipient: { email: string; firstName: string | null; lastName: string | null; deletedAt: Date | null } | null;
  session: { subject: string } | null;
};

async function deliverOne(row: DueRow, now: Date): Promise<"sent" | "cancelled" | "failed" | "raced"> {
  const cancel = async () => {
    await prisma.reviewRequest.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "cancelled" } });
    return "cancelled" as const;
  };

  if (!row.recipientId || !row.recipient || row.recipient.deletedAt || row.tutor.deletedAt) return cancel();

  // The recipient's own setting for this event: absent follows the default
  // (in-app and email), an empty list is an opt-out and ends the ask.
  const preference = await prisma.notificationPreference
    .findUnique({
      where: { userId_eventType: { userId: row.recipientId, eventType: "review.requested" } },
      select: { channels: true },
    })
    .catch((error: unknown) => {
      // No preferences table yet means nobody has set one.
      if (notMigrated(error)) return null;
      throw error;
    });
  const channels = effectiveChannels({
    ruleChannels: ["inapp", "email"],
    preferenceChannels: preference?.channels,
    priority: "normal",
  });
  if (!channels.includes("inapp") && !channels.includes("email")) return cancel();

  const expiresAt = row.expiresAt ?? new Date(now.getTime() + LINK_DAYS * DAY);
  const claimed = await prisma.reviewRequest.updateMany({
    where: { id: row.id, status: "pending" },
    data: { status: "sent", sentAt: now, expiresAt },
  });
  // Another run claimed it first; it is that run's to send.
  if (claimed.count === 0) return "raced";

  const tutorName = row.tutor.displayName;
  const subject = row.session?.subject ?? null;
  const name = [row.recipient.firstName, row.recipient.lastName].filter(Boolean).join(" ").trim();

  const inapp = channels.includes("inapp")
    ? await notifyUsers(
        {
          kind: "review.requested",
          title: `How was your ${subject ? `${subject} ` : ""}class with ${tutorName}?`,
          body: "A star rating and a couple of sentences. The link opens the form ready to fill in, no sign-in needed.",
          href: reviewLink(row.tutor.slug, row.token, false),
          priority: "normal",
          subjectType: "ReviewRequest",
          subjectId: row.id,
        },
        [row.recipientId],
      )
    : null;

  const mail = channels.includes("email")
    ? await sendGuardedEmail({
        eventType: "review.requested",
        to: row.recipient.email,
        templateKey: "review.requested",
        ...automationEmail({
          // Fixed: `emailLayout` puts the heading into the HTML unescaped, and
          // the tutor's name is text the tutor typed. The paragraphs are escaped.
          heading: "How was your class?",
          greetingName: name || null,
          paragraphs: [
            `You recently had ${subject ? `a ${subject} class` : "a class"} with ${tutorName} on IB Gram. If you have a minute, a short review helps other families choose well, and your tutor reads every one.`,
            `The button opens the review form with your class already attached, so there is nothing to sign in to. The link works once and stops working in ${Math.max(1, Math.round((expiresAt.getTime() - now.getTime()) / DAY))} days.`,
          ],
          cta: { href: reviewLink(row.tutor.slug, row.token, true), label: "Write my review" },
        }),
        // A header, not HTML: the name is safe here.
        subject: `How was your class with ${tutorName}?`,
      })
    : null;

  const inappOk = inapp !== null && inapp.error === null;
  // "queued" is the hourly cap holding it: the drain sends it later.
  const mailOk = mail !== null && (mail.ok || mail.status === "queued");
  if (inappOk || mailOk) return "sent";

  // Neither channel took it. Back to pending, so the next run tries again.
  await prisma.reviewRequest.updateMany({
    where: { id: row.id, status: "sent" },
    data: { status: "pending", sentAt: null },
  });
  return "failed";
}

/* ────────────────────────────────────────────────────────────────────────────
 * The admin campaign
 * ──────────────────────────────────────────────────────────────────────────── */

export const CAMPAIGN_SCAN = 1000;
export const CAMPAIGN_MAX = 300;

export type CampaignDraft = {
  data: Array<{
    tutorId: string;
    recipientId: string;
    recipientEmail: string | null;
    sessionId: string;
    campaign: string;
    status: "pending";
    token: string;
    expiresAt: Date;
    requestedById: string;
  }>;
  skipped: Array<{ reason: string; count: number }>;
  scanned: number;
};

/**
 * The asks a campaign over completed classes in [from, to) would create.
 *
 * Read-only: the caller writes `data` with its audit row. Each student is asked
 * about their most recent class with each tutor, under every rule
 * `canRequestReview` holds, and never twice in one campaign. `scope` narrows it
 * to the classes of tutors in the operator's territory (`scopeWhere(ctx, "reviews")`).
 */
export async function draftReviewCampaign(input: {
  campaign: string;
  from: Date;
  to: Date;
  requestedById: string;
  now: Date;
  scope?: Prisma.TeachingSessionWhereInput | null;
}): Promise<CampaignDraft> {
  const classes = await prisma.teachingSession.findMany({
    where: {
      status: "completed",
      studentId: { not: null },
      scheduledAt: { gte: input.from, lt: input.to },
      tutor: { deletedAt: null },
      ...(input.scope ? { AND: [input.scope] } : {}),
    },
    orderBy: { scheduledAt: "desc" },
    take: CAMPAIGN_SCAN,
    select: { id: true, tutorId: true, studentId: true, status: true, scheduledAt: true },
  });

  const facts = await askFacts(classes);
  const plan = planReviewAsks({ ...facts, now: input.now, oncePerPair: false, limit: CAMPAIGN_MAX });
  const expiresAt = new Date(input.now.getTime() + LINK_DAYS * DAY);

  return {
    data: plan.asks.map((ask) => ({
      tutorId: ask.tutorId,
      recipientId: ask.studentId,
      recipientEmail: facts.emails.get(ask.studentId) ?? null,
      sessionId: ask.id,
      campaign: input.campaign,
      status: "pending" as const,
      token: newReviewToken(),
      expiresAt,
      requestedById: input.requestedById,
    })),
    skipped: plan.skipped,
    scanned: classes.length,
  };
}

export type CampaignRow = ReturnType<typeof summariseCampaign> & { campaign: string; lastQueuedAt: Date };

/**
 * Every campaign's outcome, newest first, or null before the table exists.
 *
 * ponytail: reads the newest 5,000 asks and counts in memory; a `groupBy` when
 * the table outgrows that.
 */
export async function loadReviewCampaigns(): Promise<CampaignRow[] | null> {
  let rows: Array<{ campaign: string | null; status: string; createdAt: Date; id: string; sessionId: string | null }>;
  try {
    rows = await prisma.reviewRequest.findMany({
      where: { campaign: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 5000,
      select: { id: true, campaign: true, status: true, createdAt: true, sessionId: true },
    });
  } catch (error) {
    if (notMigrated(error)) return null;
    throw error;
  }

  // Rows arrive newest first, so a campaign's first row is its latest ask.
  const groups = new Map<string, { lastQueuedAt: Date; members: typeof rows }>();
  for (const row of rows) {
    if (!row.campaign) continue;
    const group = groups.get(row.campaign) ?? { lastQueuedAt: row.createdAt, members: [] };
    group.members.push(row);
    groups.set(row.campaign, group);
  }

  return [...groups].map(([campaign, { lastQueuedAt, members }]) => ({
    campaign,
    lastQueuedAt,
    ...summariseCampaign(members.map((member) => ({ ...member, status: requestStatus(member.status) }))),
  }));
}

/* ────────────────────────────────────────────────────────────────────────────
 * The link
 * ──────────────────────────────────────────────────────────────────────────── */

export type ReviewInvite =
  | { state: "ready"; token: string; name: string; classLabel: string | null }
  | { state: "unusable"; reason: string };

const LINK_INVALID =
  "This review link is not valid for this tutor. You can still leave a review below; our team checks it like any other.";
const LINK_STALE =
  "This review link has expired or was cancelled. You can still leave a review below; our team checks it like any other.";
const LINK_USED = "This link has already been used. Thank you, your review is with our team.";

/**
 * The invitation behind `?t=`, for the review page; marks it opened.
 *
 * Null when the table does not exist yet, so the page renders the plain form.
 */
export async function openReviewInvite(token: string, tutorId: string, now: Date): Promise<ReviewInvite | null> {
  if (!TOKEN_SHAPE.test(token)) return { state: "unusable", reason: LINK_INVALID };

  try {
    const row = await prisma.reviewRequest.findUnique({
      where: { token },
      select: {
        id: true,
        tutorId: true,
        status: true,
        expiresAt: true,
        recipient: { select: { firstName: true, lastName: true } },
        session: { select: { subject: true } },
      },
    });
    if (!row || row.tutorId !== tutorId) return { state: "unusable", reason: LINK_INVALID };

    const status = requestStatus(row.status);
    if (status === "submitted") return { state: "unusable", reason: LINK_USED };
    if (!isRequestUsable({ status, expiresAt: row.expiresAt }, now)) return { state: "unusable", reason: LINK_STALE };

    await prisma.reviewRequest.updateMany({
      where: { id: row.id, status: { in: ["pending", "sent"] } },
      data: { status: "opened", openedAt: now },
    });

    return {
      state: "ready",
      token,
      name: [row.recipient?.firstName, row.recipient?.lastName].filter(Boolean).join(" ").trim(),
      classLabel: row.session?.subject ?? null,
    };
  } catch (error) {
    if (notMigrated(error)) return null;
    throw error;
  }
}

export type InvitedReview = {
  authorName: string;
  authorRole: string | null;
  location: string | null;
  curriculum: Curriculum | null;
  rating: number;
  quote: string;
};

class LinkSpent extends Error {}

/**
 * File a review through its invitation: attributed to the invited student and
 * anchored to the class, which is what makes it a verified review in the
 * moderation queue. The ask is claimed in the same transaction, so a link
 * submits once however many tabs press Send.
 */
export async function submitInvitedReview(input: {
  token: string;
  tutorId: string;
  review: InvitedReview;
  now: Date;
}): Promise<{ ok: true; reviewId: string } | { ok: false; status: 404 | 410; error: string }> {
  if (!TOKEN_SHAPE.test(input.token)) return { ok: false, status: 404, error: LINK_INVALID };

  const row = await prisma.reviewRequest.findUnique({
    where: { token: input.token },
    select: { id: true, tutorId: true, status: true, expiresAt: true, recipientId: true, sessionId: true },
  });
  if (!row || row.tutorId !== input.tutorId) return { ok: false, status: 404, error: LINK_INVALID };
  if (!isRequestUsable({ status: requestStatus(row.status), expiresAt: row.expiresAt }, input.now)) {
    return { ok: false, status: 410, error: row.status === "submitted" ? LINK_USED : LINK_STALE };
  }

  try {
    const reviewId = await prisma.$transaction(async (tx) => {
      const claimed = await tx.reviewRequest.updateMany({
        where: {
          id: row.id,
          status: { in: LIVE },
          OR: [{ expiresAt: null }, { expiresAt: { gt: input.now } }],
        },
        data: { status: "submitted", respondedAt: input.now },
      });
      if (claimed.count === 0) throw new LinkSpent();

      const review = await tx.tutorReview.create({
        data: {
          tutorId: input.tutorId,
          authorUserId: row.recipientId,
          sessionId: row.sessionId,
          ...input.review,
          status: "review",
        },
        select: { id: true },
      });
      await tx.reviewRequest.update({ where: { id: row.id }, data: { reviewId: review.id } });
      return review.id;
    });
    return { ok: true, reviewId };
  } catch (error) {
    if (error instanceof LinkSpent) return { ok: false, status: 410, error: LINK_USED };
    throw error;
  }
}
