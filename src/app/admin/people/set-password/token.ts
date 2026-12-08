import "server-only";

import { createHmac } from "node:crypto";

/** How long an emailed console sign-in link works. */
export const SIGN_IN_LINK_HOURS = 24;

/**
 * The stored form of a console sign-in token.
 *
 * Keyed with the admin session secret rather than a bare sha256 because
 * PasswordResetToken is shared with the public reset flow, which looks rows up
 * by sha256(token). A bare hash would let /reset-password redeem this link and
 * store an argon2 hash the console's scrypt check can never verify, locking
 * the person out of the console with the very link meant to let them in.
 */
export function signInTokenHash(token: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error("ADMIN_SESSION_SECRET is required for console sign-in links.");
  return `staff:${createHmac("sha256", secret).update(token).digest("hex")}`;
}
