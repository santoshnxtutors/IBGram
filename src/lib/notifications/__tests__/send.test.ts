import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The guarded send path and the dispatcher.
 *
 * Four behaviours, each of which is invisible when it breaks:
 *
 *   1. **The row is written before the attempt.** If the order is the other
 *      way round, a send that crashes mid-flight leaves nothing behind, and
 *      "did we email them?" has no answer precisely when somebody is asking.
 *   2. **A refusal is recorded.** A throttled message with no row is
 *      indistinguishable from a message nobody ever tried to send.
 *   3. **A dry-run rule sends nothing.** The whole value of dry-run is being
 *      able to watch a new rule for a day; one real email out of it and the
 *      feature is worse than useless.
 *   4. **A broken template row still sends.** A template editor that can
 *      break transactional email by saving a typo is worse than no template
 *      editor at all.
 *
 * `@/lib/db` and `@/lib/mail` are mocked: the migration for these tables is
 * not applied, and a test that needs a mail server is a test nobody runs.
 */

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  outboundMessage: {
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
  },
  emailSuppression: { findFirst: vi.fn() },
  siteSetting: { findUnique: vi.fn() },
  emailTemplate: { findFirst: vi.fn() },
  notificationRule: { findMany: vi.fn() },
  notificationPreference: { findMany: vi.fn() },
  notification: { findMany: vi.fn(), createMany: vi.fn() },
  staffMember: { findFirst: vi.fn(), findMany: vi.fn() },
  familyMember: { findMany: vi.fn() },
  user: { findFirst: vi.fn(), findMany: vi.fn() },
  eventLog: { create: vi.fn() },
}));

const mail = vi.hoisted(() => ({ sendMailWithId: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/mail", () => ({
  sendMailWithId: mail.sendMailWithId,
  emailLayout: (heading: string, body: string) => `<!doctype html><html><h1>${heading}</h1>${body}</html>`,
}));

const { sendGuardedEmail } = await import("../send");
const { dispatchEvent } = await import("../event");

/** A rule row as `dispatchEvent` selects it. */
function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "rule1",
    eventType: "user.credentials",
    audience: "user",
    audienceRef: "u1",
    channels: ["email"],
    templateKey: null,
    throttleMinutes: 0,
    dryRun: false,
    ...overrides,
  };
}

const RECIPIENT = { id: "u1", email: "Aarav@Example.com", firstName: "Aarav", lastName: "Shah" };

beforeEach(() => {
  vi.clearAllMocks();

  // Nothing sent, nothing suppressed, switch off, transport working.
  db.outboundMessage.create.mockResolvedValue({ id: "msg1" });
  db.outboundMessage.createMany.mockResolvedValue({ count: 0 });
  db.outboundMessage.update.mockResolvedValue({ id: "msg1" });
  db.outboundMessage.count.mockResolvedValue(0);
  db.outboundMessage.findFirst.mockResolvedValue(null);
  db.emailSuppression.findFirst.mockResolvedValue(null);
  db.siteSetting.findUnique.mockResolvedValue(null);
  db.emailTemplate.findFirst.mockResolvedValue(null);
  db.notificationRule.findMany.mockResolvedValue([]);
  db.notificationPreference.findMany.mockResolvedValue([]);
  db.notification.findMany.mockResolvedValue([]);
  db.notification.createMany.mockResolvedValue({ count: 0 });
  db.staffMember.findFirst.mockResolvedValue(null);
  db.staffMember.findMany.mockResolvedValue([]);
  db.familyMember.findMany.mockResolvedValue([]);
  db.user.findFirst.mockResolvedValue(RECIPIENT);
  db.user.findMany.mockResolvedValue([]);
  mail.sendMailWithId.mockResolvedValue({ ok: true, messageId: "ses-msg-1" });
});

const letter = {
  eventType: "demo.requested",
  to: "Aarav@Example.com",
  subject: "Your demo is booked",
  html: "<p>Booked</p>",
  text: "Booked",
};

