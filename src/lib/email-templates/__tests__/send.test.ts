// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Editing a template changes the next email with no deploy."
 *
 * Every direct sender now renders its body through the template store at send
 * time. An enabled `EmailTemplate` row wins; no row means the built-in body;
 * a key with neither sends nothing and says so. The database is mocked: .env
 * points at production.
 */

const h = vi.hoisted(() => ({
  row: null as { subject: string; bodyHtml: string; bodyText: string } | null,
  findFirst: vi.fn(),
  send: vi.fn(async () => ({ ok: true as const, messageId: "out-1", status: "sent" as const })),
}));

vi.mock("@/lib/db", () => ({ prisma: { emailTemplate: { findFirst: h.findFirst } } }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.send }));
// The digests are two more built-ins with their own tests and heavy imports.
vi.mock("@/lib/student/digest", () => ({ studentDigestEmail: vi.fn() }));
vi.mock("@/lib/tutor/digest", () => ({ tutorDigestEmail: vi.fn() }));

const { sendTemplatedEmail } = await import("../send");

const credentials = {
  eventType: "user.credentials",
  templateKey: "tutor.credentials",
  to: "asha@example.com",
  variables: { name: "Asha", email: "asha@example.com", password: "Kq7#mVt2xLp9" },
};

beforeEach(() => {
  h.row = null;
  h.send.mockClear();
  h.findFirst.mockReset();
  h.findFirst.mockImplementation(async () => h.row);
});

describe("sendTemplatedEmail", () => {
  it("sends the edited row's wording, read at send time", async () => {
    h.row = { subject: "Welcome aboard, {{name}}", bodyHtml: "<p>Sign in as {{email}}</p>", bodyText: "" };

    await sendTemplatedEmail(credentials);

    expect(h.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "tutor.credentials", enabled: true } }));
    expect(h.send).toHaveBeenCalledTimes(1);
    const mail = h.send.mock.calls[0]![0] as Record<string, unknown>;
    expect(mail).toMatchObject({
      eventType: "user.credentials",
      templateKey: "tutor.credentials",
      to: "asha@example.com",
      subject: "Welcome aboard, Asha",
    });
    expect(mail.html).toContain("Sign in as asha@example.com");
    expect(mail.text).toContain("Sign in as asha@example.com");
    // Only what the guard takes: no template variables, no `source`.
    expect(mail).not.toHaveProperty("variables");
    expect(mail).not.toHaveProperty("source");

    // The next send after an edit uses the new wording, with no restart.
    h.row = { subject: "Your IB Gram login, {{name}}", bodyHtml: "<p>Edited</p>", bodyText: "Edited" };
    await sendTemplatedEmail(credentials);
    expect(h.send.mock.calls[1]![0]).toMatchObject({ subject: "Your IB Gram login, Asha", text: "Edited" });
  });

  it("falls back to the built-in body when there is no enabled row", async () => {
    await sendTemplatedEmail(credentials);

    const mail = h.send.mock.calls[0]![0] as { subject: string; html: string; text: string };
    expect(mail.subject.length).toBeGreaterThan(0);
    expect(mail.text).toContain("Kq7#mVt2xLp9");
  });

  it("falls back to the built-in when the template table cannot be read", async () => {
    h.findFirst.mockRejectedValue(new Error('relation "EmailTemplate" does not exist'));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendTemplatedEmail(credentials);

    quiet.mockRestore();
    expect(result.ok).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for a key with no row and no built-in, and says why", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendTemplatedEmail({ ...credentials, templateKey: "no.such.template" });

    quiet.mockRestore();
    expect(h.send).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, messageId: null, status: "failed", refusal: null });
    expect(result.ok ? "" : result.detail).toContain("no.such.template");
  });
});
