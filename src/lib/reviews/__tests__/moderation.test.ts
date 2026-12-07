import { describe, expect, it } from "vitest";

import {
  DEFAULT_FRAUD_THRESHOLDS,
  DEFAULT_REQUEST_COOLDOWN_DAYS,
  MIN_REJECTION_REASON,
  type ReviewForModeration,
  type ReviewPeer,
  type SessionAnchor,
  assessFraud,
  canRequestReview,
  compareQueue,
  describeQueuePosition,
  detectFraudSignals,
  isRequestUsable,
  isReviewModerationStatus,
  isStaffEntered,
  needsDecision,
  normaliseQuote,
  planModeration,
  queueTier,
  quoteSimilarity,
  sortModerationQueue,
  summariseCampaign,
} from "../moderation";

const NOW = new Date("2026-11-13T12:00:00.000Z");

function review(over: Partial<ReviewForModeration> = {}): ReviewForModeration {
  return {
    id: "rev-1",
    tutorId: "tut-1",
    authorName: "A Parent",
    rating: 5,
    quote: "Our daughter went from a 4 to a 6 in HL Maths over one term.",
    status: "review",
    createdAt: new Date("2026-11-10T09:00:00.000Z"),
    authorUserId: "usr-1",
    sessionId: "ses-1",
    moderatedAt: null,
    ...over,
  };
}

function peer(over: Partial<ReviewPeer> = {}): ReviewPeer {
  return {
    id: "rev-peer",
    tutorId: "tut-1",
    rating: 5,
    quote: "Completely different wording about a completely different subject entirely.",
    createdAt: new Date("2026-11-10T09:00:00.000Z"),
    ...over,
  };
}

function session(over: Partial<SessionAnchor> = {}): SessionAnchor {
  return { id: "ses-1", tutorId: "tut-1", status: "completed", ...over };
}

describe("staff-entered versus submitted", () => {
  /**
   * The distinction the whole feature rests on.
   *
   * Every existing `TutorReview` row was typed in by staff and has no author
   * account and no session. If "no session" alone were the fraud signal, the
   * entire back catalogue would light up red the day this ships.
   */
  it("treats a review with no author account as staff-entered", () => {
    expect(isStaffEntered(review({ authorUserId: null }))).toBe(true);
    expect(isStaffEntered(review({ authorUserId: "usr-1" }))).toBe(false);
  });

  it("does NOT flag a staff-entered review for having no session", () => {
    const legacy = review({ authorUserId: null, sessionId: null, status: "published" });
    expect(detectFraudSignals({ review: legacy })).toEqual([]);
    expect(assessFraud({ review: legacy }).recommendation).toBe("publish_ok");
  });

  it("DOES flag a submitted review with no session", () => {
    const signals = detectFraudSignals({ review: review({ sessionId: null }) });
    expect(signals.map((s) => s.code)).toContain("no_matching_session");
    expect(signals[0].severity).toBe("high");
  });
});