describe("sendGuardedEmail", () => {
  it("records the provider's message id, so a bounce can find this exact row", async () => {
    /**
     * SES's bounce notification carries the id of the message that bounced,
     * and `/api/webhooks/ses` stamps the matching `OutboundMessage` with it.
     *
     * Without the id the webhook can only match on the recipient's ADDRESS,
     * which stops being unique the moment somebody has been emailed twice —
     * it then has to guess at the newest `sent` row and can mark a later
     * message that was delivered perfectly as bounced.
     */
    await sendGuardedEmail(letter);

    const stamped = db.outboundMessage.update.mock.calls.at(-1)![0];
    expect(stamped.data.status).toBe("sent");
    expect(stamped.data.providerId, "the provider id was not recorded").toBe("ses-msg-1");
  });

  it("still records the send when the transport gives no id", async () => {
    // Not every transport returns one. A missing id must leave the field
    // alone rather than writing null over a column the webhook reads.
    mail.sendMailWithId.mockResolvedValue({ ok: true, messageId: null });

    const result = await sendGuardedEmail(letter);

    expect(result.ok).toBe(true);
    const stamped = db.outboundMessage.update.mock.calls.at(-1)![0];
    expect(stamped.data.status).toBe("sent");
    expect("providerId" in stamped.data).toBe(false);
  });

  it("writes the OutboundMessage row before it attempts the send", async () => {
    const order: string[] = [];
    db.outboundMessage.create.mockImplementation(async () => {
      order.push("row");
      return { id: "msg1" };
    });
    mail.sendMailWithId.mockImplementation(async () => {
      order.push("send");
      return { ok: true, messageId: "ses-msg-1" };
    });

    const result = await sendGuardedEmail(letter);

    expect(result.ok).toBe(true);
    expect(order).toEqual(["row", "send"]);

    // And the row exists before the outcome is known, so a crash mid-send
    // still leaves a trace.
    expect(db.outboundMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ channel: "email", status: "queued", toRef: "aarav@example.com" }),
      }),
    );
    expect(db.outboundMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "sent" }) }),
    );
  });

  it("lower-cases the address everywhere it is counted, compared and stored", async () => {
    await sendGuardedEmail(letter);

    expect(db.emailSuppression.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ address: "aarav@example.com" }) }),
    );
    expect(mail.sendMailWithId).toHaveBeenCalledWith(expect.objectContaining({ to: "aarav@example.com" }));
  });

  it("records a refused send with the guard's status and sends nothing", async () => {
    db.outboundMessage.count.mockResolvedValue(5); // at the hourly ceiling

    const result = await sendGuardedEmail(letter);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.refusal).toBe("per-recipient-hourly");
    expect(result.status).toBe("throttled");
    expect(mail.sendMailWithId).not.toHaveBeenCalled();

    // Recorded, never silently dropped.
    expect(db.outboundMessage.update).toHaveBeenCalledWith({
      where: { id: "msg1" },
      data: { status: "throttled", error: expect.stringContaining("limit 5") },
    });
  });

  it("records a suppressed transactional send and still refuses it", async () => {
    db.emailSuppression.findFirst.mockResolvedValue({ id: "sup1" });

    const result = await sendGuardedEmail({ ...letter, eventType: "payment.succeeded" });

    expect(result.ok === false && result.refusal).toBe("suppressed");
    expect(result.status).toBe("suppressed");
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
  });

  it("raises an urgent staff notification when the global cap is crossed", async () => {
    // The per-address counts are the first two calls, the global one the third.
    db.outboundMessage.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(500);
    db.staffMember.findMany.mockResolvedValue([{ id: "s1" }]);
    db.notification.createMany.mockResolvedValue({ count: 1 });

    const result = await sendGuardedEmail(letter);

    expect(result.status).toBe("queued");
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
    expect(db.notification.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ kind: "email.global_cap", priority: "urgent", staffId: "s1" })],
    });
  });

  it("reads the kill switch from SiteSetting and halts non-transactional mail", async () => {
    db.siteSetting.findUnique.mockResolvedValue({ value: { on: true } });

    const halted = await sendGuardedEmail(letter);
    expect(halted.ok === false && halted.refusal).toBe("kill-switch");
    expect(mail.sendMailWithId).not.toHaveBeenCalled();

    const receipt = await sendGuardedEmail({ ...letter, eventType: "payment.succeeded" });
    expect(receipt.ok).toBe(true);
    expect(mail.sendMailWithId).toHaveBeenCalledTimes(1);
  });

  it("never throws, whatever the database does", async () => {
    db.outboundMessage.create.mockRejectedValue(new Error("relation does not exist"));

    const result = await sendGuardedEmail(letter);

    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.ok === false && result.detail).toContain("relation does not exist");
  });

  it("reports a transport failure as failed rather than throwing", async () => {
    mail.sendMailWithId.mockResolvedValue(false);

    const result = await sendGuardedEmail(letter);

    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(db.outboundMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
  });
});

