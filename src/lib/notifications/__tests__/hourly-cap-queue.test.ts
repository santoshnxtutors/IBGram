import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The configurable global cap, and the queue it fills.
 *
 * Crossing the cap records a message as `queued` with the guard's reason. Until
 * the drain existed nothing ever read those rows again, so "queued" meant
 * "dropped, quietly". These tests pin the two halves: the cap an operator sets
 * is the one the guard applies (inside a fixed range), and the drain sends what
 * was held exactly once, oldest first, only while the hour has room.
 */

const db = vi.hoisted(() => ({
  outboundMessage: {
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  emailSuppression: { findFirst: vi.fn() },
  siteSetting: { findUnique: vi.fn() },
}));
const mail = vi.hoisted(() => ({ sendMailWithId: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/mail", () => ({ sendMailWithId: mail.sendMailWithId }));
vi.mock("@/lib/notify", () => ({ escalationRecipients: vi.fn(async () => []), raiseNotification: vi.fn(async () => ({ error: null })) }));

const { drainQueuedEmails, readHourlyCap } = await import("../send");
const { EMAIL_HOURLY_CAP_KEY, EMAIL_KILL_SWITCH_KEY, GLOBAL_HOURLY, GLOBAL_HOURLY_RANGE, guard, hourlyCapFromSetting } = await import("../types");

const NOW = new Date("2026-12-08T10:00:00.000Z");

/** A row the global cap held: queued, with the guard's reason in `error`. */
function held(overrides: Record<string, unknown> = {}) {
  return {
    id: "old1",
    toRef: "aarav@example.com",
    subject: "Your class moved",
    body: "Hi Aarav,\n\nYour class is now at 5pm & not 4pm.",
    templateKey: "class.rescheduled",
    ruleId: null,
    createdAt: new Date("2026-12-08T09:10:00.000Z"),
    ...overrides,
  };
}

let cap: unknown = null;

beforeEach(() => {
  vi.clearAllMocks();
  cap = null;
  db.siteSetting.findUnique.mockImplementation(async (args: { where: { key: string } }) =>
    args.where.key === EMAIL_HOURLY_CAP_KEY && cap ? { value: cap } : null,
  );
  db.outboundMessage.updateMany.mockResolvedValue({ count: 1 });
  db.outboundMessage.count.mockResolvedValue(0);
  db.outboundMessage.findFirst.mockResolvedValue(null);
  db.outboundMessage.findMany.mockResolvedValue([]);
  db.outboundMessage.create.mockResolvedValue({ id: "new1" });
  db.outboundMessage.update.mockResolvedValue({ id: "x" });
  db.emailSuppression.findFirst.mockResolvedValue(null);
  mail.sendMailWithId.mockResolvedValue({ ok: true, messageId: "ses-1" });
});

describe("the configured cap", () => {
  it("reads a cap inside the range and falls back to the constant for anything else", () => {
    expect(hourlyCapFromSetting({ perHour: 1200 })).toBe(1200);
    expect(hourlyCapFromSetting({ perHour: GLOBAL_HOURLY_RANGE.min })).toBe(GLOBAL_HOURLY_RANGE.min);
    expect(hourlyCapFromSetting({ perHour: GLOBAL_HOURLY_RANGE.max })).toBe(GLOBAL_HOURLY_RANGE.max);
    // Out of range, fractional, a string, or no row at all: the reviewed default.
    for (const value of [{ perHour: 49 }, { perHour: 5001 }, { perHour: 120.5 }, { perHour: "900" }, null, [], "x"]) {
      expect(hourlyCapFromSetting(value)).toBe(GLOBAL_HOURLY);
    }
  });

  it("is what the guard queues at, with transactional mail's headroom on top of it", () => {
    const ask = {
      address: "a@example.com",
      killSwitchOn: false,
      suppressed: false,
      sentToThisAddressLastHour: 0,
      sentToThisAddressLastDay: 0,
      minutesSinceRuleLastSent: null,
      ruleThrottleMinutes: 0,
    };
    expect(guard({ ...ask, eventType: "demo.requested", sentGloballyLastHour: 100, globalHourlyCap: 100 })).toMatchObject({
      allow: false,
      reason: "global-hourly",
    });
    expect(guard({ ...ask, eventType: "demo.requested", sentGloballyLastHour: 99, globalHourlyCap: 100 }).allow).toBe(true);
    // A receipt still goes: the headroom sits above the configured cap too.
    expect(guard({ ...ask, eventType: "payment.succeeded", sentGloballyLastHour: 100, globalHourlyCap: 100 }).allow).toBe(true);
    // No configured cap: the constant, as before.
    expect(guard({ ...ask, eventType: "demo.requested", sentGloballyLastHour: GLOBAL_HOURLY - 1 }).allow).toBe(true);
  });

  it("is read from SiteSetting, and an unreadable setting is the default rather than an open tap", async () => {
    cap = { perHour: 900 };
    expect(await readHourlyCap()).toBe(900);

    db.siteSetting.findUnique.mockRejectedValueOnce(new Error("connection reset"));
    expect(await readHourlyCap()).toBe(GLOBAL_HOURLY);
  });
});

describe("drainQueuedEmails", () => {
  it("re-sends a held receipt as a receipt, past the kill switch and the per-recipient cap", async () => {
    db.siteSetting.findUnique.mockImplementation(async (args: { where: { key: string } }) =>
      args.where.key === EMAIL_KILL_SWITCH_KEY ? { value: { on: true } } : null,
    );
    // The hourly room is read first; every later count is this address's.
    db.outboundMessage.count.mockResolvedValueOnce(0).mockResolvedValue(20);
    db.outboundMessage.findMany.mockResolvedValue([
      held({ error: "1000 emails sent this hour (cap 1000); queued [event: payment.succeeded]" }),
    ]);

    expect(await drainQueuedEmails(NOW)).toMatchObject({ resent: 1, failed: 0 });
  });

  it("closes rows held for over a day instead of sending them late", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 2 });

    const out = await drainQueuedEmails(NOW);

    expect(out.closed).toBe(2);
    const [stale] = db.outboundMessage.updateMany.mock.calls[0]!;
    expect(stale.where).toMatchObject({ channel: "email", status: "queued", error: { not: null } });
    expect(stale.where.createdAt).toEqual({ lt: new Date(NOW.getTime() - 24 * 60 * 60_000) });
    expect(stale.data.status).toBe("failed");
  });

  it("takes only as many held rows as the hour has room for, under the configured cap", async () => {
    cap = { perHour: 1000 };
    db.outboundMessage.count.mockResolvedValue(960);

    await drainQueuedEmails(NOW);

    const [query] = db.outboundMessage.findMany.mock.calls[0]!;
    expect(query.take).toBe(40);
    expect(query.orderBy).toEqual({ createdAt: "asc" });
    // A row in flight is queued with no error; only held ones are read.
    expect(query.where).toMatchObject({ status: "queued", error: { not: null } });
  });

  it("reads nothing when the hour is already full", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 });
    db.outboundMessage.count.mockResolvedValue(GLOBAL_HOURLY);

    expect(await drainQueuedEmails(NOW)).toEqual({ resent: 0, closed: 0, failed: 0 });
    expect(db.outboundMessage.findMany).not.toHaveBeenCalled();
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
  });

  it("claims a held row, re-sends it through the guard as a new row, and points the old one at it", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.outboundMessage.findMany.mockResolvedValue([held()]);

    const out = await drainQueuedEmails(NOW);

    expect(out).toEqual({ resent: 1, closed: 0, failed: 0 });
    // Claimed before anything else, so a second sweep cannot send it too.
    const [claim] = db.outboundMessage.updateMany.mock.calls[1]!;
    expect(claim.where).toEqual({ id: "old1", status: "queued", error: { not: null } });
    expect(claim.data.status).toBe("throttled");

    // A new row through the guard, with the stored text and HTML made from it.
    expect(db.outboundMessage.create).toHaveBeenCalledTimes(1);
    const [sentMail] = mail.sendMailWithId.mock.calls[0]!;
    expect(sentMail).toMatchObject({ to: "aarav@example.com", subject: "Your class moved" });
    expect(sentMail.html).toContain("5pm &amp; not 4pm");
    expect(sentMail.html).toContain("<p>Hi Aarav,</p>");

    const oldStamp = db.outboundMessage.update.mock.calls.find(([args]) => args.where.id === "old1");
    expect(oldStamp?.[0].data.error).toMatch(/re-sent from the queue as message new1 \(sent\)/);
  });

  it("leaves a row another sweep already claimed", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 0 });
    db.outboundMessage.findMany.mockResolvedValue([held()]);

    expect(await drainQueuedEmails(NOW)).toEqual({ resent: 0, closed: 0, failed: 0 });
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
  });

  it("never re-sends credentials from the log", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.outboundMessage.findMany.mockResolvedValue([held({ templateKey: "tutor.credentials" })]);

    const out = await drainQueuedEmails(NOW);

    expect(out).toEqual({ resent: 0, closed: 1, failed: 0 });
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
    expect(db.outboundMessage.update).toHaveBeenCalledWith({
      where: { id: "old1" },
      data: expect.objectContaining({ status: "failed", error: expect.stringMatching(/re-issue/) }),
    });
  });

  it("counts a row the cap holds again as failed to re-send, without queuing it twice", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.outboundMessage.findMany.mockResolvedValue([held()]);
    // Room when the drain counted, full by the time the guard counts. The
    // guard counts this address's hour and day first, then the global hour.
    db.outboundMessage.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(GLOBAL_HOURLY);

    const out = await drainQueuedEmails(NOW);

    expect(out).toEqual({ resent: 0, closed: 0, failed: 1 });
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
    // The old row stays claimed (throttled) and names the new queued row.
    const oldStamp = db.outboundMessage.update.mock.calls.find(([args]) => args.where.id === "old1");
    expect(oldStamp?.[0].data).not.toHaveProperty("status");
    expect(oldStamp?.[0].data.error).toMatch(/\(queued\)/);
  });
});
