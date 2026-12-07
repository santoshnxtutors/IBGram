import "server-only";

import { prisma } from "@/lib/db";

import {
  DEFAULT_FRAUD_THRESHOLDS,
  assessFraud,
  isReviewModerationStatus,
  needsDecision,
  sortModerationQueue,
  type FraudAssessment,
  type ReviewForModeration,
  type ReviewPeer,
  type SessionAnchor,
} from "@/lib/reviews/moderation";

import { isMissingTableError } from "./access";
import { isMissingColumnError } from "./sessions";

/**
 * The moderation queue, loaded.
 *
 * The rules live in `src/lib/reviews/moderation.ts` and are pure. This file is
 * the only part that knows about Prisma, which is why the fraud scan can be
 * tested against fixtures and this can be tested against a fake client.
 *
 * ## Why the loader does the fraud scan rather than the page
 *
 * The scan needs three populations per review — the author's other reviews,
 * the tutor's other reviews, and the class the review claims to be about — and
 * fetching those per row from a component is the N+1 that makes a queue page
 * take nine seconds. They are fetched once here, in bulk, and indexed.
 */

export const REVIEW_QUEUE_CAP = 200;

export type ReviewQueueRow = ReviewForModeration & {
  tutorName: string;
  tutorSlug: string;
  authorEmail: string | null;
  fraud: FraudAssessment;
  needsDecision: boolean;
};

export type ReviewQueue = {
  rows: ReviewQueueRow[];
  /** True counts, before the display cap — see the note in `deploy-gap.ts`. */
  totalPending: number;
  totalFlagged: number;
  capped: boolean;
  /** Set when migration 003 has not run; the page says so instead of 500ing. */
  unavailable: boolean;
};

const EMPTY: ReviewQueue = {
  rows: [],
  totalPending: 0,
  totalFlagged: 0,
  capped: false,
  unavailable: true,
};

/** `ContentStatus` is a Prisma enum; anything unrecognised is treated as draft. */
function statusOf(value: unknown): ReviewForModeration["status"] {
  return isReviewModerationStatus(value) ? value : "draft";
}

