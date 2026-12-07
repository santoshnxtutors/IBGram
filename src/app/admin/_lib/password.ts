import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Password hashing, and nothing else.
 *
 * Split out of `staff.ts` so a plain Node script can use it. `staff.ts` opens
 * with `import "server-only"`, which throws the moment it is loaded outside a
 * Next server component — so `scripts/staff/migrate-admin-users.ts`, whose
 * whole job is to hash passwords during the cutover, could not run at all:
 *
 *   Error: This module cannot be imported from a Client Component module.
 *     at src/app/admin/_lib/staff.ts:1:8
 *
 * Deliberately free of `server-only`, Prisma and the filesystem: it is pure
 * crypto over two strings, which is also what makes it directly testable.
 */

const PASSWORD_KEYLEN = 64;

/** scrypt with a per-password salt, stored as `scrypt:<salt>:<hash>`. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, PASSWORD_KEYLEN).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored?.startsWith("scrypt:")) return false;
  const [, salt, expected] = stored.split(":");
  if (!salt || !expected) return false;
  try {
    const actual = scryptSync(password, salt, PASSWORD_KEYLEN);
    const expectedBuf = Buffer.from(expected, "hex");
    // Compared only when the lengths match: timingSafeEqual throws otherwise,
    // and a thrown comparison would read as "not a match" by accident rather
    // than by decision.
    if (expectedBuf.length !== actual.length) return false;
    return timingSafeEqual(actual, expectedBuf);
  } catch {
    return false;
  }
}
