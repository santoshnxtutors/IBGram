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
  /**
   * The actor's StaffMember row and the console Session row they started from.
   * The dashboard cannot see the console cookie (it is scoped to /admin), so
   * these are what tie a ticket to a live, still-entitled sign-in: offboarding,
   * a revoked grant or "sign out everywhere" ends the view with it.
   */
  actorStaffId: string;
  actorSessionId: string;
  /** The user being viewed. */
  targetUserId: string;
  targetLabel: string;
  /** Which dashboard the ticket opens, and so which path its cookie is sent to. */
  targetKind: ViewAsKind;
  /** The console record the session was started from; Stop returns there. */
  returnTo: string;
  /** Whether writes are permitted. Defaults to false. */
  canWrite: boolean;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
};

export type ViewAsKind = "student" | "tutor";

/** The dashboard a kind of account lands on. */
export function dashboardPathFor(kind: ViewAsKind): "/student" | "/tutor" {
  return kind === "tutor" ? "/tutor" : "/student";
}

/**
 * Where a ticket cookie is sent: the console (banner, Stop, audit rows) and the
 * one dashboard it opens. Never "/": `/api` route handlers cannot tell a GET
 * from a POST through `headers()`, so they never see a ticket and keep
 * answering as the browser's own session. `/studio` is left out too, because
 * opening a live classroom joins the room as that person.
 */
export function ticketCookiePaths(kind: ViewAsKind): string[] {
  return ["/admin", dashboardPathFor(kind)];
}

/** Every path a ticket cookie can have been set on, "/" being the pre-scoping one. */
export const TICKET_COOKIE_PATHS_ALL = ["/admin", "/student", "/tutor", "/"] as const;

/**
 * A Set-Cookie value. Written by hand because Next's `cookies().set` keys by
 * name, so a second path for the same cookie would replace the first.
 */
export function ticketCookie(value: string, path: string, maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${IMPERSONATION_COOKIE}=${value}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; HttpOnly; SameSite=Strict${secure}`;
}

/**
 * Would this request change something, judged from its headers alone?
 *
 * Next runs a server action only for a request carrying `next-action`, or a
 * form post (multipart or urlencoded) — so checking those headers sees exactly
 * what Next dispatches on. Anything else with a body counts too: a client can
 * leave headers out, but not send a body without the framing that announces it.
 * The ticket's cookie paths hold no route handler that writes without a body
 * (pinned by `view-as-routes.test.ts`).
 */
export function isWriteRequest(headers: { get(name: string): string | null }): boolean {
  if (headers.get("next-action")) return true;
  if (headers.get("content-type")) return true;
  if (headers.get("transfer-encoding")) return true;
  const length = headers.get("content-length");
  return Boolean(length && length.trim() !== "0");
}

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
    // A ticket that cannot be tied to a staff record and a sign-in is not one.
    if (!ticket.actorStaffId || !ticket.actorSessionId) return null;
    if (ticket.targetKind !== "student" && ticket.targetKind !== "tutor") return null;
    if (!(Date.now() <= ticket.expiresAt)) return null;
    return { ...ticket, canWrite: ticket.canWrite === true };
  } catch {
    return null;
  }
}