describe("the moderation queue's order", () => {
  it("puts an undecided submitted review above an undecided staff-entered one", () => {
    // The staff row is OLDER, so FIFO alone would rank it first. The tier wins
    // because a family is waiting on the submitted one and nobody is waiting
    // on the staff one.
    const submitted = review({ id: "b", createdAt: new Date("2026-11-12T00:00:00Z") });
    const staff = review({
      id: "a",
      authorUserId: null,
      sessionId: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });

    expect(sortModerationQueue([staff, submitted]).map((r) => r.id)).toEqual(["b", "a"]);
    expect(queueTier(submitted)).toBe(1);
    expect(queueTier(staff)).toBe(2);
  });

  it("puts anything already decided last", () => {
    const decided = review({
      id: "done",
      status: "published",
      moderatedAt: new Date("2026-11-01T00:00:00Z"),
      createdAt: new Date("2020-01-01T00:00:00Z"),
    });
    const waiting = review({ id: "wait", createdAt: new Date("2026-11-12T00:00:00Z") });

    expect(queueTier(decided)).toBe(3);
    expect(sortModerationQueue([decided, waiting]).map((r) => r.id)).toEqual(["wait", "done"]);
  });

  it("is FIFO inside a tier — oldest first", () => {
    const old = review({ id: "old", createdAt: new Date("2026-10-01T00:00:00Z") });
    const recent = review({ id: "new", createdAt: new Date("2026-11-12T00:00:00Z") });
    expect(sortModerationQueue([recent, old]).map((r) => r.id)).toEqual(["old", "new"]);
  });

  it("breaks a createdAt tie on id, so paging cannot lose a row", () => {
    const sameTime = new Date("2026-11-10T09:00:00.000Z");
    const a = review({ id: "aaa", createdAt: sameTime });
    const b = review({ id: "bbb", createdAt: sameTime });
    const c = review({ id: "ccc", createdAt: sameTime });

    // Both input orders have to produce the same output, or page 2 of a
    // paginated queue can skip a row page 1 already scrolled past.
    expect(sortModerationQueue([c, a, b]).map((r) => r.id)).toEqual(["aaa", "bbb", "ccc"]);
    expect(sortModerationQueue([b, c, a]).map((r) => r.id)).toEqual(["aaa", "bbb", "ccc"]);
    expect(compareQueue(a, a)).toBe(0);
  });

  it("does not mutate the array it was given", () => {
    const input = [review({ id: "z" }), review({ id: "a" })];
    sortModerationQueue(input);
    expect(input.map((r) => r.id)).toEqual(["z", "a"]);
  });

  it("counts an archived row with no moderatedAt as decided, not waiting", () => {
    // Rows that predate `moderatedAt` existing. Somebody archived them; the
    // column simply was not there to record it.
    expect(needsDecision(review({ status: "archived", moderatedAt: null }))).toBe(false);
    expect(needsDecision(review({ status: "published", moderatedAt: null }))).toBe(false);
    expect(needsDecision(review({ status: "draft", moderatedAt: null }))).toBe(true);
    expect(needsDecision(review({ status: "review", moderatedAt: null }))).toBe(true);
  });

  it("explains each tier in words an operator can read", () => {
    expect(describeQueuePosition(review())).toMatch(/someone is waiting/i);
    expect(describeQueuePosition(review({ authorUserId: null }))).toMatch(/staff-entered/i);
    expect(describeQueuePosition(review({ status: "published" }))).toMatch(/history/i);
  });

  it("accepts the four ContentStatus values and nothing else", () => {
    expect(isReviewModerationStatus("published")).toBe(true);
    expect(isReviewModerationStatus("approved")).toBe(false);
    expect(isReviewModerationStatus(null)).toBe(false);
  });
});

describe("fraud signal: the class behind the review", () => {
  it("flags a session belonging to a different tutor as high severity", () => {
    const signals = detectFraudSignals({
      review: review(),
      session: session({ tutorId: "tut-OTHER" }),
    });
    const hit = signals.find((s) => s.code === "session_tutor_mismatch");
    expect(hit?.severity).toBe("high");
    expect(hit?.evidence.join(" ")).toContain("tut-OTHER");
  });

  it("flags a cancelled class as medium, because it is also what a mistake looks like", () => {
    const signals = detectFraudSignals({ review: review(), session: session({ status: "cancelled" }) });
    const hit = signals.find((s) => s.code === "no_matching_session");
    expect(hit?.severity).toBe("medium");
    expect(hit?.evidence.join(" ")).toMatch(/honest mistake/i);
  });

  it("says nothing when the class completed and belongs to the right tutor", () => {
    expect(detectFraudSignals({ review: review(), session: session() })).toEqual([]);
  });
});

