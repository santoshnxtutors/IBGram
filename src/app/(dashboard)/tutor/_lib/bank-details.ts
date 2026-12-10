/**
 * Bank details: validated, encrypted, and never shown again.
 *
 * Pure crypto and validation over strings — no Prisma, no `server-only`, no
 * env reads of its own (the key is a parameter, so the test can hold one).
 *
 * The shape of the feature is the security property. Three things are stored in
 * the clear because they are not secrets and the tutor has to be able to
 * recognise their own account afterwards: the account HOLDER's name, the IFSC
 * (a branch identifier, published by the RBI), and a mask. The account number
 * itself goes in under AES-256-GCM and comes back out only for a transfer.
 *
 * GCM rather than CBC on purpose: it authenticates. A ciphertext someone edited
 * in the database fails to decrypt instead of decrypting to a DIFFERENT account
 * number, which is the one failure mode that would silently pay a stranger.
 */
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

export type BankDetailsInput = {
  accountName: string;
  accountNumber: string;
  ifsc: string;
  bankName: string;
};

/** What is safe to read back and render. The number is not here, by design. */
export type BankDetailsOnFile = {
  accountName: string;
  /** "••••1234" — the only form the number ever takes again. */
  accountMask: string;
  ifsc: string;
  bankName: string | null;
  addedAt: Date | null;
};

/** Indian IFSC: four letters, a zero, then six alphanumerics. */
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const MIN_ACCOUNT_DIGITS = 6;
const MAX_ACCOUNT_DIGITS = 18;

/**
 * Every rule carries its own sentence.
 *
 * Not Zod: the bundled version renders "Invalid input" for any rule without an
 * explicit message, and "Invalid input" under a bank account field is the exact
 * moment a tutor gives up and emails support instead.
 */
export function bankDetailsProblem(input: BankDetailsInput): string | null {
  const name = input.accountName.trim();
  if (name.length < 2) return "Enter the account holder's name exactly as the bank has it.";
  if (name.length > 120) return "That name is longer than a bank will accept (120 characters).";

  const digits = input.accountNumber.replace(/[\s-]/g, "");
  if (!digits) return "Enter your account number.";
  if (!/^\d+$/.test(digits)) return "An account number is digits only — no letters or symbols.";
  if (digits.length < MIN_ACCOUNT_DIGITS) {
    return `That account number is too short — Indian accounts are ${MIN_ACCOUNT_DIGITS} to ${MAX_ACCOUNT_DIGITS} digits.`;
  }
  if (digits.length > MAX_ACCOUNT_DIGITS) {
    return `That account number is too long — Indian accounts are ${MIN_ACCOUNT_DIGITS} to ${MAX_ACCOUNT_DIGITS} digits.`;
  }

  const ifsc = input.ifsc.trim().toUpperCase();
  if (!ifsc) return "Enter the IFSC code of your branch.";
  if (!IFSC.test(ifsc)) return "That IFSC does not look right — it is 11 characters, like HDFC0001234.";

  if (input.bankName.trim().length > 120) return "That bank name is longer than we can store (120 characters).";

  return null;
}

/** Digits only, so what gets encrypted matches what the bank will accept. */
export function normaliseAccountNumber(value: string): string {
  return value.replace(/[\s-]/g, "");
}

/**
 * The confirmation the tutor sees forever after.
 *
 * Never more than the last four, and never four of a five-digit number either —
 * a mask that reveals most of a short account is not a mask. Below nine digits
 * it shows two.
 */
export function maskAccount(accountNumber: string): string {
  const digits = normaliseAccountNumber(accountNumber);
  const visible = digits.length >= 9 ? 4 : 2;
  if (digits.length <= visible) return "•".repeat(Math.max(4, digits.length));
  return `${"•".repeat(Math.min(8, digits.length - visible))}${digits.slice(-visible)}`;
}

export class BankKeyError extends Error {}

/**
 * The 32-byte key, from whatever the environment holds.
 *
 * Refusing is the point. Without a key the only ways to continue are to store
 * the number in the clear or to drop it on the floor, and both are worse than
 * telling the tutor to come back in an hour.
 */
export function readKey(raw: string | undefined): Buffer {
  if (!raw) {
    throw new BankKeyError("Bank details cannot be saved yet: this server has no BANK_DETAILS_KEY set.");
  }
  const key = /^[0-9a-fA-F]{64}$/.test(raw.trim())
    ? Buffer.from(raw.trim(), "hex")
    : Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    throw new BankKeyError("BANK_DETAILS_KEY must be 32 bytes — 64 hex characters, or base64 of 32 bytes.");
  }
  return key;
}

/** `v1:<iv>:<tag>:<ciphertext>`, all base64. Versioned so a key rotation can tell. */
export function encryptSecret(text: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function encryptAccountNumber(accountNumber: string, key: Buffer): string {
  return encryptSecret(normaliseAccountNumber(accountNumber), key);
}

/** Throws on a wrong key or an edited ciphertext. Never returns a guess. */
export function decryptAccountNumber(blob: string, key: Buffer): string {
  const [version, iv, tag, body] = blob.split(":");
  if (version !== "v1" || !iv || !tag || !body) {
    throw new BankKeyError("These bank details are stored in a format this server does not understand.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
}

/**
 * Does this blob hold the number the tutor just typed?
 *
 * The one read path that does not hand the number to a caller: it is how
 * "replace my details" can tell a real change from a re-type of the same
 * account without ever rendering what is on file. Compared in constant time —
 * a `===` here leaks the shared prefix length to anyone who can time it.
 */
export function matchesStoredAccount(blob: string, candidate: string, key: Buffer): boolean {
  let stored: Buffer;
  try {
    stored = Buffer.from(decryptAccountNumber(blob, key), "utf8");
  } catch {
    return false;
  }
  const typed = Buffer.from(normaliseAccountNumber(candidate), "utf8");
  if (stored.length !== typed.length) return false;
  return timingSafeEqual(stored, typed);
}

/* -------------------------------------------------------------------------- */
/* The UPI id: a payout destination, so it is kept like the account number    */
/* -------------------------------------------------------------------------- */

/**
 * `Tutor.payoutUpiId` as text: a `v1:` blob since UPI ids were encrypted, or
 * the plaintext a row saved before that still holds. A UPI id cannot contain
 * a colon, so the prefix cannot be mistaken for one. Throws `BankKeyError`
 * on a blob it cannot open (no key, wrong key, edited) — never a guess.
 */
export function readStoredUpi(stored: string | null | undefined, key: Buffer | null): string | null {
  const value = stored?.trim();
  if (!value) return null;
  if (!value.startsWith("v1:")) return value;
  if (!key) throw new BankKeyError("This UPI id is encrypted and this server has no BANK_DETAILS_KEY set.");
  return decryptAccountNumber(value, key);
}

/** UPI ids are personal: the handle stays readable, the name does not. Same rule as admin's `maskUpi`. */
export function maskUpiId(upiId: string): string {
  const at = upiId.lastIndexOf("@");
  const name = at > 0 ? upiId.slice(0, at) : upiId;
  const handle = at > 0 ? upiId.slice(at) : "";
  const shown = name.length > 4 ? 2 : 0;
  return `${name.slice(0, shown)}${"•".repeat(Math.max(3, name.length - shown))}${handle}`;
}
