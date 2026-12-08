import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The read path every consumer of the hub goes through.
 *
 * Three ways it could fail quietly, one block each: reading the database when
 * no key is set (a server on `.env` paying for the hub), mixing a hub key with
 * an `.env` secret (a pair that cannot sign), and throwing when the database
 * is down (a credential store taking pages down that worked before it).
 */

const loadIntegration = vi.fn();
vi.mock("./store", () => ({ loadIntegration }));

const { cloudinaryAccount, razorpayKeys, secretOr, storedFields } = await import("./runtime");

function row(secrets: Record<string, string>, config: Record<string, string> = {}) {
  return { config, secrets };
}

beforeEach(() => {
  loadIntegration.mockReset();
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "11".repeat(32));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("storedFields", () => {
  it("never touches the store when no encryption key is set", async () => {
    vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "");
    loadIntegration.mockResolvedValue(row({ keyId: "rzp_hub" }));

    await expect(storedFields("razorpay", ["keyId"])).resolves.toBeNull();
    expect(loadIntegration).not.toHaveBeenCalled();
  });

  it("merges config and secrets, and returns them only when every required field is there", async () => {
    loadIntegration.mockResolvedValue(row({ user: "AKIA", pass: "p" }, { host: "email-smtp.ap-south-1.amazonaws.com" }));

    await expect(storedFields("ses", ["host", "user", "pass"])).resolves.toEqual({
      host: "email-smtp.ap-south-1.amazonaws.com",
      user: "AKIA",
      pass: "p",
    });
    await expect(storedFields("ses", ["host", "user", "pass", "port"])).resolves.toBeNull();
  });

  it("treats a blank stored value as missing", async () => {
    loadIntegration.mockResolvedValue(row({ keyId: "rzp_hub", keySecret: "   " }));
    await expect(storedFields("razorpay", ["keyId", "keySecret"])).resolves.toBeNull();
  });

  it("falls back instead of throwing when the database does not answer, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    loadIntegration.mockRejectedValue(Object.assign(new Error("Can't reach database server"), { code: "P1001" }));

    await expect(storedFields("llm", ["apiKey"])).resolves.toBeNull();
    await expect(storedFields("llm", ["apiKey"])).resolves.toBeNull();

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("secretOr", () => {
  it("prefers the hub, then the environment, then null", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "env-secret");

    loadIntegration.mockResolvedValue(row({ webhookSecret: "hub-secret" }));
    await expect(secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET")).resolves.toBe("hub-secret");

    loadIntegration.mockResolvedValue(null);
    await expect(secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET")).resolves.toBe("env-secret");

    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "");
    await expect(secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET")).resolves.toBeNull();
  });
});

describe("razorpayKeys", () => {
  beforeEach(() => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_env");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "env-secret");
  });

  it("takes both halves from the hub when it holds both", async () => {
    loadIntegration.mockResolvedValue(row({ keyId: "rzp_hub", keySecret: "hub-secret" }));
    await expect(razorpayKeys()).resolves.toEqual({ keyId: "rzp_hub", keySecret: "hub-secret" });
  });

  it("never pairs a hub key id with an .env secret", async () => {
    // Half a row is not a row: the checkout would be handed one account's key
    // for an order another account created.
    loadIntegration.mockResolvedValue(row({ keyId: "rzp_hub" }));
    await expect(razorpayKeys()).resolves.toEqual({ keyId: "rzp_env", keySecret: "env-secret" });
  });

  it("is null when neither place has a whole pair", async () => {
    loadIntegration.mockResolvedValue(null);
    vi.stubEnv("RAZORPAY_KEY_SECRET", "");
    await expect(razorpayKeys()).resolves.toBeNull();
  });
});

describe("cloudinaryAccount", () => {
  it("does not mix a hub cloud with an .env preset", async () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "env-cloud");
    vi.stubEnv("CLOUDINARY_UPLOAD_PRESET", "env-preset");

    loadIntegration.mockResolvedValue(row({ apiKey: "k" }, { cloudName: "hub-cloud" }));
    await expect(cloudinaryAccount()).resolves.toEqual({ cloudName: "env-cloud", uploadPreset: "env-preset" });

    loadIntegration.mockResolvedValue(row({ apiKey: "k" }, { cloudName: "hub-cloud", uploadPreset: "hub-preset" }));
    await expect(cloudinaryAccount()).resolves.toEqual({ cloudName: "hub-cloud", uploadPreset: "hub-preset" });
  });
});