describe("fraud signal: one author across unrelated tutors", () => {
  it("allows three tutors — a parent with three children", () => {
    const signals = detectFraudSignals({
      review: review(),
      session: session(),
      authorHistory: [
        peer({ id: "p2", tutorId: "tut-2" }),
        peer({ id: "p3", tutorId: "tut-3" }),
      ],
    });
    expect(signals.map((s) => s.code)).not.toContain("author_across_tutors");
  });

  it("flags four", () => {
    const signals = detectFraudSignals({
      review: review(),
      session: session(),
      authorHistory: [
        peer({ id: "p2", tutorId: "tut-2" }),
        peer({ id: "p3", tutorId: "tut-3" }),
        peer({ id: "p4", tutorId: "tut-4" }),
      ],
    });
    const hit = signals.find((s) => s.code === "author_across_tutors");
    expect(hit).toBeDefined();
    expect(hit?.evidence.join(" ")).toContain("tut-4");
    // The evidence has to leave room for the operator to say "that family
    // really did use four tutors".
    expect(hit?.evidence.join(" ")).toMatch(/entirely possible/i);
  });

  it("stays quiet when there is no author account to group by", () => {
    const signals = detectFraudSignals({
      review: review({ authorUserId: null, sessionId: null }),
      authorHistory: [
        peer({ id: "p2", tutorId: "tut-2" }),
        peer({ id: "p3", tutorId: "tut-3" }),
        peer({ id: "p4", tutorId: "tut-4" }),
      ],
    });
    expect(signals).toEqual([]);
  });
});

describe("fraud signal: a burst for one tutor", () => {
  it("flags three inside the window and stays low severity", () => {
    const signals = detectFraudSignals({
      review: review({ createdAt: new Date("2026-11-10T09:00:00Z") }),
      session: session(),
      tutorHistory: [
        peer({ id: "b1", createdAt: new Date("2026-11-10T08:30:00Z") }),
        peer({ id: "b2", createdAt: new Date("2026-11-09T22:00:00Z") }),
      ],
    });
    const hit = signals.find((s) => s.code === "tutor_burst");
    expect(hit?.severity).toBe("low");
    // Severity is low because a campaign produces exactly this shape.
    expect(hit?.evidence.join(" ")).toMatch(/campaign/i);
    expect(hit?.summary).toContain("3 reviews");
  });

  it("does not flag three spread over a fortnight", () => {
    const signals = detectFraudSignals({
      review: review({ createdAt: new Date("2026-11-10T09:00:00Z") }),
      session: session(),
      tutorHistory: [
        peer({ id: "b1", createdAt: new Date("2026-11-02T08:30:00Z") }),
        peer({ id: "b2", createdAt: new Date("2026-10-28T22:00:00Z") }),
      ],
    });
    expect(signals.map((s) => s.code)).not.toContain("tutor_burst");
  });

  it("never counts the review against itself", () => {
    const self = review({ createdAt: new Date("2026-11-10T09:00:00Z") });
    const signals = detectFraudSignals({
      review: self,
      session: session(),
      // The same row appearing in its own tutor history, which is what a naive
      // `findMany({ where: { tutorId } })` returns.
      tutorHistory: [peer({ id: self.id, createdAt: self.createdAt })],
    });
    expect(signals.map((s) => s.code)).not.toContain("tutor_burst");
    expect(signals.map((s) => s.code)).not.toContain("duplicate_quote");
  });
});