describe("dispatchEvent", () => {
  const event = { id: "ev1", type: "user.credentials", subjectType: "User", subjectId: "u1", payload: {} };

  it("writes dry-run rows and sends nothing at all", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ dryRun: true, channels: ["inapp", "email"] })]);

    const result = await dispatchEvent(event);

    expect(result.error).toBeNull();
    expect(result.dryRun).toBe(2);
    expect(result.emails).toBe(0);
    expect(result.inapp).toBe(0);

    expect(mail.sendMailWithId).not.toHaveBeenCalled();
    // No guarded send was even started, so no "queued" row.
    expect(db.outboundMessage.create).not.toHaveBeenCalled();
    // And no in-app rows: a rule being watched must not fill an inbox either.
    expect(db.notification.createMany).not.toHaveBeenCalled();

    expect(db.outboundMessage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ channel: "email", status: "dry-run", toRef: "aarav@example.com" }),
        expect.objectContaining({ channel: "inapp", status: "dry-run", toRef: "u1" }),
      ],
    });
  });

  it("falls back to the built-in template when the row cannot be rendered, and still sends", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ templateKey: "tutor.credentials" })]);
    db.emailTemplate.findFirst.mockResolvedValue({
      // A row that blows up on render — the shape a typo in the editor takes
      // once it has been through the database.
      get subject(): string {
        throw new Error("template is broken");
      },
      bodyHtml: "<p>{{name}}</p>",
      bodyText: "{{name}}",
    });

    const result = await dispatchEvent(event);

    expect(result.error).toBeNull();
    expect(result.emails).toBe(1);
    expect(mail.sendMailWithId).toHaveBeenCalledTimes(1);
    expect(mail.sendMailWithId).toHaveBeenCalledWith(
      expect.objectContaining({ subject: "Your IB Gram tutor login details" }),
    );
  });

  it("honours an explicit opt-out and an absent preference differently", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ channels: ["email"] })]);

    // Absent: follow the rule.
    db.notificationPreference.findMany.mockResolvedValue([]);
    expect((await dispatchEvent(event)).emails).toBe(1);

    // Present and empty: an opt-out.
    vi.clearAllMocks();
    db.outboundMessage.create.mockResolvedValue({ id: "msg1" });
    db.outboundMessage.count.mockResolvedValue(0);
    db.outboundMessage.findFirst.mockResolvedValue(null);
    db.emailSuppression.findFirst.mockResolvedValue(null);
    db.siteSetting.findUnique.mockResolvedValue(null);
    db.emailTemplate.findFirst.mockResolvedValue(null);
    db.user.findFirst.mockResolvedValue(RECIPIENT);
    db.notificationRule.findMany.mockResolvedValue([rule({ channels: ["email"] })]);
    db.notificationPreference.findMany.mockResolvedValue([{ userId: "u1", channels: [] }]);

    const optedOut = await dispatchEvent(event);
    expect(optedOut.emails).toBe(0);
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
  });

  it("skips the channel a person was already told on directly, and nothing else", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ channels: ["inapp", "email"] })]);
    db.notification.createMany.mockResolvedValue({ count: 1 });

    const emailed = await dispatchEvent({ ...event, payload: { emailedUserIds: ["u1"] } });
    expect(emailed).toMatchObject({ emails: 0, inapp: 1 });

    const notified = await dispatchEvent({ ...event, payload: { notifiedUserIds: ["u1"] } });
    expect(notified).toMatchObject({ emails: 1, inapp: 0 });
  });

  it("links a broadcast's bell row to the audience's own messages page", async () => {
    db.user.findMany.mockResolvedValue([RECIPIENT]);
    db.notification.createMany.mockResolvedValue({ count: 1 });
    for (const [audience, href] of [
      ["student", "/student/messages/?c=th1"],
      ["tutor", "/tutor/messages/?c=th1"],
    ]) {
      db.notification.createMany.mockClear();
      db.notificationRule.findMany.mockResolvedValue([rule({ audience, channels: ["inapp"] })]);

      await dispatchEvent({ type: "broadcast.sent", subjectType: "Thread", subjectId: "th1", payload: {} });

      expect(db.notification.createMany.mock.calls[0]![0].data[0]).toMatchObject({ href });
    }
  });

  it("gives a digest-only staff recipient the in-app row the staff digest collects, and no email", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ audience: "staff", audienceRef: "", channels: ["digest"] })]);
    db.staffMember.findMany.mockResolvedValue([{ id: "s1", user: RECIPIENT }]);
    db.notification.createMany.mockResolvedValue({ count: 1 });

    const result = await dispatchEvent(event);

    expect(result.error).toBeNull();
    expect(result.digest).toBe(1);
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
    expect(db.notification.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ staffId: "s1", kind: "user.credentials" })],
    });
  });

  it("returns an error instead of throwing when a rule is unusable", async () => {
    db.notificationRule.findMany.mockResolvedValue([rule({ audience: "role", audienceRef: "wizard" })]);

    const result = await dispatchEvent(event);

    expect(result.error).toContain("wizard");
    expect(result.emails).toBe(0);
  });

  it("returns an error instead of throwing when the rules table cannot be read", async () => {
    db.notificationRule.findMany.mockRejectedValue(new Error("relation does not exist"));

    const result = await dispatchEvent(event);

    expect(result.error).toContain("relation does not exist");
    expect(result.rules).toBe(0);
  });
});
