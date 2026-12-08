import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Moderating a review, and the four ways it could do real damage.
 *
 * 1. A **rejected review reaching a public profile** — the worst outcome here.
 *    A review rejected for being fake, still on a tutor's page, is worse than
 *    never having had moderation.
 * 2. A **fraud signal acting on its own.** It must only flag. A false positive
 *    that silently removed a genuine parent's review is worse than the fraud.
 * 3. **Two operators clearing the same queue** and the second silently
 *    overwriting the first.
 * 4. A **review request mailing a suppressed address** — low-urgency,
 *    high-volume mail to somebody who already bounced or complained, which is
 *    how a sending reputation dies.
 */

type Call = { path: string; args: unknown[] };

const state = vi.hoisted(() => ({
  calls: [] as Call[],
  review: null as Record<string, unknown> | null,
  /** What `updateMany` should report — 0 means somebody else got there first. */
  applied: 1,
  session: null as Record<string, unknown> | null,
  priorRequests: [] as Array<Record<string, unknown>>,
  alreadyReviewed: 0,
  suppression: null as { id: string } | null,
  recipient: { id: "u-student", email: "parent@example.com" } as Record<string, unknown> | null,
}));

const db = vi.hoisted(() => {
  const model = (name: string, sink: Call[]) =>
    new Proxy(
      {},
      {
        get(_t, method: string) {
          return async (...args: unknown[]) => {
            sink.push({ path: `${name}.${method}`, args });
            if (name === "tutorReview" && method === "findUnique") return state.review;
            if (name === "tutorReview" && method === "updateMany") return { count: state.applied };
            if (name === "tutorReview" && method === "count") return state.alreadyReviewed;
            if (name === "teachingSession" && method === "findUnique") return state.session;
            if (name === "reviewRequest" && method === "findMany") return state.priorRequests;
            if (name === "reviewRequest" && method === "create") return { id: "rr-1" };
            if (name === "emailSuppression" && method === "findFirst") return state.suppression;
            if (name === "user" && method === "findUnique") return state.recipient;
            if (name === "tutor" && method === "findUnique") return { userId: "u-tutor" };
            if (name === "auditLog" && method === "create") return { id: "a-1" };
            if (method === "findMany") return [];
            if (method === "count") return 0;
            return null;
          };
        },
      },
    );

  const client = new Proxy(
    {},
    {
      get(_t, key: string) {
        if (key === "$transaction") {
          return async (fn: (tx: unknown) => Promise<unknown>) => fn(client);
        }
        return model(key, state.calls);
      },
    },
  );

  return { prisma: client };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
  requireCapability: async () => ({ userId: "u-staff", staffId: "st-1", username: "ops", scopes: [] }),
  requireConfirmed: async () => ({ userId: "u-staff", staffId: "st-1", username: "ops", scopes: [] }),
}));

vi.mock("../audit", () => ({
  AuditRequiredError: class extends Error {},
  mutateAs: async (_ctx: unknown, spec: { run: (tx: unknown) => Promise<unknown>; action?: string }) => {
    state.calls.push({ path: `audit:${spec.action ?? "?"}`, args: [] });
    // Deliberately does not swallow a throw: these actions rely on a throw
    // rolling the group back, and a mock that caught it would make the
    // compare-and-swap look safe when it is not.
    return db.prisma.$transaction((tx) => spec.run(tx));
  },
}));

const revalidated = vi.hoisted(() => ({ tags: [] as string[], paths: [] as string[] }));
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => revalidated.paths.push(p),
  revalidateTag: (t: string) => revalidated.tags.push(t),
}));

const notify = vi.hoisted(() => ({ notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })) }));
vi.mock("@/lib/notify/user", () => notify);

const { approveReviewAction, rejectReviewAction, replyToReviewAction, requestReviewAction } =
  await import("../review-actions");

function form(entries: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
}

function patchOf(): Record<string, unknown> | null {
  const call = state.calls.find((c) => c.path === "tutorReview.updateMany");
  if (!call) return null;
  return (call.args[0] as { data: Record<string, unknown> }).data;
}

