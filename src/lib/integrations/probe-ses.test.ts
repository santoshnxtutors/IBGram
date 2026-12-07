/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const createTransport = vi.hoisted(() =>
  vi.fn(() => ({ verify: vi.fn(async () => true), close: vi.fn() })),
);
vi.mock("nodemailer", () => ({ default: { createTransport } }));

import { probeIntegration } from "./probe";

afterEach(() => createTransport.mockClear());

describe("the SES connection test", () => {
  it("never authenticates the stored SMTP credentials against a host that is not SES", async () => {
    const result = await probeIntegration("ses", { host: "smtp.evil.test", port: "587" }, { user: "u", pass: "p" });

    expect(result.ok).toBe(false);
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("talks to a real SES endpoint, and only over TLS", async () => {
    const result = await probeIntegration(
      "ses",
      { host: "email-smtp.ap-south-1.amazonaws.com", port: "587" },
      { user: "u", pass: "p" },
    );

    expect(result.ok, result.message).toBe(true);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "email-smtp.ap-south-1.amazonaws.com", requireTLS: true }),
    );
  });
});