describe("fraud signal: duplicate wording", () => {
  it("normalises case, punctuation and curly apostrophes", () => {
    expect(normaliseQuote("Great   TUTOR!!!")).toBe("great tutor");
    expect(normaliseQuote("He’s brilliant")).toBe(normaliseQuote("He's brilliant"));
  });

  it("scores identical text 1 and disjoint text 0", () => {
    expect(quoteSimilarity("one two three", "three two one")).toBe(1);
    expect(quoteSimilarity("alpha beta", "gamma delta")).toBe(0);
    expect(quoteSimilarity("", "")).toBe(1);
    expect(quoteSimilarity("alpha", "")).toBe(0);
  });

  it("flags an exact duplicate as high severity even when the quote is short", () => {
    const short = review({ quote: "Excellent tutor." });
    const signals = detectFraudSignals({
      review: short,
      session: session(),
      tutorHistory: [peer({ id: "dup", quote: "excellent tutor" })],
    });
    const hit = signals.find((s) => s.code === "duplicate_quote");
    expect(hit?.severity).toBe("high");
    expect(hit?.evidence.join(" ")).toContain("dup");
  });

  it("does not flag two short quotes that merely overlap", () => {
    // "excellent tutor" vs "excellent tutors" would score 0.5 on word overlap.
    // Two parents both writing short praise is not evidence of anything.
    const signals = detectFraudSignals({
      review: review({ quote: "Excellent tutor" }),
      session: session(),
      tutorHistory: [peer({ id: "s2", quote: "Excellent tutors here" })],
    });
    expect(signals.map((s) => s.code)).not.toContain("duplicate_quote");
  });

  it("flags a long near-duplicate with one word changed", () => {
    const original =
      "Our daughter went from a four to a six in higher level maths over a single term with this tutor";
    const signals = detectFraudSignals({
      review: review({ quote: `${original} really` }),
      session: session(),
      tutorHistory: [peer({ id: "near", quote: original })],
    });
    const hit = signals.find((s) => s.code === "duplicate_quote");
    expect(hit?.severity).toBe("medium");
    expect(hit?.summary).toMatch(/% the same/);
  });

  it("catches the same text pasted across different tutors", () => {
    const text = "Absolutely wonderful teaching and the homework feedback was fast and detailed";
    const signals = detectFraudSignals({
      review: review({ quote: text }),
      session: session(),
      authorHistory: [peer({ id: "other-tutor", tutorId: "tut-9", quote: text })],
    });
    expect(signals.map((s) => s.code)).toContain("duplicate_quote");
  });
});

describe("fraud signal: uniform ratings", () => {
  it("says nothing below the sample floor", () => {
    const signals = detectFraudSignals({
      review: review({ rating: 5 }),
      session: session(),
      tutorHistory: [
        peer({ id: "u1", rating: 5 }),
        peer({ id: "u2", rating: 5 }),
        peer({ id: "u3", rating: 5 }),
      ],
    });
    expect(signals.map((s) => s.code)).not.toContain("uniform_ratings");
  });

  it("flags five identical ratings, at low severity and as a tiebreaker only", () => {
    const signals = detectFraudSignals({
      review: review({ rating: 5 }),
      session: session(),
      tutorHistory: [1, 2, 3, 4].map((n) =>
        peer({ id: `u${n}`, rating: 5, quote: `Distinct wording number ${n} with nothing in common` }),
      ),
    });
    const hit = signals.find((s) => s.code === "uniform_ratings");
    expect(hit?.severity).toBe("low");
    expect(hit?.evidence.join(" ")).toMatch(/tiebreaker, not a finding/i);
  });

  it("stays quiet when a single rating differs", () => {
    const signals = detectFraudSignals({
      review: review({ rating: 5 }),
      session: session(),
      tutorHistory: [5, 5, 5, 4].map((rating, n) =>
        peer({ id: `u${n}`, rating, quote: `Distinct wording number ${n} with nothing in common` }),
      ),
    });
    expect(signals.map((s) => s.code)).not.toContain("uniform_ratings");
  });
});