beforeEach(() => {
  state.calls.length = 0;
  revalidated.tags.length = 0;
  revalidated.paths.length = 0;
  state.applied = 1;
  state.alreadyReviewed = 0;
  state.suppression = null;
  state.priorRequests = [];
  state.recipient = { id: "u-student", email: "parent@example.com" };
  state.review = {
    id: "rev-1",
    tutorId: "tut-1",
    authorName: "Aisha's mother",
    rating: 5,
    quote: "Vikram explained vectors in a way she finally understood.",
    status: "review",
    createdAt: new Date("2026-04-01T10:00:00Z"),
    featured: false,
    authorUserId: "u-student",
    sessionId: "s-1",
    moderatedAt: null,
    rejectionReason: null,
    replyBody: null,
  };
  state.session = { id: "s-1", tutorId: "tut-1", status: "completed", studentId: "u-student" };
});

describe("rejecting a review", () => {
  it("archives it and clears featured, so it cannot reach a public profile", async () => {
    /**
     * Every public read filters `status: "published"` —
     * `src/lib/cms/public-reviews.ts`, `/api/tutor/overview` and the marketing
     * review page all do. `archived` is therefore invisible publicly, but only
     * if `featured` is cleared too: a rejected review still flagged for the
     * carousel is a bug waiting for the next deploy to surface it.
     */
    state.review = { ...(state.review as Record<string, unknown>), featured: true };

    const result = await rejectReviewAction(
      form({ reviewId: "rev-1", reason: "author has no completed class with this tutor" }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    const patch = patchOf()!;
    expect(patch.status).toBe("archived");
    expect(patch.featured, "a rejected review was left flagged for the carousel").toBe(false);
    expect(patch.rejectionReason).toMatch(/no completed class/);
  });

  it("refuses a reason under the eight-character floor", async () => {
    // The reason is stored on the row and read by the next operator. "spam" is
    // not something anybody can act on.
    const result = await rejectReviewAction(form({ reviewId: "rev-1", reason: "fake" }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/at least 8 characters/i);
    expect(patchOf(), "a write happened despite the refusal").toBeNull();
  });

  it("busts the cached public carousel", async () => {
    /**
     * `public-reviews.ts` caches per tutor with a 300-second revalidate.
     * Without this, a rejected review stays on the tutor's profile for up to
     * five minutes — which is exactly the window in which somebody checks
     * whether the rejection worked and concludes it did not.
     */
    await rejectReviewAction(form({ reviewId: "rev-1", reason: "duplicate of rev-0" }));

    expect(revalidated.tags).toContain("cms:tutor-reviews:tut-1");
  });
});

describe("approving a review", () => {
  it("tells the tutor it is live, and a notify failure does not fail the approval", async () => {
    notify.notifyUsers.mockResolvedValueOnce({ created: 0, duplicates: 0, error: "down" });
    const result = await approveReviewAction(form({ reviewId: "rev-1", reason: "verified against the class" }));
    expect(result.ok).toBe(true);
    expect(notify.notifyUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "review.published", subjectType: "TutorReview", subjectId: "rev-1" }),
      ["u-tutor"],
    );
  });

  it("publishes and clears any stale rejection reason", async () => {
    // A published review carrying last month's rejection note reads, to the
    // next operator, as a review that is live by mistake.
    state.review = { ...(state.review as Record<string, unknown>), rejectionReason: "was a duplicate" };

    const result = await approveReviewAction(form({ reviewId: "rev-1", reason: "verified against the class" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    const patch = patchOf()!;
    expect(patch.status).toBe("published");
    expect(patch.rejectionReason).toBeNull();
  });

  it("does not touch featured when the operator did not say", async () => {
    /**
     * The asymmetry that is easy to get wrong. "Published" and "featured" are
     * different claims — one is "this is real", the other is "put it in the
     * marketing carousel". Deriving one from the other means approving an
     * already-featured review silently demotes it.
     */
    await approveReviewAction(form({ reviewId: "rev-1", reason: "checked with the family" }));

    expect(Object.hasOwn(patchOf()!, "featured")).toBe(false);
  });

  it("sets featured only when asked", async () => {
    await approveReviewAction(
      form({ reviewId: "rev-1", featured: "yes", reason: "excellent, use on the city page" }),
    );
    expect(patchOf()!.featured).toBe(true);
  });
});

describe("two operators at the same queue", () => {
  it("refuses the loser instead of overwriting the winner", async () => {
    /**
     * The guard is a compare-and-swap in the Prisma `where`: the row must still
     * hold the status this decision was taken against. Without it both
     * operators succeed and the second silently overwrites the first, with
     * nothing in either audit row saying so.
     */
    state.applied = 0;

    const result = await rejectReviewAction(form({ reviewId: "rev-1", reason: "clearly fabricated" }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/changed while you were looking at it/i);
  });

  it("claims the status it read, in the where clause", async () => {
    await approveReviewAction(form({ reviewId: "rev-1", reason: "verified by phone" }));

    const where = (state.calls.find((c) => c.path === "tutorReview.updateMany")!.args[0] as {
      where: Record<string, unknown>;
    }).where;
    expect(where.id).toBe("rev-1");
    expect(where.status, "the update did not claim the status it read").toBe("review");
  });
});

describe("replying as the business", () => {
  it("stores the reply and leaves the status alone", async () => {
    const result = await replyToReviewAction(
      form({ reviewId: "rev-1", body: "Thank you — we have passed this to Vikram.", reason: "parent thanked us" }),
    );

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    const patch = patchOf()!;
    expect(patch.replyBody).toMatch(/passed this to Vikram/);
    expect(Object.hasOwn(patch, "status"), "a reply changed the moderation status").toBe(false);
  });

  it("refuses an empty reply", async () => {
    const result = await replyToReviewAction(form({ reviewId: "rev-1", body: "   ", reason: "oops" }));
    expect(result.ok).toBe(false);
    expect(patchOf()).toBeNull();
  });
});

describe("asking a family for a review", () => {
  it("queues a request for a completed class", async () => {
    const result = await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    // Says plainly that nothing was emailed, rather than implying it was.
    expect(result.ok ? result.message : "").toMatch(/nothing has been emailed/i);
  });

  it("generates an unguessable single-use token", async () => {
    /**
     * This token is a bearer credential: it lets a parent answer without
     * logging in, and it is what attributes a review to an ask. A guessable
     * one is a way to manufacture reviews for any tutor, so it must be CSPRNG
     * output and long — not a cuid, not a counter, not the session id.
     */
    await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));

    const created = state.calls.find((c) => c.path === "reviewRequest.create")!;
    const token = String((created.args[0] as { data: { token: string } }).data.token);

    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(token).not.toContain("s-1");
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("will not ask a suppressed address", async () => {
    /**
     * The worst mail this platform could send: low-urgency, high-volume
     * traffic aimed at somebody who has already hard-bounced or pressed spam.
     * An unreleased `EmailSuppression` row is an opt-out, and "the campaign
     * was already queued" is not an exception to it.
     */
    state.suppression = { id: "sup-1" };

    const result = await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/opted out/i);
    expect(state.calls.some((c) => c.path === "reviewRequest.create")).toBe(false);
  });

  it("will not ask about a class that did not happen", async () => {
    for (const status of ["scheduled", "cancelled", "no_show", "rescheduled"]) {
      state.calls.length = 0;
      state.session = { ...(state.session as Record<string, unknown>), status };

      const result = await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));
      expect(result.ok, `${status} was treated as reviewable`).toBe(false);
      expect(state.calls.some((c) => c.path === "reviewRequest.create")).toBe(false);
    }
  });

  it("will not nag — one outstanding ask is enough", async () => {
    state.priorRequests = [
      { id: "rr-0", status: "sent", createdAt: new Date("2026-03-01T00:00:00Z"), sessionId: "s-0" },
    ];

    const result = await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/still outstanding/i);
  });

  it("will not ask somebody who already reviewed this tutor", async () => {
    state.alreadyReviewed = 1;

    const result = await requestReviewAction(form({ sessionId: "s-1", reason: "term finished well" }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/already reviewed/i);
  });
});
