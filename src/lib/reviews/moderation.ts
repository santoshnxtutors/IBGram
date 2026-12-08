/**
 * Reviews moderation: the queue's order, the fraud signals, and what a
 * decision is allowed to be.
 *
 * Pure. No Prisma, no `server-only`, no network, no clock of its own — "now"
 * is always passed in. That is not tidiness for its own sake: the fraud rules
 * are the part of this feature that can wrongly silence a real parent, so
 * every one of them has to be reachable from a test with hand-written inputs.
 *
 * The one rule that governs everything below: **fraud detection flags, it
 * never rejects.** A false positive that quietly buries a genuine review is a
 * worse failure than a fake review that stays up for a day, because the fake
 * one is visible and reversible and the buried one is neither. So every signal
 * carries its evidence, and the strongest thing this module will ever
 * recommend is that a human look.
 */

/** Mirrors Prisma's `ContentStatus`, restated so this module stays pure. */
export type ReviewModerationStatus = "draft" | "review" | "published" | "archived";

export const REVIEW_MODERATION_STATUSES: readonly ReviewModerationStatus[] = [
  "draft",
  "review",
  "published",
  "archived",
];

export function isReviewModerationStatus(value: unknown): value is ReviewModerationStatus {
  return (
    typeof value === "string" && (REVIEW_MODERATION_STATUSES as readonly string[]).includes(value)
  );
}

/** Mirrors the `status` strings on `ReviewRequest`. */
export type ReviewRequestStatus =
  | "pending"
  | "sent"
  | "opened"
  | "submitted"
  | "expired"
  | "cancelled";

/**
 * The slice of a review this module needs.
 *
 * A structural type rather than the Prisma row, so a caller can pass a
 * `select`ed subset and a test can pass an object literal. `null` and
 * `undefined` are both accepted for the nullable fields because Prisma returns
 * `null` and a partial `select` returns `undefined`, and a rule that treats
 * those two differently is a rule that breaks the first time somebody narrows
 * a query.
 */
export type ReviewForModeration = {
  id: string;
  tutorId: string;
  authorName: string;
  rating: number;
  quote: string;
  status: ReviewModerationStatus;
  createdAt: Date;
  /** Null for the staff-typed rows that predate submission. See `isStaffEntered`. */
  authorUserId?: string | null;
  /** The class it refers to. Null is the whole reason fraud detection exists. */
  sessionId?: string | null;
  moderatedAt?: Date | null;
  rejectionReason?: string | null;
  replyBody?: string | null;
};

/**
 * Was this typed in by staff rather than submitted by an account?
 *
 * The single most important distinction in this file. Every existing row in
 * `TutorReview` is staff-entered: somebody in the office transcribed what a
 * parent said. Those rows have no author account and no session, and if "no
 * session" alone were the fraud signal then the entire back catalogue would be
 * flagged as fraudulent the moment this ships.
 */
export function isStaffEntered(review: ReviewForModeration): boolean {
  return !review.authorUserId;
}

/** Has anybody made a call on this review yet? */
export function needsDecision(review: ReviewForModeration): boolean {
  if (review.moderatedAt) return false;
  // `published` and `archived` are decisions somebody took, even on a row that
  // predates `moderatedAt` existing. Only the two in-flight states are waiting.
  return review.status === "draft" || review.status === "review";
}

// ---------------------------------------------------------------------------
// The queue's order
// ---------------------------------------------------------------------------

/**
 * What an operator should see first.
 *
 * Three tiers, then oldest-first inside each:
 *
 *  1. **Submitted and undecided.** A real family wrote this and is waiting to
 *     see it appear. These are the only rows where delay is felt by somebody
 *     outside the office.
 *  2. **Staff-entered and undecided.** Content work. Nobody is waiting; it is
 *     a marketing page that is a little thinner than it could be.
 *  3. **Already decided.** Present so the board can show history, never ahead
 *     of something undecided.
 *
 * Inside a tier the order is FIFO — oldest `createdAt` first — and that is a
 * deliberate choice against sorting by fraud risk. Risk-first ordering means
 * the three suspicious rows sit at the top being re-read every day while a
 * clean review from three weeks ago is never reached. Risk belongs on the row
 * as a badge, which is what `assessFraud` is for; it does not belong in the
 * order.
 *
 * The final tiebreak is `id`, so the sort is total. Without it two rows
 * sharing a `createdAt` can swap places between requests, and a page-2 query
 * then skips a row that a page-1 query already skipped past — the classic way
 * a moderation queue loses an item nobody ever sees.
 */
