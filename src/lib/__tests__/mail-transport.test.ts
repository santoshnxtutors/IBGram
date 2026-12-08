// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The SES transport reads the integrations hub first, and the Site contact
 * email from Settings once somebody has set one.
 *
 * Both are about the same failure: a value changed in the console that the
 * mailer quietly ignores. A rotated SMTP password that keeps the old one in
 * use, or a support address changed in Settings while every email still tells
 * families to write to the old one.
 */

const h = vi.hoisted(() => ({
  sendMail: vi.fn(),
  createTransport: vi.fn(),
  storedFields: vi.fn(),
  readSettings: vi.fn(),
}));

vi.mock("nodemailer", () => ({ default: { createTransport: h.createTransport } }));
vi.mock("@/lib/integrations/runtime", () => ({ storedFields: h.storedFields }));
vi.mock("@/lib/settings/store", () => ({ readSettings: h.readSettings }));

const { sendMailWithId, emailLayout } = await import("../mail");
const { CONTACT } = await import("../contact");

const MAIL = { to: "parent@example.com", subject: "Hello", text: `Write to ${CONTACT.email}.`, html: emailLayout("Hi", "<p>Body</p>") };

beforeEach(() => {
  h.sendMail.mockReset().mockResolvedValue({ messageId: "<abc@ses>" });
  h.createTransport.mockReset().mockReturnValue({ sendMail: h.sendMail });
  h.storedFields.mockReset().mockResolvedValue(null);
  h.readSettings.mockReset().mockResolvedValue({ site: { configured: false, value: { contactEmail: CONTACT.email } } });
  vi.stubEnv("SMTP_HOST", "email-smtp.env.amazonaws.com");
  vi.stubEnv("SMTP_USER", "env-user");
  vi.stubEnv("SMTP_PASS", "env-pass");
  vi.stubEnv("SMTP_PORT", "");
  vi.stubEnv("MAIL_REPLY_TO", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the SES transport", () => {
  it("sends with .env before anything is moved into the hub", async () => {
    await expect(sendMailWithId(MAIL)).resolves.toEqual({ ok: true, messageId: "abc@ses" });
    expect(h.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "email-smtp.env.amazonaws.com", port: 587, auth: { user: "env-user", pass: "env-pass" } }),
    );
  });

  it("takes host, port and both credentials from the hub row, none from .env", async () => {
    h.storedFields.mockResolvedValue({ host: "email-smtp.hub.amazonaws.com", port: "2587", user: "hub-user", pass: "hub-pass" });

    await sendMailWithId(MAIL);

    expect(h.storedFields).toHaveBeenCalledWith("ses", ["host", "user", "pass"]);
    expect(h.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "email-smtp.hub.amazonaws.com", port: 2587, auth: { user: "hub-user", pass: "hub-pass" } }),
    );
  });

  it("builds a fresh transport per send, so a rotation takes effect on the next email", async () => {
    h.storedFields.mockResolvedValueOnce({ host: "h", user: "u", pass: "old" }).mockResolvedValueOnce({ host: "h", user: "u", pass: "new" });

    await sendMailWithId(MAIL);
    await sendMailWithId(MAIL);

    expect(h.createTransport.mock.calls.map(([options]) => (options as { auth: { pass: string } }).auth.pass)).toEqual(["old", "new"]);
  });

  it("skips, and says so, with no credentials anywhere", async () => {
    vi.stubEnv("SMTP_PASS", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(sendMailWithId(MAIL)).resolves.toEqual({ ok: false, messageId: null });
    expect(h.createTransport).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("the Site contact email", () => {
  it("leaves every email exactly as before while the Site group is unconfigured", async () => {
    await sendMailWithId(MAIL);

    const sent = h.sendMail.mock.calls[0][0] as { replyTo: string; html: string; text: string };
    expect(sent.replyTo).toBe(CONTACT.email);
    expect(sent.html).toBe(MAIL.html);
    expect(sent.text).toBe(MAIL.text);
  });

  it("routes replies to the configured address and states it wherever the built-in one stood", async () => {
    h.readSettings.mockResolvedValue({ site: { configured: true, value: { contactEmail: "help@ibgram.com" } } });
    vi.stubEnv("MAIL_REPLY_TO", "legacy@ibgram.com");

    await sendMailWithId(MAIL);

    const sent = h.sendMail.mock.calls[0][0] as { replyTo: string; html: string; text: string };
    expect(sent.replyTo).toBe("help@ibgram.com");
    expect(sent.html).toContain("mailto:help@ibgram.com");
    expect(sent.html).not.toContain(CONTACT.email);
    expect(sent.text).toBe("Write to help@ibgram.com.");
  });

  it("still sends when the settings read fails", async () => {
    h.readSettings.mockRejectedValue(new Error("database down"));
    await expect(sendMailWithId(MAIL)).resolves.toMatchObject({ ok: true });
  });
});
