/**
 * Which families to ask for a review, out of a batch of completed classes.
 *
 * Pure, like `./moderation`: the after-class sweep and the admin campaign both
 * read rows and hand them here, so the rule about who is asked is one function
 * with tests rather than two loops that drift apart.
 *
 * Every refusal is `canRequestReview`'s own (opted out, already reviewed,
 * already asked about this class, an ask still outstanding, the per-family
 * cooldown). The one rule added here is the sweep's: a student-tutor pair that
 * has been asked once, by anybody, is never asked again automatically. An
 * operator can still re-ask through a campaign, which leaves `oncePerPair` off.
 */

import { canRequestReview, type ReviewRequestPeer, type ReviewRequestStatus } from "./moderation";

export type AskSession = {
  id: string;
  tutorId: string;
  studentId: string;
  status: string;
  scheduledAt: Date;
};

/** An earlier ask to one of these students, about any tutor. */
export type AskPrior = ReviewRequestPeer & { tutorId: string; recipientId: string };

export type AskPlanInput = {
  sessions: readonly AskSession[];
  priors: readonly AskPrior[];
  /** `pairKey(studentId, tutorId)` for every pair where the student already reviewed the tutor. */
  reviewedPairs: ReadonlySet<string>;
  /** Student ids whose address is suppressed. */
  optedOut: ReadonlySet<string>;
  now: Date;
  oncePerPair: boolean;
  /** Most asks this plan may create. */
  limit: number;
};

export type AskPlan = {
  /** The class each ask is about: the pair's most recent completed one. */
  asks: AskSession[];
  /** Why the others were not asked, with how many each. */
  skipped: Array<{ reason: string; count: number }>;
};

export const pairKey = (studentId: string, tutorId: string) => `${studentId}:${tutorId}`;

const STATUSES: ReadonlySet<string> = new Set<ReviewRequestStatus>([
  "pending",
  "sent",
  "opened",
  "submitted",
  "expired",
  "cancelled",
]);

/** A status this build does not know reads as outstanding, the cautious side for "do not nag". */
export function requestStatus(value: string): ReviewRequestStatus {
  return STATUSES.has(value) ? (value as ReviewRequestStatus) : "pending";
}

export function planReviewAsks(input: AskPlanInput): AskPlan {
  // Newest first, so each pair is asked about the class they remember best.
  const latest = new Map<string, AskSession>();
  for (const session of [...input.sessions].sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())) {
    const key = pairKey(session.studentId, session.tutorId);
    if (!latest.has(key)) latest.set(key, session);
  }

  const byRecipient = new Map<string, ReviewRequestPeer[]>();
  const askedPairs = new Set<string>();
  for (const prior of input.priors) {
    askedPairs.add(pairKey(prior.recipientId, prior.tutorId));
    byRecipient.set(prior.recipientId, [...(byRecipient.get(prior.recipientId) ?? []), prior]);
  }

  const asks: AskSession[] = [];
  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);

  for (const [key, session] of latest) {
    if (input.oncePerPair && askedPairs.has(key)) {
      skip("This student was already asked about this tutor once.");
      continue;
    }

    const verdict = canRequestReview({
      session,
      priorRequests: byRecipient.get(session.studentId) ?? [],
      alreadyReviewed: input.reviewedPairs.has(key),
      optedOut: input.optedOut.has(session.studentId),
      now: input.now,
    });
    if (!verdict.eligible) {
      skip(verdict.reason);
      continue;
    }

    if (asks.length >= input.limit) {
      skip("Over the limit for one batch; the next batch picks it up.");
      continue;
    }

    asks.push(session);
    // Outstanding from here on: a second tutor of the same student waits, so
    // one family never gets two asks from one batch.
    byRecipient.set(session.studentId, [
      ...(byRecipient.get(session.studentId) ?? []),
      { id: `planned:${key}`, status: "pending", createdAt: input.now, sessionId: session.id },
    ]);
  }

  return { asks, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
}

/** "3 skipped: 2 already reviewed this tutor, 1 opted out" — for an operator's result line. */
export function describeSkips(skipped: AskPlan["skipped"]): string {
  const total = skipped.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return "none skipped";
  return `${total} skipped: ${skipped.map((entry) => `${entry.count} × ${entry.reason.replace(/\.$/, "")}`).join("; ")}`;
}
