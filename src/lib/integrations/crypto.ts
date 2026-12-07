/**
 * Secrets for the integrations hub: encrypted at rest, write-only in the UI.
 *
 * Pure crypto over strings — no Prisma, no `server-only`, no env reads of its
 * own (the key is a parameter, so a test can hold one). The same shape as
 * `src/app/(dashboard)/tutor/_lib/bank-details.ts`, which already does this for
 * account numbers; what is new here is that a provider holds a SET of secrets
 * whose membership changes, so the whole set is one encrypted blob rather than
 * one column per secret.
 *
 * GCM rather than CBC, for the same reason as the bank details: it
 * authenticates. A blob somebody edited in the database fails to decrypt
 * instead of decrypting to a DIFFERENT API key.
 *
 * ## The rule this file exists to enforce
 *
 * Once saved, a secret is never returned. Not in an API response, not as a
 * server-component prop, not in an error message, not in a log line. There is
 * exactly one reader of a plaintext secret — `probe.ts`, which hands it
 * straight to the provider over TLS. Everything on its way back to a browser
 * goes through `redact` or `scrub` first.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export class IntegrationKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationKeyError";
  }
}

/** The byte layout of a blob: version(1) | iv(12) | tag(16) | ciphertext. */
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * The 32-byte key, from whatever the environment holds.
 *
 * Refusing is the point, and it is the hard requirement: a missing key must
 * disable the feature, never fall back to plaintext. The alternative to
 * throwing is writing a live payment-gateway secret into a database column in
 * the clear, which is strictly worse than an operator seeing "this server has
 * no key, set one and come back".
 */
export function readIntegrationKey(raw: string | undefined): Buffer {
  const trimmed = raw?.trim();
  if (!trimmed) {
    throw new IntegrationKeyError(
      "Integration secrets cannot be read or written yet: this server has no INTEGRATION_ENCRYPTION_KEY set. Generate one with `openssl rand -hex 32` and add it to the environment.",
    );
  }
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  if (key.length !== 32) {
    throw new IntegrationKeyError(
      "INTEGRATION_ENCRYPTION_KEY must be 32 bytes — 64 hex characters, or base64 of 32 bytes.",
    );
  }
  return key;
}

/** A provider's whole secret set, encrypted as one blob. */
export function encryptSecrets(secrets: Record<string, string>, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

/**
 * Throws on a wrong key or an edited blob. Never returns a guess, and never
 * returns a partially decrypted object.
 */
export function decryptSecrets(
  blob: Uint8Array | null | undefined,
  key: Buffer,
): Record<string, string> {
  if (!blob || blob.length === 0) return {};
  const bytes = Buffer.from(blob);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES) {
    throw new IntegrationKeyError("These stored secrets are truncated and cannot be read.");
  }
  if (bytes[0] !== VERSION) {
    throw new IntegrationKeyError(
      "These secrets were written in a format this server does not understand. Re-enter them.",
    );
  }
  const iv = bytes.subarray(1, 1 + IV_BYTES);
  const tag = bytes.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const body = bytes.subarray(1 + IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");

  const parsed: unknown = JSON.parse(plain);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new IntegrationKeyError("These stored secrets are not a record of values.");
  }
  const out: Record<string, string> = {};
  for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === "string") out[field] = value;
  }
  return out;
}

/**
 * The only form a saved secret takes again: that it is set, how long it is,
 * and its last four characters so an operator can tell WHICH key is in there
 * without being shown it.
 *
 * Four characters of a long API key identify it against the provider's own
 * dashboard and reveal nothing usable. Below twelve characters nothing is
 * shown at all — four of an eight-character secret is half of it.
 */
export function secretHint(value: string): string {
  if (!value) return "not set";
  if (value.length < 12) return `set · ${value.length} characters`;
  return `set · ends ${value.slice(-4)} · ${value.length} characters`;
}

/**
 * Field names whose VALUES must never leave the server.
 *
 * Matched on the key, not the value: a heuristic over values ("does this look
 * like a token?") fails open on the one that does not look like one, and
 * failing open here means a live key in a JSON response.
 */
const SECRET_KEY =
  /secret|password|passwd|token|api[-_]?key|private[-_]?key|credential|passphrase|signature|authorization|auth|cookie|session|bearer|salt|^key$|^pass$|_key$/i;

/** Values under a secret-looking key are replaced with this, never dropped. */
export const REDACTED = "[redacted]";

/**
 * A deep copy with every secret-looking field replaced.
 *
 * Run this over anything on its way into a `payload` column, a log line, or a
 * server-component prop. Dropping the field would be worse than redacting it:
 * an operator reading the inbox needs to see that a signature header WAS
 * present, just not what it said.
 */
export function redact<T>(value: T, depth = 0): T {
  // A webhook payload is attacker-shaped data; a cycle or a 400-deep nest must
  // cost a redaction, not the stack.
  if (depth > 12) return REDACTED as unknown as T;
  if (Array.isArray(value)) return value.map((entry) => redact(entry, depth + 1)) as unknown as T;
  if (value instanceof Date || value === null || typeof value !== "object") return value;

  const out: Record<string, unknown> = {};
  for (const [field, inner] of Object.entries(value as Record<string, unknown>)) {
    out[field] = SECRET_KEY.test(field) ? REDACTED : redact(inner, depth + 1);
  }
  return out as unknown as T;
}

/**
 * Remove known secret VALUES from free text.
 *
 * `redact` cannot help with a provider's own error message: Cloudinary echoes
 * the api_key back inside "Invalid Signature for api_key=1234...", and that
 * sentence is the one the operator most wants to see. So the text is kept and
 * the values are struck out of it.
 *
 * Short values are skipped — striking every occurrence of a three-character
 * secret would shred the sentence and tell the reader nothing.
 */
export function scrub(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 8) continue;
    out = out.split(secret).join(REDACTED);
  }
  return out;
}

/**
 * An error turned into one sentence an operator can act on, with every secret
 * struck out of it.
 *
 * Always goes through `scrub`, including on the "unknown error" path: a thrown
 * value that is not an Error still gets stringified, and `String(err)` of a
 * failed fetch has carried a URL with a key in the query string before.
 */
export function safeErrorMessage(error: unknown, secrets: Iterable<string> = []): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "The provider could not be reached and gave no reason.";
  return scrub(raw, secrets).slice(0, 600);
}

/** A stable fingerprint of a body, for deduplication. Not a secret. */
export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