export function queueTier(review: ReviewForModeration): 1 | 2 | 3 {
  if (!needsDecision(review)) return 3;
  return isStaffEntered(review) ? 2 : 1;
}

export function compareQueue(a: ReviewForModeration, b: ReviewForModeration): number {
  const tierDiff = queueTier(a) - queueTier(b);
  if (tierDiff !== 0) return tierDiff;

  const timeDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (timeDiff !== 0) return timeDiff;

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Sorted copy. Does not mutate its argument — the caller may be rendering it. */
export function sortModerationQueue<T extends ReviewForModeration>(reviews: readonly T[]): T[] {
  return [...reviews].sort(compareQueue);
}

/** One line of why this row is where it is, for the queue's own UI. */
export function describeQueuePosition(review: ReviewForModeration): string {
  switch (queueTier(review)) {
    case 1:
      return "Submitted by an account and awaiting a decision — someone is waiting on this.";
    case 2:
      return "Staff-entered and awaiting a decision. Nobody outside the office is waiting.";
    default:
      return review.moderatedAt
        ? "Already decided. Shown for history."
        : `Already ${review.status}. Shown for history.`;
  }
}

// ---------------------------------------------------------------------------
// Fraud signals
// ---------------------------------------------------------------------------

export type FraudSignalCode =
  /** Submitted by an account, but anchored to no completed class. */
  | "no_matching_session"
  /** Anchored to a class that belongs to a different tutor. */
  | "session_tutor_mismatch"
  /** One author, several unrelated tutors. */
  | "author_across_tutors"
  /** Many reviews for one tutor inside a short window. */
  | "tutor_burst"
  /** The quote is a copy, or near enough, of another review's. */
  | "duplicate_quote"
  /** A rating distribution with no variance at all across a meaningful sample. */
  | "uniform_ratings";

export const FRAUD_SIGNAL_LABELS: Record<FraudSignalCode, string> = {
  no_matching_session: "No matching completed class",
  session_tutor_mismatch: "Class belongs to another tutor",
  author_across_tutors: "Same author across unrelated tutors",
  tutor_burst: "Burst of reviews in a short window",
  duplicate_quote: "Duplicate or near-duplicate wording",
  uniform_ratings: "Implausibly uniform ratings",
};

/**
 * A signal, with the facts that produced it.
 *
 * `evidence` is a list of plain sentences, not a code or a score, and it is
 * not optional. An operator has to be able to disagree with a flag, and a bare
 * boolean gives them nothing to disagree with — "suspicious: true" is an
 * accusation, "three other reviews for this tutor arrived within 40 minutes,
 * here are their ids" is a fact they can go and check.
 */
export type FraudSignal = {
  code: FraudSignalCode;
  /** `low` is worth a glance, `high` means do not publish without checking. */
  severity: "low" | "medium" | "high";
  summary: string;
  evidence: string[];
};

/**
 * Tunable thresholds.
 *
 * Exported because every one of these is a guess about human behaviour, and
 * the right value is whatever stops producing false positives against this
 * business's actual review traffic. A family with three children legitimately
 * reviews three tutors; a tutor who finishes a term legitimately collects six
 * reviews in a week. These numbers will need moving, and they should be
 * movable without editing the rules.
 */
export type FraudThresholds = {
  /** Distinct tutors one author may review before it is worth a look. */
  maxTutorsPerAuthor: number;
  /** Reviews for one tutor inside `burstWindowHours` before it is a burst. */
  burstCount: number;
  burstWindowHours: number;
  /** Token overlap at or above which two quotes count as near-duplicates. */
  nearDuplicateRatio: number;
  /** Below this many tokens, only an exact match counts. Short praise collides by accident. */
  minTokensForNearDuplicate: number;
  /** Reviews needed before a flat rating distribution means anything. */
  minSampleForUniformity: number;
};

export const DEFAULT_FRAUD_THRESHOLDS: FraudThresholds = {
  // Three is a family with three children. Four distinct tutors from one
  // account is the point where it stops having an innocent explanation.
  maxTutorsPerAuthor: 3,
  burstCount: 3,
  burstWindowHours: 24,
  nearDuplicateRatio: 0.8,
  minTokensForNearDuplicate: 6,
  minSampleForUniformity: 5,
};

/** A sibling review, as the fraud scan needs it. */
export type ReviewPeer = {
  id: string;
  tutorId: string;
  rating: number;
  quote: string;
  createdAt: Date;
  authorUserId?: string | null;
};

/** The class a review claims to be about, as the fraud scan needs it. */
export type SessionAnchor = {
  id: string;
  tutorId: string;
  /** `TeachingSession.status`: "scheduled" | "completed" | "cancelled" | "no_show" | "rescheduled". */
  status: string;
  studentId?: string | null;
};

export type FraudScanInput = {
  review: ReviewForModeration;
  /** The class `review.sessionId` points at, or null when it does not point at one. */
  session?: SessionAnchor | null;
  /** Every other review by the same author. Empty when there is no author account. */
  authorHistory?: readonly ReviewPeer[];
  /** Other reviews for the same tutor, recent ones at least. */
  tutorHistory?: readonly ReviewPeer[];
  thresholds?: FraudThresholds;
};

/**
 * Normalise a quote for comparison.
 *
 * Case, punctuation and whitespace all gone, because "Great tutor!" and "great
 * tutor" are the same review submitted twice and a comparison that says
 * otherwise is useless. Curly quotes are folded too: a quote pasted from a
 * phone and the same quote pasted from a laptop differ only in apostrophe.
 */
export function normaliseQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[^a-z0-9']+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokens(text: string): Set<string> {
  const normalised = normaliseQuote(text);
  return new Set(normalised ? normalised.split(" ") : []);
}

/**
 * How alike two quotes are, 0 to 1.
 *
 * Jaccard overlap of the word sets. Deliberately not an edit distance: the
 * thing being caught is one review pasted into three forms with a word
 * changed, and word-set overlap catches that while being blind to the word
 * order shuffling that an edit distance would reward.
 *
 * ponytail: set overlap, O(n) per pair and O(n²) across a tutor's history.
 * Fine at a few hundred reviews. If the corpus reaches tens of thousands,
 * shingle and hash the quotes instead of comparing every pair.
 */
export function quoteSimilarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;

  return shared / (left.size + right.size - shared);
}

