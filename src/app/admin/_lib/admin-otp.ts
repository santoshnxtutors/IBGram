import "server-only";

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import { adminSignInCodeEmail } from "@/lib/emails";
import { sendMailRaw } from "@/lib/mail";
import type { AdminSession } from "./admin-auth";

/**
 * The emailed second step of an admin sign-in.
 *
 * Stateless on purpose: the pending sign-in travels in a cookie sealed with
 * AES-256-GCM under its own key (derived from ADMIN_SESSION_SECRET), because a
 * challenge table would need a production migration. The browser holds the
 * cookie but can neither read the identity inside it nor change it.
 *
 * Emergency switch: ADMIN_OTP_ENABLED=false turns the code step off, for when
 * mail is down and nobody can get in. Unset, or any other value, keeps it on.
 */
export function isOtpEnabled(): boolean {
  return process.env.ADMIN_OTP_ENABLED !== "false";
}

export const OTP_COOKIE = "ibgram_admin_otp";
export const OTP_TTL_SECONDS = 10 * 60;
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_RESENDS = 3;
const MAX_WRONG_CODES = 5;

/** Everything needed to mint the session once the code checks out. */
export type PendingSignIn = {
  identity: Omit<AdminSession, "issuedAt" | "expiresAt">;
  remember: boolean;
  /** Where the code goes. */
  email?: string;
};

export type OtpChallenge = PendingSignIn & {
  cid: string;
  codeHash: string;
  exp: number;
  sentAt: number;
  resends: number;
};

export function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function newChallenge(pending: PendingSignIn, code: string, resends: number): OtpChallenge {
  const cid = randomBytes(16).toString("base64url");
  const now = Date.now();
  return { ...pending, cid, codeHash: hashCode(cid, code), exp: now + OTP_TTL_SECONDS * 1000, sentAt: now, resends };
}

export function sealChallenge(challenge: OtpChallenge): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(challenge), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Null for anything forged, tampered with, sealed under another secret, or expired. */
export function openChallenge(token: string | undefined): OtpChallenge | null {
  if (!token || !process.env.ADMIN_SESSION_SECRET) return null;
  try {
    const raw = Buffer.from(token, "base64url");
    // authTagLength pins the tag at 16 bytes; GCM would otherwise accept a truncated one.
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    const challenge = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    return typeof challenge?.exp === "number" && Date.now() <= challenge.exp ? (challenge as OtpChallenge) : null;
  } catch {
    return null;
  }
}

/**
 * ponytail: per-process memory. Wrong-code counts and spent challenges live in
 * this process only, so a restart forgets them and a second instance would not
 * see them. What survives both: a challenge mints at most one Session row (its
 * tokenHash comes from the cid and is unique), and admin-auth.ts caps wrong
 * codes per account. A sign-in with no User row (env owner, JSON store) has no
 * row, so a used cookie and code could mint again after a restart, within the
 * challenge's 10 minutes. Move this to a shared store (Redis or a table) if
 * that matters or Next runs more than one instance.
 */
const ledger = new Map<string, { wrong: number; dead: boolean; exp: number }>();

function entry(challenge: OtpChallenge) {
  const now = Date.now();
  for (const [cid, row] of ledger) if (row.exp < now) ledger.delete(cid);
  let row = ledger.get(challenge.cid);
  if (!row) {
    row = { wrong: 0, dead: false, exp: challenge.exp };
    ledger.set(challenge.cid, row);
  }
  return row;
}

/**
 * Constant-time and single use. "locked" is the wrong guess that used up the
 * last try; "dead" is a challenge already used, locked or replaced by a resend.
 */
export function checkCode(challenge: OtpChallenge, code: string): "ok" | "wrong" | "locked" | "dead" {
  const row = entry(challenge);
  if (row.dead) return "dead";
  const given = Buffer.from(hashCode(challenge.cid, code));
  const expected = Buffer.from(String(challenge.codeHash));
  if (given.length === expected.length && timingSafeEqual(given, expected)) {
    row.dead = true;
    return "ok";
  }
  row.wrong += 1;
  if (row.wrong < MAX_WRONG_CODES) return "wrong";
  row.dead = true;
  return "locked";
}

export function isChallengeDead(challenge: OtpChallenge): boolean {
  return entry(challenge).dead;
}

/** A resend replaced it: only the newest code may work. */
export function retireChallenge(challenge: OtpChallenge): void {
  entry(challenge).dead = true;
}

/**
 * "ibgram24@gmail.com" -> "****@gmail.com": which mailbox provider to check.
 * Only a right password reaches this, and the first and last letters it used
 * to show gave a phisher the shape of the address.
 */
export function maskRecipient(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 1 ? "****" : `****${email.slice(at)}`;
}

/**
 * Mail the code. This goes to the SES transport directly, not through
 * sendGuardedEmail: the guard stores the message body in OutboundMessage, which
 * would leave a live sign-in code sitting in the database, and it needs the
 * database, which would lock the env owner out during an outage (the case
 * verifyAdminCredentials keeps that owner for).
 */
export async function sendSignInCode(to: string | undefined, code: string, ip: string): Promise<boolean> {
  const message = adminSignInCodeEmail({ code, ip, requestedAt: new Date() });
  if (to && (await sendMailRaw({ to, ...message }))) return true;
  if (process.env.NODE_ENV === "production") {
    // sendMailRaw logs its own failures; a missing address never reaches it.
    if (!to) console.error("[admin-otp] No address for the admin sign-in code: set ADMIN_EMAIL.");
    return false;
  }
  // Local development without SMTP: the server console stands in for the inbox.
  console.warn(`[admin-otp] Sign-in code for ${to || "(ADMIN_EMAIL is not set)"}: ${code} (not emailed)`);
  return true;
}

function hashCode(cid: string, code: string): string {
  return createHmac("sha256", secret()).update(`${cid}:${code}`).digest("base64url");
}

function key(): Buffer {
  return createHash("sha256").update(`admin-otp:${secret()}`).digest();
}

function secret(): string {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (!value) throw new Error("ADMIN_SESSION_SECRET is required for admin sign-in codes.");
  return value;
}
