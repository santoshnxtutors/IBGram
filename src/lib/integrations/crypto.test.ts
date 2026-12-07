import { describe, expect, it } from "vitest";

import {
  REDACTED,
  decryptSecrets,
  encryptSecrets,
  IntegrationKeyError,
  readIntegrationKey,
  redact,
  safeErrorMessage,
  scrub,
  secretHint,
} from "./crypto";

const KEY_HEX = "a".repeat(64);
const key = readIntegrationKey(KEY_HEX);

/** A plausible live secret: long, high entropy, and the thing we must never leak. */
const LIVE_SECRET = "fixture_secret_not_a_real_key_0123";

describe("readIntegrationKey", () => {
  it("refuses to work without a key rather than falling back to plaintext", () => {
    expect(() => readIntegrationKey(undefined)).toThrow(IntegrationKeyError);
    expect(() => readIntegrationKey("")).toThrow(IntegrationKeyError);
    expect(() => readIntegrationKey("   ")).toThrow(IntegrationKeyError);
    expect(() => readIntegrationKey(undefined)).toThrow(/INTEGRATION_ENCRYPTION_KEY/);
  });

  it("takes 32 bytes as hex or base64 and refuses any other length", () => {
    expect(readIntegrationKey(KEY_HEX)).toHaveLength(32);
    expect(readIntegrationKey(Buffer.alloc(32, 7).toString("base64"))).toHaveLength(32);
    expect(() => readIntegrationKey("b".repeat(32))).toThrow(/32 bytes/);
    expect(() => readIntegrationKey(Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
  });
});

describe("encrypt / decrypt round trip", () => {
  it("returns exactly what went in", () => {
    const secrets = { keyId: "rzp_live_abc", keySecret: LIVE_SECRET, webhookSecret: "" };
    expect(decryptSecrets(encryptSecrets(secrets, key), key)).toEqual(secrets);
  });

  it("survives unicode, newlines and a whole service-account JSON", () => {
    const secrets = {
      serviceAccountJson: JSON.stringify({ client_email: "a@b.iam.gserviceaccount.com", private_key: "-----BEGIN\nkey\n-----" }),
      note: "ключ · 鍵 · 🔑",
    };
    expect(decryptSecrets(encryptSecrets(secrets, key), key)).toEqual(secrets);
  });

  it("treats no blob as no secrets rather than throwing", () => {
    expect(decryptSecrets(null, key)).toEqual({});
    expect(decryptSecrets(undefined, key)).toEqual({});
    expect(decryptSecrets(new Uint8Array(0), key)).toEqual({});
  });

  it("never produces the same ciphertext twice for the same input", () => {
    const secrets = { apiKey: LIVE_SECRET };
    const a = encryptSecrets(secrets, key);
    const b = encryptSecrets(secrets, key);
    expect(a.equals(b)).toBe(false);
  });

  it("refuses a wrong key instead of returning a guess", () => {
    const blob = encryptSecrets({ apiKey: LIVE_SECRET }, key);
    expect(() => decryptSecrets(blob, readIntegrationKey("b".repeat(64)))).toThrow();
  });

  it("refuses a blob somebody edited in the database (GCM authenticates)", () => {
    const blob = encryptSecrets({ apiKey: LIVE_SECRET }, key);
    const tampered = Buffer.from(blob);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptSecrets(tampered, key)).toThrow();
  });

  it("refuses a truncated or wrongly versioned blob with a sentence", () => {
    expect(() => decryptSecrets(Buffer.alloc(8), key)).toThrow(/truncated/);
    const blob = Buffer.from(encryptSecrets({ a: "x" }, key));
    blob[0] = 99;
    expect(() => decryptSecrets(blob, key)).toThrow(/does not understand/);
  });

  it("stores the ciphertext as bytes that do not contain the plaintext", () => {
    const blob = encryptSecrets({ apiKey: LIVE_SECRET }, key);
    expect(blob.toString("utf8")).not.toContain(LIVE_SECRET);
    expect(blob.toString("latin1")).not.toContain(LIVE_SECRET);
  });
});

describe("a secret never appears in a response body or a log line", () => {
  it("redacts every secret-looking field, at any depth, keeping the field name", () => {
    const payload = {
      ok: true,
      config: { region: "ap-south-1", bucket: "ibgram-uploads" },
      headers: { "x-razorpay-signature": "deadbeef", "content-type": "application/json" },
      nested: [{ apiKey: LIVE_SECRET }, { credentials: { password: "hunter2" } }],
      secretAccessKey: LIVE_SECRET,
      authToken: "sntrys_abc",
      access_token: "ya29.abc",
    };

    const safe = redact(payload);
    const asJson = JSON.stringify(safe);

    expect(asJson).not.toContain(LIVE_SECRET);
    expect(asJson).not.toContain("hunter2");
    expect(asJson).not.toContain("deadbeef");
    expect(asJson).not.toContain("sntrys_abc");
    expect(asJson).not.toContain("ya29.abc");

    // Non-secret context survives, or the inbox is useless.
    expect(safe.config.region).toBe("ap-south-1");
    expect(safe.config.bucket).toBe("ibgram-uploads");
    expect(safe.headers["content-type"]).toBe("application/json");
    // The signature header is still VISIBLY present — "absent" and "redacted"
    // are the two states an operator has to tell apart.
    expect(safe.headers["x-razorpay-signature"]).toBe(REDACTED);
  });

  it("does not mutate what it was given", () => {
    const payload = { apiKey: LIVE_SECRET };
    redact(payload);
    expect(payload.apiKey).toBe(LIVE_SECRET);
  });

  it("stops at depth rather than overflowing the stack on a hostile payload", () => {
    type Nest = { next?: Nest; apiKey?: string };
    let deep: Nest = { apiKey: LIVE_SECRET };
    for (let i = 0; i < 200; i += 1) deep = { next: deep };
    const safe = redact(deep);
    expect(JSON.stringify(safe)).not.toContain(LIVE_SECRET);
  });

  it("strikes a secret VALUE out of a provider's own error sentence", () => {
    const fromCloudinary = `Invalid Signature. String to sign - 'api_key=${LIVE_SECRET}&timestamp=1'.`;
    const line = scrub(fromCloudinary, [LIVE_SECRET]);
    expect(line).not.toContain(LIVE_SECRET);
    expect(line).toContain(REDACTED);
    // The sentence an operator needs is still readable.
    expect(line).toContain("Invalid Signature");
  });

  it("scrubs the message of a thrown Error, and of a thrown non-Error", () => {
    const thrown = new Error(`fetch failed for https://api.example.com?key=${LIVE_SECRET}`);
    expect(safeErrorMessage(thrown, [LIVE_SECRET])).not.toContain(LIVE_SECRET);
    expect(safeErrorMessage(`boom ${LIVE_SECRET}`, [LIVE_SECRET])).not.toContain(LIVE_SECRET);
    expect(safeErrorMessage({ weird: true }, [LIVE_SECRET])).toMatch(/could not be reached/);
  });

  it("caps an error message so a 4MB provider error page cannot be stored or rendered", () => {
    expect(safeErrorMessage(new Error("x".repeat(100_000))).length).toBeLessThanOrEqual(600);
  });

  it("skips short values, because striking them would shred the sentence", () => {
    expect(scrub("the port is 587 and the host is live", ["587"])).toBe("the port is 587 and the host is live");
  });

  it("gives a hint that identifies a key without revealing a usable part of it", () => {
    const hint = secretHint(LIVE_SECRET);
    expect(hint).not.toContain(LIVE_SECRET);
    expect(hint).toContain(LIVE_SECRET.slice(-4));
    expect(secretHint("")).toBe("not set");
    // A short secret shows nothing at all: four of eight characters is half.
    expect(secretHint("abc12345")).toBe("set · 8 characters");
  });
});
