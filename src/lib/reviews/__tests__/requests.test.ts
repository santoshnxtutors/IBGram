/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Review requests end to end, with the database mocked: the after-class ask,
 * its delivery through the guarded mail path and the in-app notice, and the
 * signed link that files a verified review once.
 */

const db = vi.hoisted(() => ({
  teachingSession: { findMany: vi.fn() },
  reviewRequest: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  tutorReview: { findMany: vi.fn(), create: vi.fn() },
  user: { findMany: vi.fn() },
  emailSuppression: { findMany: vi.fn() },
  notificationPreference: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
const mail = vi.hoisted(() => ({ sendGuardedEmail: vi.fn() }));
const inapp = vi.hoisted(() => ({ notifyUsers: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/send", () => mail);
vi.mock("@/lib/notify/user", () => inapp);

const { afterClassRequestId, openReviewInvite, submitInvitedReview, sweepReviewRequests } = await import("../requests");

const NOW = new Date("2026-12-08T10:00:00Z");
const DAY = 86_400_000;
const TOKEN = "A".repeat(43);

const DUE = {
  id: "rr-1",
  token: TOKEN,
  expiresAt: null,
  recipientId: "stu-1",
  tutor: { slug: "priya", displayName: "Priya <b>", deletedAt: null },
  recipient: { email: "stu@example.com", firstName: "Aarav", lastName: "M", deletedAt: null },
  session: { subject: "Physics" },
};

let due: unknown[] = [];
let priors: unknown[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  due = [];
  priors = [];
  db.reviewRequest.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
    args.where.recipientId ? priors : due,
  );
  db.reviewRequest.updateMany.mockResolvedValue({ count: 1 });
  db.reviewRequest.create.mockResolvedValue({ id: "created" });
  db.teachingSession.findMany.mockResolvedValue([]);
  db.tutorReview.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([{ id: "stu-1", email: "Stu@Example.com" }]);
  db.emailSuppression.findMany.mockResolvedValue([]);
  db.notificationPreference.findUnique.mockResolvedValue(null);
  mail.sendGuardedEmail.mockResolvedValue({ ok: true, messageId: "m-1", status: "sent" });
  inapp.notifyUsers.mockResolvedValue({ created: 1, duplicates: 0, error: null });
});

const COMPLETED = { id: "s-1", tutorId: "tut-1", studentId: "stu-1", status: "completed", scheduledAt: new Date("2026-12-07T10:00:00Z") };

describe("sweepReviewRequests: asking", () => {
  it("asks after a recent completed class, under the pair's own id", async () => {
    db.teachingSession.findMany.mockResolvedValue([COMPLETED]);

    const result = await sweepReviewRequests(NOW);

    expect(result).toMatchObject({ state: "ran", asked: 1, failed: 0 });
    const { where } = db.teachingSession.findMany.mock.calls[0]![0];
    expect(where.status).toBe("completed");
    // Over (two hours on) and recent (the last week).
    expect(where.scheduledAt.lte.getTime()).toBe(NOW.getTime() - 2 * 3_600_000);
    expect(where.scheduledAt.gte.getTime()).toBe(NOW.getTime() - 7 * DAY);

    const { data } = db.reviewRequest.create.mock.calls[0]![0];
    expect(data).toMatchObject({
      id: afterClassRequestId("stu-1", "tut-1"),
      campaign: "after-class",
      status: "pending",
      sessionId: "s-1",
      recipientEmail: "stu@example.com",
    });
    expect(data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("never asks a pair twice, and an overlapping run losing the race is not a failure", async () => {
    db.teachingSession.findMany.mockResolvedValue([COMPLETED]);
    priors = [{ id: "rr-0", status: "submitted", createdAt: new Date("2026-06-01"), sessionId: "s-0", tutorId: "tut-1", recipientId: "stu-1" }];
    expect(await sweepReviewRequests(NOW)).toMatchObject({ asked: 0, skipped: 1 });
    expect(db.reviewRequest.create).not.toHaveBeenCalled();

    priors = [];
    db.reviewRequest.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    expect(await sweepReviewRequests(NOW)).toMatchObject({ asked: 0, failed: 0 });
  });

  it("answers not-migrated instead of throwing every tick", async () => {
    db.reviewRequest.updateMany.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    expect(await sweepReviewRequests(NOW)).toEqual({ state: "not-migrated" });
  });
});

describe("sweepReviewRequests: delivering", () => {
  it("claims the ask, then sends the signed link by email and in-app", async () => {
    due = [DUE];

    const result = await sweepReviewRequests(NOW);

    expect(result).toMatchObject({ sent: 1, failed: 0 });
    const claim = db.reviewRequest.updateMany.mock.calls.find(([args]) => args.data.status === "sent")![0];
    expect(claim.where).toEqual({ id: "rr-1", status: "pending" });
    expect(claim.data.expiresAt.getTime()).toBe(NOW.getTime() + 30 * DAY);

    const email = mail.sendGuardedEmail.mock.calls[0]![0];
    expect(email.eventType).toBe("review.requested");
    expect(email.to).toBe("stu@example.com");
    expect(email.html).toContain(`/review/priya/?t=${TOKEN}`);
    expect(email.subject).toBe("How was your class with Priya <b>?");
    // The tutor typed that name: it is escaped in the body, never raw HTML.
    expect(email.html).not.toContain("Priya <b>");

    expect(inapp.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "review.requested", href: `/review/priya/?t=${TOKEN}`, subjectId: "rr-1" }),
      ["stu-1"],
    );
  });

  it("ends the ask for somebody who switched these off, and sends nothing", async () => {
    due = [DUE];
    db.notificationPreference.findUnique.mockResolvedValue({ channels: [] });

    expect(await sweepReviewRequests(NOW)).toMatchObject({ cancelled: 1, sent: 0 });
    expect(db.reviewRequest.updateMany).toHaveBeenCalledWith({ where: { id: "rr-1", status: "pending" }, data: { status: "cancelled" } });
    expect(mail.sendGuardedEmail).not.toHaveBeenCalled();
    expect(inapp.notifyUsers).not.toHaveBeenCalled();
  });

  it("puts it back to pending when neither channel took it, and carries on", async () => {
    due = [DUE, { ...DUE, id: "rr-2" }];
    inapp.notifyUsers.mockResolvedValue({ created: 0, duplicates: 0, error: "down" });
    mail.sendGuardedEmail.mockResolvedValueOnce({ ok: false, messageId: "m", status: "failed", refusal: null, detail: "x" });

    const result = await sweepReviewRequests(NOW);

    expect(db.reviewRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "rr-1", status: "sent" },
      data: { status: "pending", sentAt: null },
    });
    // The second row's email went, so it counts as sent.
    expect(result).toMatchObject({ failed: 1, sent: 1 });
  });
});

describe("the signed link", () => {
  const row = {
    id: "rr-1",
    tutorId: "tut-1",
    status: "sent",
    expiresAt: new Date(NOW.getTime() + DAY),
    recipientId: "stu-1",
    sessionId: "s-1",
    recipient: { firstName: "Aarav", lastName: "M" },
    session: { subject: "Physics" },
  };

  it("opens prefilled for the right tutor and marks the ask opened", async () => {
    db.reviewRequest.findUnique.mockResolvedValue(row);

    expect(await openReviewInvite(TOKEN, "tut-1", NOW)).toEqual({
      state: "ready",
      token: TOKEN,
      name: "Aarav M",
      classLabel: "Physics",
    });
    expect(db.reviewRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "rr-1", status: { in: ["pending", "sent"] } },
      data: { status: "opened", openedAt: NOW },
    });
  });

  it("refuses another tutor's link, an expired one and a malformed one", async () => {
    db.reviewRequest.findUnique.mockResolvedValue(row);
    expect(await openReviewInvite(TOKEN, "tut-2", NOW)).toMatchObject({ state: "unusable" });

    db.reviewRequest.findUnique.mockResolvedValue({ ...row, expiresAt: new Date(NOW.getTime() - 1) });
    expect(await openReviewInvite(TOKEN, "tut-1", NOW)).toMatchObject({ state: "unusable", reason: expect.stringMatching(/expired/) });

    expect(await openReviewInvite("short", "tut-1", NOW)).toMatchObject({ state: "unusable" });
    expect(db.reviewRequest.updateMany).not.toHaveBeenCalled();
  });

  const review = { authorName: "Aarav", authorRole: null, location: null, curriculum: null, rating: 5, quote: "Clear and patient every week." };

  it("files a verified review once: attributed to the student and anchored to the class", async () => {
    db.reviewRequest.findUnique.mockResolvedValue(row);
    db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => run(db));
    db.tutorReview.create.mockResolvedValue({ id: "rev-9" });

    expect(await submitInvitedReview({ token: TOKEN, tutorId: "tut-1", review, now: NOW })).toEqual({ ok: true, reviewId: "rev-9" });

    const claim = db.reviewRequest.updateMany.mock.calls[0]![0];
    expect(claim.where).toMatchObject({ id: "rr-1", status: { in: ["pending", "sent", "opened"] } });
    expect(claim.data).toEqual({ status: "submitted", respondedAt: NOW });
    expect(db.tutorReview.create.mock.calls[0]![0].data).toMatchObject({
      tutorId: "tut-1",
      authorUserId: "stu-1",
      sessionId: "s-1",
      status: "review",
    });
    expect(db.reviewRequest.update).toHaveBeenCalledWith({ where: { id: "rr-1" }, data: { reviewId: "rev-9" } });
  });

  it("refuses a second submit that lost the claim, and writes no review", async () => {
    db.reviewRequest.findUnique.mockResolvedValue(row);
    db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => run(db));
    db.reviewRequest.updateMany.mockResolvedValue({ count: 0 });

    expect(await submitInvitedReview({ token: TOKEN, tutorId: "tut-1", review, now: NOW })).toMatchObject({ ok: false, status: 410 });
    expect(db.tutorReview.create).not.toHaveBeenCalled();
  });
});