describe("fraud detection NEVER auto-rejects", () => {
  /**
   * The rule the whole module is arranged around.
   *
   * A false positive that silently buries a real parent's review is worse
   * than a fake review that stays up for a day: the fake one is visible and
   * reversible, the buried one is neither.
   */
  it("recommends a human even for a maximally suspicious review", () => {
    const text = "Identical copied text across several tutors in one single evening of submissions";
    const assessment = assessFraud({
      review: review({ sessionId: null, quote: text, rating: 5 }),
      authorHistory: [
        peer({ id: "a1", tutorId: "tut-2", quote: text }),
        peer({ id: "a2", tutorId: "tut-3", quote: text }),
        peer({ id: "a3", tutorId: "tut-4", quote: text }),
      ],
      tutorHistory: [1, 2, 3, 4].map((n) =>
        peer({ id: `t${n}`, rating: 5, quote: text, createdAt: new Date("2026-11-10T08:00:00Z") }),
      ),
    });

    expect(assessment.recommendation).toBe("needs_human_review");
    // Not "reject", not "archive", not "delete". The type has no such member,
    // and this asserts the value too in case the type is ever widened.
    expect(["publish_ok", "needs_human_review"]).toContain(assessment.recommendation);
    expect(assessment.riskScore).toBe(100);
  });

  it("holds for a human on a single weak signal, with no safe-score escape hatch", () => {
    const assessment = assessFraud({
      review: review({ createdAt: new Date("2026-11-10T09:00:00Z") }),
      session: session(),
      tutorHistory: [
        peer({ id: "b1", createdAt: new Date("2026-11-10T08:30:00Z") }),
        peer({ id: "b2", createdAt: new Date("2026-11-10T08:00:00Z") }),
      ],
    });
    expect(assessment.riskScore).toBe(10);
    expect(assessment.recommendation).toBe("needs_human_review");
  });

  it("gives every signal evidence, never a bare boolean", () => {
    const assessment = assessFraud({
      review: review({ sessionId: null }),
      authorHistory: [
        peer({ id: "a1", tutorId: "tut-2" }),
        peer({ id: "a2", tutorId: "tut-3" }),
        peer({ id: "a3", tutorId: "tut-4" }),
      ],
    });
    expect(assessment.signals.length).toBeGreaterThan(0);
    for (const signal of assessment.signals) {
      expect(signal.evidence.length).toBeGreaterThan(0);
      expect(signal.summary.length).toBeGreaterThan(0);
      for (const line of signal.evidence) expect(line.trim().length).toBeGreaterThan(0);
    }
  });

  it("sorts the worst signal first and caps the score at 100", () => {
    const assessment = assessFraud({
      review: review({ sessionId: null, createdAt: new Date("2026-11-10T09:00:00Z") }),
      tutorHistory: [
        peer({ id: "b1", createdAt: new Date("2026-11-10T08:30:00Z") }),
        peer({ id: "b2", createdAt: new Date("2026-11-10T08:00:00Z") }),
      ],
    });
    expect(assessment.signals[0].severity).toBe("high");
    expect(assessment.riskScore).toBeLessThanOrEqual(100);
  });

  it("is clean and silent on a well-anchored review", () => {
    const assessment = assessFraud({ review: review(), session: session() });
    expect(assessment).toMatchObject({
      signals: [],
      riskScore: 0,
      recommendation: "publish_ok",
      headline: "No fraud signals.",
    });
  });

  it("keeps its thresholds overridable", () => {
    // The knob matters: these numbers are guesses about human behaviour and
    // will need moving against real traffic.
    const input = {
      review: review(),
      session: session(),
      authorHistory: [peer({ id: "p2", tutorId: "tut-2" })],
    };
    expect(detectFraudSignals(input)).toEqual([]);
    const strict = detectFraudSignals({
      ...input,
      thresholds: { ...DEFAULT_FRAUD_THRESHOLDS, maxTutorsPerAuthor: 1 },
    });
    expect(strict.map((s) => s.code)).toContain("author_across_tutors");
  });
});

