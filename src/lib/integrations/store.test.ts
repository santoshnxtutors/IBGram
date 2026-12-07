import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptSecrets } from "./crypto";

/**
 * The read half of the integrations hub.
 *
 * Phase 10's done-when is "every credential is encrypted in `Integration`",
 * and for a long time the hub satisfied only the write half: it stored and
 * re-encrypted secrets beautifully and **nothing outside the admin console
 * ever read one**. A `grep` for `secretsEncrypted` across `src/lib` and
 * `src/app/api` came back empty. The practical effect was the worst available
 * combination — an operator could rotate a key in the console, watch the
 * health badge go green, and the server would carry on signing with the old
 * value from `.env`, with no indication anywhere that the rotation had done
 * nothing.
 *
 * So these tests are about the two ways this file can fail silently:
 *
 *   - **It returns null when it should have found the row.** The fallback to
 *     `.env` is deliberate and quiet, which means a typo anywhere in the
 *     lookup looks exactly like "not configured yet". The first draft of
 *     `store.ts` read `INTEGRATION_SECRET_KEY`; the real variable is
 *     `INTEGRATION_ENCRYPTION_KEY`. Typecheck passed, nothing threw, every
 *     call returned null, and the store would have been dead on arrival.
 *   - **It swallows an error it should raise.** Failing closed on an
 *     unmigrated table is correct. Failing closed on a broken connection
 *     would turn an outage into a config problem and send somebody looking in
 *     the wrong place.
 */

const KEY_HEX = "11".repeat(32);

const findUnique = vi.fn();

vi.mock("@/lib/db", () => ({ prisma: { integration: { findUnique } } }));

function prismaError(code: string): Error & { code: string } {
  return Object.assign(new Error(`prisma failed with ${code}`), { code });
}

let loadIntegration: typeof import("./store").loadIntegration;
let loadIntegrationSecret: typeof import("./store").loadIntegrationSecret;

beforeEach(async () => {
  findUnique.mockReset();
  process.env.INTEGRATION_ENCRYPTION_KEY = KEY_HEX;
  ({ loadIntegration, loadIntegrationSecret } = await import("./store"));
});

afterEach(() => {
  delete process.env.INTEGRATION_ENCRYPTION_KEY;
});

function row(secrets: Record<string, string>, config: unknown = {}, status: string | null = "active") {
  return {
    config,
    secretsEncrypted: new Uint8Array(encryptSecrets(secrets, Buffer.from(KEY_HEX, "hex"))),
    status,
  };
}

describe("loadIntegration", () => {
  it("reads the env var the console actually writes with", async () => {
    /**
     * The regression test for the bug above. It asserts the behaviour rather
     * than the spelling, so it fails for any lookup that cannot find a row a
     * correctly configured server has stored — a renamed variable, a wrong
     * provider key, a mis-selected column.
     */
    findUnique.mockResolvedValue(row({ keySecret: "live-secret" }));

    const stored = await loadIntegration("razorpay");

    expect(stored, "a stored, decryptable credential was reported as absent").not.toBeNull();
    expect(stored?.secrets.keySecret).toBe("live-secret");
  });

  it("round-trips config alongside the secrets", async () => {
    findUnique.mockResolvedValue(row({ serviceAccountJson: "{}" }, { siteUrl: "sc-domain:ibgram.com" }));

    const stored = await loadIntegration("gsc");

    expect(stored?.config.siteUrl).toBe("sc-domain:ibgram.com");
    expect(stored?.secrets.serviceAccountJson).toBe("{}");
  });

  it("drops non-string config values rather than coercing them", async () => {
    // `"false"` out of `false` is how a disabled flag reads as enabled.
    findUnique.mockResolvedValue(row({}, { enabled: false, retries: 3, region: "ap-south-1" }));

    const stored = await loadIntegration("ses");

    expect(stored?.config).toEqual({ region: "ap-south-1" });
  });

  it("returns null with no encryption key, instead of throwing", async () => {
    delete process.env.INTEGRATION_ENCRYPTION_KEY;
    vi.resetModules();
    const { loadIntegration: fresh } = await import("./store");

    findUnique.mockResolvedValue(row({ keySecret: "x" }));

    await expect(fresh("razorpay")).resolves.toBeNull();
    expect(findUnique, "the row was queried before the key was checked — wasted round trip").not.toHaveBeenCalled();
  });

  it("returns null for a provider the operator disabled", async () => {
    // The secrets are present and decryptable. Using them anyway would mean
    // the console's own switch did nothing, which is the bug this whole file
    // exists to prevent, pointed the other way.
    findUnique.mockResolvedValue(row({ keySecret: "live-secret" }, {}, "disabled"));

    await expect(loadIntegration("razorpay")).resolves.toBeNull();
  });

  it("returns null when the row does not exist", async () => {
    findUnique.mockResolvedValue(null);
    await expect(loadIntegration("sentry")).resolves.toBeNull();
  });

  it.each(["P2021", "P2022", "42703"])("falls back quietly when the schema is not migrated (%s)", async (code) => {
    findUnique.mockRejectedValue(prismaError(code));
    await expect(loadIntegration("gsc")).resolves.toBeNull();
  });

  it("rethrows a real database failure instead of hiding it as 'not configured'", async () => {
    /**
     * The asymmetry that matters. P2021 means "this feature is not set up
     * yet"; a connection failure means the database is down, and reporting
     * that as a missing credential sends the on-call person to the wrong
     * system entirely.
     */
    findUnique.mockRejectedValue(prismaError("P1001"));
    await expect(loadIntegration("gsc")).rejects.toThrow(/P1001/);
  });

  it("returns null when the blob will not decrypt under this key", async () => {
    const wrongKey = new Uint8Array(encryptSecrets({ a: "b" }, Buffer.from("22".repeat(32), "hex")));
    findUnique.mockResolvedValue({ config: {}, secretsEncrypted: wrongKey, status: "active" });

    await expect(loadIntegration("razorpay")).resolves.toBeNull();
  });
});

describe("loadIntegrationSecret", () => {
  it("returns the one field", async () => {
    findUnique.mockResolvedValue(row({ serviceAccountJson: "{ }" }));
    await expect(loadIntegrationSecret("gsc", "serviceAccountJson")).resolves.toBe("{ }");
  });

  it("treats a blank stored value as absent", async () => {
    // An operator who clears a field should get the `.env` fallback, not a
    // credential that is present and empty — which fails downstream with a
    // parse error that names neither the field nor the console.
    findUnique.mockResolvedValue(row({ serviceAccountJson: "   " }));
    await expect(loadIntegrationSecret("gsc", "serviceAccountJson")).resolves.toBeNull();
  });

  it("returns null for a field the provider does not store", async () => {
    findUnique.mockResolvedValue(row({ serviceAccountJson: "{}" }));
    await expect(loadIntegrationSecret("gsc", "keySecret")).resolves.toBeNull();
  });
});