function hoursBetween(a: Date, b: Date): number {
  return Math.abs(a.getTime() - b.getTime()) / 3_600_000;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Every signal this schema can actually support, with its evidence.
 *
 * Returns an empty array when nothing fires. The order is by severity, so a
 * UI that shows only the first one shows the worst one.
 */
export function detectFraudSignals(input: FraudScanInput): FraudSignal[] {
  const { review } = input;
  const limits = input.thresholds ?? DEFAULT_FRAUD_THRESHOLDS;
  const signals: FraudSignal[] = [];

  // --- 1. Is there a class behind this at all? ---
  //
  // Only asked of submitted reviews. A staff-entered row has no session by
  // construction and flagging it would condemn the entire existing corpus.
  if (!isStaffEntered(review)) {
    if (!review.sessionId) {
      signals.push({
        code: "no_matching_session",
        severity: "high",
        summary: "Submitted by an account with no class attached.",
        evidence: [
          `Author account ${review.authorUserId} submitted this review.`,
          "No teaching session is linked, so there is no record of this account ever being taught by this tutor.",
          "A genuine review arriving through a campaign link always carries its session.",
        ],
      });
    } else if (input.session && input.session.tutorId !== review.tutorId) {
      signals.push({
        code: "session_tutor_mismatch",
        severity: "high",
        summary: "The linked class belongs to a different tutor.",
        evidence: [
          `Review is filed against tutor ${review.tutorId}.`,
          `Session ${input.session.id} was taught by tutor ${input.session.tutorId}.`,
          "Either the review was filed against the wrong tutor, or the anchor was chosen to make an unearned review look verified.",
        ],
      });
    } else if (input.session && input.session.status !== "completed") {
      signals.push({
        code: "no_matching_session",
        severity: "medium",
        summary: `The linked class is "${input.session.status}", not completed.`,
        evidence: [
          `Session ${input.session.id} has status "${input.session.status}".`,
          "A review of a class that was cancelled, missed or has not happened yet is a review of nothing.",
          "This is also what an honest mistake looks like — check whether the class simply was not marked off.",
        ],
      });
    }
  }

  // --- 2. One author, many unrelated tutors ---
  const history = input.authorHistory ?? [];
  if (review.authorUserId && history.length > 0) {
    const tutorIds = new Set<string>([review.tutorId]);
    for (const peer of history) tutorIds.add(peer.tutorId);

    if (tutorIds.size > limits.maxTutorsPerAuthor) {
      signals.push({
        code: "author_across_tutors",
        severity: "medium",
        summary: `This author has reviewed ${plural(tutorIds.size, "tutor", "tutors")}.`,
        evidence: [
          `Account ${review.authorUserId} has reviews against ${tutorIds.size} distinct tutors: ${[...tutorIds].join(", ")}.`,
          `The threshold is ${limits.maxTutorsPerAuthor}, set so that a parent with three children does not trip it.`,
          "A family that has genuinely used four tutors is entirely possible — check the sessions before concluding anything.",
        ],
      });
    }
  }

  // --- 3. A burst for one tutor ---
  const tutorHistory = input.tutorHistory ?? [];
  if (tutorHistory.length > 0) {
    const inWindow = tutorHistory.filter(
      (peer) =>
        peer.id !== review.id &&
        hoursBetween(peer.createdAt, review.createdAt) <= limits.burstWindowHours,
    );

    if (inWindow.length + 1 >= limits.burstCount) {
      const sorted = [...inWindow].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      signals.push({
        code: "tutor_burst",
        severity: "low",
        summary: `${inWindow.length + 1} reviews for this tutor within ${limits.burstWindowHours}h.`,
        evidence: [
          `Including this one, ${inWindow.length + 1} reviews for tutor ${review.tutorId} arrived inside ${limits.burstWindowHours} hours.`,
          `Others: ${sorted.map((peer) => `${peer.id} at ${peer.createdAt.toISOString()}`).join("; ")}.`,
          "Severity is low on purpose: a review-request campaign produces exactly this shape, and so does the end of a term.",
        ],
      });
    }
  }

  // --- 4. Duplicate or near-duplicate wording ---
  //
  // Scanned across the tutor's reviews AND the author's, because the two
  // cheapest fakes are one text pasted under several names for one tutor, and
  // one text pasted by one person across several tutors.
  const seen = new Set<string>();
  const candidates = [...tutorHistory, ...history].filter((peer) => {
    if (peer.id === review.id || seen.has(peer.id)) return false;
    seen.add(peer.id);
    return true;
  });

  const reviewTokens = tokens(review.quote).size;
  let bestMatch: { peer: ReviewPeer; ratio: number } | null = null;

  for (const peer of candidates) {
    const ratio = quoteSimilarity(review.quote, peer.quote);
    const exact = normaliseQuote(review.quote) === normaliseQuote(peer.quote);

    // Short quotes are excluded from the fuzzy test but never from the exact
    // one. "Excellent tutor" twice is plausibly two parents; "excellent tutor"
    // and "excellent tutors" matching at 0.5 is not evidence of anything.
    const longEnough =
      reviewTokens >= limits.minTokensForNearDuplicate &&
      tokens(peer.quote).size >= limits.minTokensForNearDuplicate;

    if (!exact && !(longEnough && ratio >= limits.nearDuplicateRatio)) continue;
    if (!bestMatch || ratio > bestMatch.ratio) bestMatch = { peer, ratio };
  }

  if (bestMatch) {
    const exact = normaliseQuote(review.quote) === normaliseQuote(bestMatch.peer.quote);
    signals.push({
      code: "duplicate_quote",
      severity: exact ? "high" : "medium",
      summary: exact
        ? "The wording is identical to another review."
        : `The wording is ${Math.round(bestMatch.ratio * 100)}% the same as another review.`,
      evidence: [
        `Closest match is review ${bestMatch.peer.id} (tutor ${bestMatch.peer.tutorId}), created ${bestMatch.peer.createdAt.toISOString()}.`,
        `Word overlap ${Math.round(bestMatch.ratio * 100)}%${exact ? " — identical once case and punctuation are ignored" : ""}.`,
        `Their wording: "${bestMatch.peer.quote}"`,
      ],
    });
  }

  // --- 5. A rating distribution with no variance ---
  //
  // Last, and lowest, because a genuinely good tutor collects genuine fives.
  // What this catches is a batch manufactured by one person who never thought
  // to vary the score — and it only speaks at all once there are enough rows
  // for flatness to be surprising.
  const ratings = [review.rating, ...tutorHistory.filter((p) => p.id !== review.id).map((p) => p.rating)];
  if (ratings.length >= limits.minSampleForUniformity) {
    const distinct = new Set(ratings);
    if (distinct.size === 1) {
      signals.push({
        code: "uniform_ratings",
        severity: "low",
        summary: `All ${ratings.length} reviews for this tutor are ${ratings[0]}/5.`,
        evidence: [
          `${ratings.length} reviews, every one of them ${ratings[0]} out of 5, with no variation at all.`,
          "On its own this is weak: a good tutor earns fives, and a public page tends to collect the happy ones.",
          "It is worth something only alongside another signal — read it as a tiebreaker, not a finding.",
        ],
      });
    }
  }

  const rank = { high: 0, medium: 1, low: 2 } as const;
  return signals.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/**
 * The scan's conclusion.
 *
 * Note what `recommendation` cannot say. There is no `"reject"` member and
 * there is not going to be one: the two options are publish as normal, or stop
 * and get a human. Making the dangerous outcome unrepresentable in the type is
 * the only version of "must not auto-reject" that survives somebody editing
 * this file in a hurry a year from now.
 */
export type FraudAssessment = {
  signals: FraudSignal[];
  /** 0-100. A sort key for an operator's attention, not a verdict. */
  riskScore: number;
  recommendation: "publish_ok" | "needs_human_review";
  /** One sentence for the badge. */
  headline: string;
};

const SEVERITY_WEIGHT = { high: 50, medium: 25, low: 10 } as const;

export function assessFraud(input: FraudScanInput): FraudAssessment {
  const signals = detectFraudSignals(input);

  const riskScore = Math.min(
    100,
    signals.reduce((total, signal) => total + SEVERITY_WEIGHT[signal.severity], 0),
  );

  // Any signal at all means a human looks. The score orders the queue; it does
  // not decide anything. A threshold here ("under 30 is fine") would be a way
  // of letting two weak signals through unexamined, and two weak signals
  // together is exactly the shape of a careful fake.
  const recommendation = signals.length > 0 ? "needs_human_review" : "publish_ok";

  return {
    signals,
    riskScore,
    recommendation,
    headline:
      signals.length === 0
        ? "No fraud signals."
        : `${plural(signals.length, "signal", "signals")} to check: ${signals.map((s) => FRAUD_SIGNAL_LABELS[s.code]).join(", ")}.`,
  };
}

// ---------------------------------------------------------------------------
// What a decision is allowed to be
// ---------------------------------------------------------------------------

/**
 * The shortest rejection reason worth storing.
 *
 * Eight characters, matching the minimum `requireConfirmed` already imposes on
 * a mutation reason elsewhere in /admin. One consistent floor across the
 * console beats two, and "spam" or "no" is not a reason the next operator can
 * act on.
 */
export const MIN_REJECTION_REASON = 8;

export type ModerationDecision =
  | { kind: "approve"; actorId: string; featured?: boolean }
  | { kind: "reject"; actorId: string; reason: string }
  | { kind: "reply"; actorId: string; body: string };

/** The columns to write. The caller applies these inside its own transaction. */
export type ModerationPatch = {
  status?: ReviewModerationStatus;
  featured?: boolean;
  rejectionReason?: string | null;
  moderatedAt?: Date;
  moderatedById?: string;
  replyBody?: string;
  replyAt?: Date;
  replyById?: string;
};

export type ModerationPlan =
  | { ok: true; patch: ModerationPatch; auditSummary: string }
  | { ok: false; error: string };

/**
 * Validate a decision and say what it writes.
 *
 * Every failure message is written for the operator who will read it, not for
 * a log. The project has been bitten by validation that renders "Invalid
 * input" and leaves somebody guessing which field it meant.
 *
 * `now` is a parameter. A rule that reads the clock cannot be tested for what
 * it does at a boundary, and this one decides whether a row leaves the queue.
 */
export function planModeration(
  review: ReviewForModeration,
  decision: ModerationDecision,
  now: Date,
): ModerationPlan {
  if (decision.kind === "reply") {
    const body = decision.body.trim();
    if (body.length === 0) {
      return { ok: false, error: "Write the reply before posting it — an empty reply cannot be saved." };
    }
    if (body.length > 2000) {
      return {
        ok: false,
        error: `This reply is ${body.length} characters. Keep it under 2000 — it renders inline under the review.`,
      };
    }
    return {
      ok: true,
      patch: { replyBody: body, replyAt: now, replyById: decision.actorId },
      auditSummary: `Replied as the business to review ${review.id} (${body.length} chars).`,
    };
  }

  if (decision.kind === "reject") {
    const reason = decision.reason.trim();
    if (reason.length < MIN_REJECTION_REASON) {
      return {
        ok: false,
        error: `Give a reason of at least ${MIN_REJECTION_REASON} characters. "Archived" on its own tells the next operator nothing, and this decision hides a review from every public page.`,
      };
    }
    return {
      ok: true,
      patch: {
        status: "archived",
        featured: false,
        rejectionReason: reason,
        moderatedAt: now,
        moderatedById: decision.actorId,
      },
      auditSummary: `Rejected review ${review.id}: ${reason}`,
    };
  }

  const patch: ModerationPatch = {
    status: "published",
    // Cleared on purpose. A published review carrying last month's rejection
    // reason reads, to the next operator, as a review that is live by
    // mistake.
    rejectionReason: null,
    moderatedAt: now,
    moderatedById: decision.actorId,
  };

  // `featured` is written ONLY when the operator said something about it.
  //
  // It is tempting to derive it — `decision.featured ?? review.status ===
  // "published"` — but that conflates two independent columns. `status`
  // means "live on the tutor's page"; `featured` means "promoted into the
  // marketing carousel". Deriving one from the other means approving an
  // already-published review silently promotes it, and approving a draft
  // silently demotes a review somebody had deliberately featured. Omitting
  // the key leaves whatever the row already holds alone, which is the only
  // answer that is right in both directions.
  if (decision.featured !== undefined) patch.featured = decision.featured;

  return {
    ok: true,
    patch,
    auditSummary: `Approved review ${review.id} for publication.`,
  };
}

// ---------------------------------------------------------------------------
// Review-request campaigns
// ---------------------------------------------------------------------------

export type ReviewRequestPeer = {
  id: string;
  status: ReviewRequestStatus;
  createdAt: Date;
  sessionId?: string | null;
};

export type RequestEligibilityInput = {
  /** The class the ask would be about. Required: there is nothing to ask about otherwise. */
  session: SessionAnchor;
  /** Earlier asks to the same recipient about the same tutor. */
  priorRequests?: readonly ReviewRequestPeer[];
  /** Has this recipient already reviewed this tutor? */
  alreadyReviewed?: boolean;
  /** Has the recipient opted out of marketing/transactional nudges? */
  optedOut?: boolean;
  now: Date;
  /** Days that must pass before the same family is asked again. */
  cooldownDays?: number;
};

export type RequestEligibility = { eligible: true } | { eligible: false; reason: string };

export const DEFAULT_REQUEST_COOLDOWN_DAYS = 90;

/**
 * May we ask this family for a review?
 *
 * Five reasons not to, in the order that matters. The consent check comes
 * first because it is the only one that is not a judgement call: an opt-out is
 * an instruction, and "but the campaign was already queued" is not an
 * exception to it.
 *
 * A re-ask after a cancelled ask IS allowed, which is why the cooldown looks
 * at what happened to the earlier request rather than merely at its date. A
 * campaign cancelled by mistake has to be re-runnable, and a unique index
 * would have made that impossible — see the note on `ReviewRequest`.
 */
export function canRequestReview(input: RequestEligibilityInput): RequestEligibility {
  if (input.optedOut) {
    return { eligible: false, reason: "This recipient has opted out of messages from us." };
  }

  if (input.session.status !== "completed") {
    return {
      eligible: false,
      reason: `The class is "${input.session.status}". Only a completed class is worth asking about.`,
    };
  }

  if (input.alreadyReviewed) {
    return { eligible: false, reason: "This recipient has already reviewed this tutor." };
  }

  const prior = input.priorRequests ?? [];

  if (prior.some((req) => req.sessionId && req.sessionId === input.session.id && req.status !== "cancelled")) {
    return { eligible: false, reason: "We have already asked about this class." };
  }

  // A pending or sent ask is still outstanding. Sending a second is nagging,
  // and it also makes the campaign's own numbers meaningless.
  if (prior.some((req) => req.status === "pending" || req.status === "sent" || req.status === "opened")) {
    return { eligible: false, reason: "An earlier request to this recipient is still outstanding." };
  }

  const cooldownDays = input.cooldownDays ?? DEFAULT_REQUEST_COOLDOWN_DAYS;
  const cooldownMs = cooldownDays * 86_400_000;
  const recent = prior
    .filter((req) => req.status !== "cancelled")
    .filter((req) => input.now.getTime() - req.createdAt.getTime() < cooldownMs);

  if (recent.length > 0) {
    return {
      eligible: false,
      reason: `We asked this recipient within the last ${cooldownDays} days. Asking again is nagging.`,
    };
  }

  return { eligible: true };
}

/**
 * Has an invitation stopped working?
 *
 * Expiry is evaluated here as well as stored: `sweepReviewRequests` marks stale
 * rows "expired", but only every few minutes, and a row that still says "sent"
 * after its `expiresAt` must not be trusted. `expiresAt` null means no expiry was set, which
 * is treated as live — the policy decision belongs to whoever creates the
 * request, not to whoever reads it.
 */
export function isRequestUsable(
  request: { status: ReviewRequestStatus; expiresAt?: Date | null },
  now: Date,
): boolean {
  if (request.status === "submitted" || request.status === "cancelled" || request.status === "expired") {
    return false;
  }
  if (request.expiresAt && request.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

/** Campaign outcome, for the board. Counts only — no rates that divide by zero. */
export function summariseCampaign(requests: readonly ReviewRequestPeer[]): {
  total: number;
  outstanding: number;
  submitted: number;
  cancelled: number;
  /** Null rather than 0 when nothing was sent: "0% response" from 0 sends is a lie. */
  responseRate: number | null;
} {
  const total = requests.length;
  const submitted = requests.filter((r) => r.status === "submitted").length;
  const cancelled = requests.filter((r) => r.status === "cancelled").length;
  const outstanding = requests.filter(
    (r) => r.status === "pending" || r.status === "sent" || r.status === "opened",
  ).length;

  const asked = total - cancelled;
  return {
    total,
    outstanding,
    submitted,
    cancelled,
    responseRate: asked > 0 ? Math.round((submitted / asked) * 100) : null,
  };
}
