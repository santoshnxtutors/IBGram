// @vitest-environment node
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web app's writer: what the backend reads must be byte-for-byte what /admin/integrations saves.
import { encryptSecrets } from "../../../../src/lib/integrations/crypto";

/**
 * The backend mailer reads the integrations hub's `ses` row before .env (gap 85),
 * with the web app's rules: a switched-off row counts as absent, every field
 * comes from one place, and nothing unreadable ever throws.
 */

const h = vi.hoisted(() => ({ findUnique: vi.fn(), createTransport: vi.fn(), sendMail: vi.fn() }));

vi.mock("../prisma", () => ({ prisma: { integration: { findUnique: h.findUnique } } }));
vi.mock("../../config/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../config/env", () => ({
  getEnv: () => ({
    SMTP_HOST: "env-host",
    SMTP_PORT: 2587,
    SMTP_USER: "env-user",
    SMTP_PASS: "env-pass",
    MAIL_FROM: "IB Gram <noreply@ibgram.com>",
    MAIL_REPLY_TO: "support@ibgram.com",
  }),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: h.createTransport } }));

const { sendMail } = await import("../mail");

const KEY = randomBytes(32);
const MESSAGE = { to: "parent@example.com", subject: "Hello", html: "<p>Hi</p>", text: "Hi" };

function row(secrets: Record<string, string>, over: Record<string, unknown> = {}) {
  return {
    status: "live",
    config: { host: "email-smtp.ap-south-1.amazonaws.com", port: "465" },
    secretsEncrypted: encryptSecrets(secrets, KEY),
    ...over,
  };
}

async function sentWith() {
  expect(await sendMail(MESSAGE)).toBe(true);
  return h.createTransport.mock.calls.at(-1)![0] as { host: string; port: number; auth: { user: string; pass: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", KEY.toString("hex"));
  h.createTransport.mockReturnValue({ sendMail: h.sendMail });
  h.sendMail.mockResolvedValue({});
});
afterEach(() => vi.unstubAllEnvs());

describe("backend sendMail", () => {
  it("sends with the hub's ses row when it is on and complete", async () => {
    h.findUnique.mockResolvedValue(row({ user: "hub-user", pass: "hub-pass" }));

    expect(await sentWith()).toMatchObject({
      host: "email-smtp.ap-south-1.amazonaws.com",
      port: 465,
      auth: { user: "hub-user", pass: "hub-pass" },
    });
    expect(h.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "ses" } }));
  });

  it("uses .env for a switched-off row, an incomplete one, or one this key cannot open", async () => {
    for (const stored of [
      row({ user: "hub-user", pass: "hub-pass" }, { status: "disabled" }),
      row({ user: "hub-user" }),
      row({ user: "hub-user", pass: "hub-pass" }, { secretsEncrypted: encryptSecrets({ user: "x", pass: "y" }, randomBytes(32)) }),
    ]) {
      h.findUnique.mockResolvedValue(stored);
      expect(await sentWith()).toMatchObject({ host: "env-host", port: 2587, auth: { user: "env-user", pass: "env-pass" } });
    }
  });

  it("uses .env when the database does not answer, and never reads it without a key", async () => {
    h.findUnique.mockRejectedValue(new Error("connection refused"));
    expect((await sentWith()).host).toBe("env-host");

    vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "");
    h.findUnique.mockClear();
    expect((await sentWith()).host).toBe("env-host");
    expect(h.findUnique).not.toHaveBeenCalled();
  });
});
