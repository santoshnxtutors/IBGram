import { describe, expect, it } from "vitest";

import { describeSkips, pairKey, planReviewAsks, type AskPlanInput, type AskSession } from "../asks";

/**
 * Who gets asked for a review out of a batch of completed classes. The sweep
 * runs this every five minutes, so the failures that matter are the nagging
 * ones: the same pair asked twice, or one family asked about three tutors at once.
 */

const NOW = new Date("2026-12-08T10:00:00Z");

const session = (over: Partial<AskSession> = {}): AskSession => ({
  id: "s-1",
  tutorId: "tut-1",
  studentId: "stu-1",
  status: "completed",
  scheduledAt: new Date("2026-12-07T10:00:00Z"),
  ...over,
});

const input = (over: Partial<AskPlanInput> = {}): AskPlanInput => ({
  sessions: [session()],
  priors: [],
  reviewedPairs: new Set(),
  optedOut: new Set(),
  now: NOW,
  oncePerPair: true,
  limit: 50,
  ...over,
});

describe("planReviewAsks", () => {
  it("asks each pair once, about their most recent class", () => {
    const plan = planReviewAsks(
      input({
        sessions: [
          session({ id: "s-old", scheduledAt: new Date("2026-12-02T10:00:00Z") }),
          session({ id: "s-new", scheduledAt: new Date("2026-12-07T10:00:00Z") }),
        ],
      }),
    );
    expect(plan.asks.map((ask) => ask.id)).toEqual(["s-new"]);
  });

  it("never asks a pair again automatically, even after a cancelled ask", () => {
    const priors = [
      { id: "rr-0", status: "cancelled" as const, createdAt: new Date("2026-01-01T00:00:00Z"), sessionId: "s-0", tutorId: "tut-1", recipientId: "stu-1" },
    ];
    expect(planReviewAsks(input({ priors })).asks).toEqual([]);
    // A campaign is an operator's decision and may re-ask once the old ask was cancelled.
    expect(planReviewAsks(input({ priors, oncePerPair: false })).asks).toHaveLength(1);
  });

  it("skips a student who reviewed the tutor or whose address is suppressed, and says why", () => {
    const reviewed = planReviewAsks(input({ reviewedPairs: new Set([pairKey("stu-1", "tut-1")]) }));
    expect(reviewed.asks).toEqual([]);
    expect(reviewed.skipped[0]?.reason).toMatch(/already reviewed/i);

    const suppressed = planReviewAsks(input({ optedOut: new Set(["stu-1"]) }));
    expect(suppressed.asks).toEqual([]);
    expect(suppressed.skipped[0]?.reason).toMatch(/opted out/i);
  });

  it("asks one family about one tutor per batch, not three at once", () => {
    const plan = planReviewAsks(
      input({
        sessions: [
          session({ id: "s-a", tutorId: "tut-a" }),
          session({ id: "s-b", tutorId: "tut-b" }),
          session({ id: "s-c", tutorId: "tut-c" }),
          session({ id: "s-x", tutorId: "tut-a", studentId: "stu-2" }),
        ],
      }),
    );
    expect(plan.asks.map((ask) => ask.studentId).sort()).toEqual(["stu-1", "stu-2"]);
    expect(describeSkips(plan.skipped)).toMatch(/^2 skipped: 2 × An earlier request/);
  });

  it("stops at the batch limit and leaves the rest for the next run", () => {
    const sessions = ["a", "b", "c"].map((id) => session({ id, studentId: `stu-${id}` }));
    const plan = planReviewAsks(input({ sessions, limit: 2 }));
    expect(plan.asks).toHaveLength(2);
    expect(plan.skipped).toEqual([{ reason: "Over the limit for one batch; the next batch picks it up.", count: 1 }]);
  });

  it("never asks about a class that was not completed", () => {
    expect(planReviewAsks(input({ sessions: [session({ status: "cancelled" })] })).asks).toEqual([]);
  });
});