describe("planModeration", () => {
  it("refuses a rejection without a real reason, and says the minimum", () => {
    const result = planModeration(review(), { kind: "reject", actorId: "staff-1", reason: "spam" }, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain(String(MIN_REJECTION_REASON));
    // Never "Invalid input".
    expect(result.error).not.toMatch(/^invalid input/i);
    expect(result.error).toMatch(/public page/i);
  });

  it("refuses a reason that is only whitespace padding", () => {
    const result = planModeration(
      review(),
      { kind: "reject", actorId: "staff-1", reason: "   bad    " },
      NOW,
    );
    expect(result.ok).toBe(false);
  });

  it("archives with the reason, the actor and the time, and unfeatures", () => {
    const result = planModeration(
      review({ status: "review" }),
      { kind: "reject", actorId: "staff-1", reason: "Duplicate of rev-9, same family." },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      patch: {
        status: "archived",
        featured: false,
        rejectionReason: "Duplicate of rev-9, same family.",
        moderatedAt: NOW,
        moderatedById: "staff-1",
      },
      auditSummary: "Rejected review rev-1: Duplicate of rev-9, same family.",
    });
  });

  it("clears a stale rejection reason on approval", () => {
    // A published review still carrying last month's rejection reason reads,
    // to the next operator, as a review that is live by mistake.
    const result = planModeration(
      review({ status: "archived", rejectionReason: "Looked fake at the time." }),
      { kind: "approve", actorId: "staff-2" },
      NOW,
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.patch.rejectionReason).toBeNull();
    expect(result.patch.status).toBe("published");
    expect(result.patch.moderatedById).toBe("staff-2");
  });

  it("does not touch `featured` at all unless the operator said so", () => {
    // `status` is "live on the tutor's page"; `featured` is "promoted into the
    // marketing carousel". They are independent, so an approval that was
    // silent about featuring must leave the column exactly as it was — not
    // derive it from `status`, which would promote an already-published review
    // and demote a deliberately featured draft.
    for (const status of ["draft", "review", "published", "archived"] as const) {
      const silent = planModeration(review({ status }), { kind: "approve", actorId: "s" }, NOW);
      if (!silent.ok) throw new Error(silent.error);
      expect(silent.patch.featured).toBeUndefined();
      expect("featured" in silent.patch).toBe(false);
      expect(silent.patch.status).toBe("published");
    }
  });

  it("writes `featured` in both directions when the operator is explicit", () => {
    for (const featured of [true, false]) {
      const result = planModeration(
        review({ status: "published" }),
        { kind: "approve", actorId: "s", featured },
        NOW,
      );
      if (!result.ok) throw new Error(result.error);
      expect(result.patch.featured).toBe(featured);
    }
  });

  it("refuses an empty reply and trims a real one", () => {
    expect(planModeration(review(), { kind: "reply", actorId: "s", body: "   " }, NOW).ok).toBe(false);

    const result = planModeration(
      review(),
      { kind: "reply", actorId: "s", body: "  Thank you — we have passed this to the tutor.  " },
      NOW,
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.patch.replyBody).toBe("Thank you — we have passed this to the tutor.");
    expect(result.patch.replyAt).toBe(NOW);
    expect(result.patch.replyById).toBe("s");
    // A reply is not a moderation decision: it must not pull the row out of
    // the queue.
    expect(result.patch.moderatedAt).toBeUndefined();
    expect(result.patch.status).toBeUndefined();
  });

  it("refuses a reply too long to render inline", () => {
    const result = planModeration(review(), { kind: "reply", actorId: "s", body: "x".repeat(2001) }, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("2001");
  });
});

describe("canRequestReview", () => {
  it("honours an opt-out before anything else", () => {
    const result = canRequestReview({ session: session(), optedOut: true, now: NOW });
    expect(result).toEqual({
      eligible: false,
      reason: "This recipient has opted out of messages from us.",
    });
  });

  it("refuses a class that has not completed", () => {
    for (const status of ["scheduled", "cancelled", "no_show", "rescheduled"]) {
      const result = canRequestReview({ session: session({ status }), now: NOW });
      expect(result.eligible).toBe(false);
      if (result.eligible) throw new Error("unreachable");
      expect(result.reason).toContain(status);
    }
  });

  it("allows a completed class with no history", () => {
    expect(canRequestReview({ session: session(), now: NOW })).toEqual({ eligible: true });
  });

  it("refuses when the family already reviewed this tutor", () => {
    const result = canRequestReview({ session: session(), alreadyReviewed: true, now: NOW });
    expect(result.eligible).toBe(false);
  });

  it("refuses a second ask about the same class", () => {
    const result = canRequestReview({
      session: session({ id: "ses-7" }),
      priorRequests: [{ id: "req-1", status: "sent", createdAt: NOW, sessionId: "ses-7" }],
      now: NOW,
    });
    expect(result.eligible).toBe(false);
    if (result.eligible) throw new Error("unreachable");
    expect(result.reason).toMatch(/already asked about this class/i);
  });

  it("refuses while an earlier ask is still outstanding", () => {
    for (const status of ["pending", "sent", "opened"] as const) {
      const result = canRequestReview({
        session: session({ id: "ses-new" }),
        priorRequests: [
          { id: "req-1", status, createdAt: new Date("2020-01-01T00:00:00Z"), sessionId: "ses-old" },
        ],
        now: NOW,
      });
      expect(result.eligible).toBe(false);
      if (result.eligible) throw new Error("unreachable");
      expect(result.reason).toMatch(/still outstanding/i);
    }
  });

  it("refuses inside the cooldown and allows just outside it", () => {
    const inside = new Date(NOW.getTime() - (DEFAULT_REQUEST_COOLDOWN_DAYS - 1) * 86_400_000);
    const outside = new Date(NOW.getTime() - (DEFAULT_REQUEST_COOLDOWN_DAYS + 1) * 86_400_000);

    const blocked = canRequestReview({
      session: session({ id: "ses-new" }),
      priorRequests: [{ id: "r", status: "expired", createdAt: inside, sessionId: "ses-old" }],
      now: NOW,
    });
    expect(blocked.eligible).toBe(false);
    if (blocked.eligible) throw new Error("unreachable");
    expect(blocked.reason).toContain(String(DEFAULT_REQUEST_COOLDOWN_DAYS));

    expect(
      canRequestReview({
        session: session({ id: "ses-new" }),
        priorRequests: [{ id: "r", status: "expired", createdAt: outside, sessionId: "ses-old" }],
        now: NOW,
      }),
    ).toEqual({ eligible: true });
  });

  it("lets a cancelled ask be re-sent immediately", () => {
    // A campaign cancelled by mistake has to be re-runnable. This is exactly
    // what a unique index on (tutor, recipient, session) would have made
    // impossible, which is why there isn't one.
    expect(
      canRequestReview({
        session: session({ id: "ses-7" }),
        priorRequests: [
          { id: "r", status: "cancelled", createdAt: NOW, sessionId: "ses-7" },
        ],
        now: NOW,
      }),
    ).toEqual({ eligible: true });
  });
});

describe("isRequestUsable", () => {
  it("rejects a spent, cancelled or expired invitation", () => {
    for (const status of ["submitted", "cancelled", "expired"] as const) {
      expect(isRequestUsable({ status }, NOW)).toBe(false);
    }
  });

  it("rejects a live status whose expiry has passed, at the boundary", () => {
    expect(isRequestUsable({ status: "sent", expiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(false);
    // Exactly at the instant counts as expired: a link usable "until noon"
    // should not work at noon.
    expect(isRequestUsable({ status: "sent", expiresAt: NOW }, NOW)).toBe(false);
    expect(isRequestUsable({ status: "sent", expiresAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(true);
  });

  it("treats a null expiry as live, because that policy is the creator's", () => {
    expect(isRequestUsable({ status: "pending", expiresAt: null }, NOW)).toBe(true);
    expect(isRequestUsable({ status: "opened" }, NOW)).toBe(true);
  });
});

describe("summariseCampaign", () => {
  it("reports null rather than 0% when nothing was asked", () => {
    expect(summariseCampaign([])).toEqual({
      total: 0,
      outstanding: 0,
      submitted: 0,
      cancelled: 0,
      responseRate: null,
    });
    expect(
      summariseCampaign([{ id: "a", status: "cancelled", createdAt: NOW }]).responseRate,
    ).toBeNull();
  });

  it("excludes cancelled asks from the denominator", () => {
    const summary = summariseCampaign([
      { id: "a", status: "submitted", createdAt: NOW },
      { id: "b", status: "sent", createdAt: NOW },
      { id: "c", status: "expired", createdAt: NOW },
      { id: "d", status: "cancelled", createdAt: NOW },
    ]);
    // 1 of 3 asked, not 1 of 4 sent.
    expect(summary).toEqual({
      total: 4,
      outstanding: 1,
      submitted: 1,
      cancelled: 1,
      responseRate: 33,
    });
  });
});
