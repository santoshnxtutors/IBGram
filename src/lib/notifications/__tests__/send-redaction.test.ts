import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Credentials emails carry a live password. The person needs it once, in their
 * inbox; `OutboundMessage.body` is read from backups and the email centre for as
 * long as the row lives, so the stored copy must never hold it.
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
  emailTemplate: { findFirst: vi.fn() },
}));
const mail = vi.hoisted(() => ({ sendMailWithId: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/mail", () => ({
  sendMailWithId: mail.sendMailWithId,
  emailLayout: (heading: string, body: string) => `<html><h1>${heading}</h1>${body}</html>`,
}));
vi.mock("@/lib/notify", () => ({ escalationRecipients: vi.fn(async () => []), raiseNotification: vi.fn(async () => ({ error: null })) }));
vi.mock("@/lib/student/digest", () => ({ studentDigestEmail: vi.fn() }));
vi.mock("@/lib/tutor/digest", () => ({ tutorDigestEmail: vi.fn() }));

const { REDACTED, drainQueuedEmails, redactForStorage, sendGuardedEmail } = await import("../send");
const { sendTemplatedEmail } = await import("@/lib/email-templates/send");

const PASSWORD = "Xk28fqRa-9zLw";

beforeEach(() => {
  vi.clearAllMocks();
  db.outboundMessage.create.mockResolvedValue({ id: "msg1" });
  db.outboundMessage.update.mockResolvedValue({ id: "msg1" });
  db.outboundMessage.updateMany.mockResolvedValue({ count: 1 });
  db.outboundMessage.count.mockResolvedValue(0);
  db.outboundMessage.findFirst.mockResolvedValue(null);
  db.outboundMessage.findMany.mockResolvedValue([]);
  db.emailSuppression.findFirst.mockResolvedValue(null);
  db.siteSetting.findUnique.mockResolvedValue(null);
  db.emailTemplate.findFirst.mockResolvedValue(null);
  mail.sendMailWithId.mockResolvedValue({ ok: true, messageId: "ses-1" });
});

const storedBody = () => String(db.outboundMessage.create.mock.calls[0]![0].data.body);

describe("the stored copy of a credentials email", () => {
  it("keeps everything but the password, and the recipient still gets the password", async () => {
    await sendTemplatedEmail({
      eventType: "user.credentials",
      templateKey: "tutor.credentials",
      to: "meera@example.com",
      variables: { name: "Meera Rao", email: "meera@example.com", password: PASSWORD },
    });

    expect(storedBody()).not.toContain(PASSWORD);
    expect(storedBody()).toContain(`Password: ${REDACTED}`);
    expect(storedBody()).toContain("Email: meera@example.com");
    const [sent] = mail.sendMailWithId.mock.calls[0]!;
    expect(sent.text).toContain(`Password: ${PASSWORD}`);
    expect(sent.html).toContain(PASSWORD);
  });

  it("cuts the password from an edited template however it is worded, subject included", async () => {
    db.emailTemplate.findFirst.mockResolvedValue({
      subject: "Welcome {{name}}, sign in with {{password}}",
      bodyHtml: "<p>Your temporary password is {{password}} - keep it safe.</p>",
      bodyText: "Your temporary password is {{password}} - keep it safe.",
    });

    await sendTemplatedEmail({
      eventType: "user.credentials",
      templateKey: "student.credentials",
      to: "aarav@example.com",
      variables: { name: "Aarav", email: "aarav@example.com", password: PASSWORD },
    });

    expect(storedBody()).toBe(`Your temporary password is ${REDACTED} - keep it safe.`);
    expect(db.outboundMessage.create.mock.calls[0]![0].data.subject).toBe(`Welcome Aarav, sign in with ${REDACTED}`);
    // The recipient's copy keeps it.
    expect(mail.sendMailWithId.mock.calls[0]![0].subject).toBe(`Welcome Aarav, sign in with ${PASSWORD}`);
  });

  it("cuts a password line from a body built by hand, with no secrets passed", async () => {
    await sendGuardedEmail({
      eventType: "user.credentials",
      to: "parent@example.com",
      subject: "Your parent account",
      html: "<p>x</p>",
      text: `Email: parent@example.com\nTemporary password: ${PASSWORD}\n\nPlease change it the first time you sign in.`,
    });

    expect(storedBody()).toBe(`Email: parent@example.com\nTemporary password: ${REDACTED}\n\nPlease change it the first time you sign in.`);
  });

  it("leaves ordinary mentions of a password alone", () => {
    const text = "Please change this password after your first login.\nForgot your password? Reset it here: https://x.test/";
    expect(redactForStorage(text)).toBe(text);
  });
});

describe("the hourly-cap queue", () => {
  it("closes a held message whose stored copy had a password cut out, instead of re-sending it", async () => {
    db.outboundMessage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.outboundMessage.findMany.mockResolvedValue([
      {
        id: "old1",
        toRef: "aarav@example.com",
        subject: "Demo booked",
        body: `Login: aarav@example.com\nPassword: ${REDACTED}`,
        templateKey: null,
        ruleId: null,
        createdAt: new Date("2026-12-08T09:10:00.000Z"),
      },
    ]);

    expect(await drainQueuedEmails(new Date("2026-12-08T10:00:00.000Z"))).toEqual({ resent: 0, closed: 1, failed: 0 });
    expect(mail.sendMailWithId).not.toHaveBeenCalled();
  });
});
