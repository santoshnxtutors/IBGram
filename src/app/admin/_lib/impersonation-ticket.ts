import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The impersonation ticket: its shape, its signature, and nothing else.
 *
 * Split out of `impersonation.ts` so the access gate can verify a ticket
 * without importing that module. `impersonation.ts` imports `getStaffContext`
 * from `access.ts`, so having `access.ts` import it back would close a module
 * cycle — and a cycle whose bindings resolve to `undefined` under one bundler
 * and work under another is not something to risk in the code path that
 * decides who you are.
 *
 * Deliberately free of `server-only`, Prisma and `next/headers`: it is pure
 * crypto over a plain object, which is also what makes it directly testable.
 */

export const IMPERSONATION_COOKIE = "ibgram_admin_impersonation";
export const IMPERSONATION_MAX_MINUTES = 30;

export type ImpersonationTicket = {
  /** Staff member doing the impersonating. */
  actorUserId: string;
  actorUsername: string;
  /** The user being viewed. */
  targetUserId: string;
  targetLabel: string;
  /** Whether writes are permitted. Defaults to false. */
  canWrite: boolean;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
};

function secret(): string {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (!value) throw new Error("ADMIN_SESSION_SECRET is required to impersonate.");
  return value;
}

export function signTicket(ticket: ImpersonationTicket): string {
  const payload = Buffer.from(JSON.stringify(ticket), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

/**
 * Verify and decode, or null.
 *
 * Returns null — never throws — for a missing, malformed, unsigned,
 * wrongly-signed or expired token, so a caller cannot accidentally treat a
 * verification failure as a verification.
 */
export function verifyTicket(token: string | undefined): ImpersonationTicket | null {
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;

  let expected: string;
  try {
    expected = createHmac("sha256", secret()).update(payload).digest("base64url");
  } catch {
    return null;
  }

  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const ticket = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as ImpersonationTicket;
    if (!ticket.targetUserId || !ticket.actorUserId) return null;
    if (Date.now() > ticket.expiresAt) return null;
    return ticket;
  } catch {
    return null;
  }
}