export async function loadReviewQueue(): Promise<ReviewQueue> {
  try {
    /**
     * Everything awaiting a decision, newest first, plus the context the fraud
     * scan needs.
     *
     * `take` is a cap and `totalPending` is the true count, deliberately: a
     * truncated queue that reads as complete is the specific failure the
     * sessions ledger had, and an operator who believes they have cleared the
     * queue when 400 rows are hidden is worse off than one who sees a banner.
     */
    const [pending, totalPending] = await Promise.all([
      prisma.tutorReview.findMany({
        where: { status: { in: ["draft", "review"] } },
        orderBy: [{ createdAt: "asc" }],
        take: REVIEW_QUEUE_CAP,
        select: {
          id: true,
          tutorId: true,
          authorName: true,
          rating: true,
          quote: true,
          status: true,
          createdAt: true,
          authorUserId: true,
          sessionId: true,
          moderatedAt: true,
          rejectionReason: true,
          replyBody: true,
          tutor: { select: { displayName: true, slug: true } },
          authorUser: { select: { email: true } },
        },
      }),
      prisma.tutorReview.count({ where: { status: { in: ["draft", "review"] } } }),
    ]);

    if (pending.length === 0) {
      return { rows: [], totalPending, totalFlagged: 0, capped: false, unavailable: false };
    }

    /**
     * The three context populations, in bulk.
     *
     * Author history is scoped to the authors we actually have, tutor history
     * to the tutors in the queue, and the sessions to the ids the reviews
     * point at. A review with no `authorUserId` contributes nothing to the
     * first set, which is correct: a staff-typed row has no author account and
     * `isStaffEntered` is what stops it being flagged for that.
     */
    const authorIds = [...new Set(pending.map((r) => r.authorUserId).filter((id): id is string => Boolean(id)))];
    const tutorIds = [...new Set(pending.map((r) => r.tutorId))];
    const sessionIds = [...new Set(pending.map((r) => r.sessionId).filter((id): id is string => Boolean(id)))];

    const [authorRows, tutorRows, sessionRows] = await Promise.all([
      authorIds.length > 0
        ? prisma.tutorReview.findMany({
            where: { authorUserId: { in: authorIds } },
            select: { id: true, tutorId: true, rating: true, quote: true, createdAt: true, authorUserId: true },
          })
        : Promise.resolve([]),
      prisma.tutorReview.findMany({
        where: { tutorId: { in: tutorIds } },
        orderBy: { createdAt: "desc" },
        // A window, not the whole history: the burst and near-duplicate checks
        // only look at recent neighbours, and an unbounded read grows without
        // limit on the tutors whose queue is opened most.
        take: 500,
        select: { id: true, tutorId: true, rating: true, quote: true, createdAt: true, authorUserId: true },
      }),
      sessionIds.length > 0
        ? prisma.teachingSession.findMany({
            where: { id: { in: sessionIds } },
            select: { id: true, tutorId: true, status: true, studentId: true },
          })
        : Promise.resolve([]),
    ]);

    const byAuthor = new Map<string, ReviewPeer[]>();
    for (const row of authorRows) {
      if (!row.authorUserId) continue;
      const list = byAuthor.get(row.authorUserId) ?? [];
      list.push(row);
      byAuthor.set(row.authorUserId, list);
    }

    const byTutor = new Map<string, ReviewPeer[]>();
    for (const row of tutorRows) {
      const list = byTutor.get(row.tutorId) ?? [];
      list.push(row);
      byTutor.set(row.tutorId, list);
    }

    const bySession = new Map<string, SessionAnchor>();
    for (const row of sessionRows) bySession.set(row.id, row);

    const rows: ReviewQueueRow[] = pending.map((row) => {
      const review: ReviewForModeration = {
        id: row.id,
        tutorId: row.tutorId,
        authorName: row.authorName,
        rating: row.rating,
        quote: row.quote,
        status: statusOf(row.status),
        createdAt: row.createdAt,
        authorUserId: row.authorUserId,
        sessionId: row.sessionId,
        moderatedAt: row.moderatedAt,
        rejectionReason: row.rejectionReason,
        replyBody: row.replyBody,
      };

      return {
        ...review,
        tutorName: row.tutor.displayName,
        tutorSlug: row.tutor.slug,
        authorEmail: row.authorUser?.email ?? null,
        fraud: assessFraud({
          review,
          session: row.sessionId ? bySession.get(row.sessionId) ?? null : null,
          // The review's own row is excluded from both histories: a quote is
          // always a perfect near-duplicate of itself, and leaving it in would
          // flag every single review in the queue.
          authorHistory: (row.authorUserId ? byAuthor.get(row.authorUserId) ?? [] : []).filter(
            (peer) => peer.id !== row.id,
          ),
          tutorHistory: (byTutor.get(row.tutorId) ?? []).filter((peer) => peer.id !== row.id),
          thresholds: DEFAULT_FRAUD_THRESHOLDS,
        }),
        needsDecision: needsDecision(review),
      };
    });

    return {
      rows: sortModerationQueue(rows),
      totalPending,
      totalFlagged: rows.filter((row) => row.fraud.signals.length > 0).length,
      capped: totalPending > pending.length,
      unavailable: false,
    };
  } catch (error) {
    /**
     * `rejectionReason`, `replyBody`, `authorUserId` and `sessionId` all arrive
     * with migration 003. Selecting one on a database where it has not run
     * raises **P2022** — the table exists, the column does not — which is a
     * different code from the P2021 a missing table raises.
     *
     * Without both, this page 500s on every environment that has not migrated,
     * which includes production until somebody runs the file.
     */
    if (isMissingTableError(error) || isMissingColumnError(error)) return EMPTY;
    throw error;
  }
}

/** One review, for the detail panel. Same P2022 guard, same reason. */
export async function loadReviewForDecision(id: string): Promise<ReviewQueueRow | null> {
  const queue = await loadReviewQueue();
  return queue.rows.find((row) => row.id === id) ?? null;
}
