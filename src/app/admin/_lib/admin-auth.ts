import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";

import { ADMIN_NO_STORE_HEADERS, jsonNoStore } from "@/lib/cache/revalidation";
import { clientIp } from "@/lib/client-ip";
import { adminLoginSchema } from "../_validators/admin-validators";
import {
  MAX_RESENDS,
  OTP_COOKIE,
  OTP_TTL_SECONDS,
  RESEND_COOLDOWN_SECONDS,
  checkCode,
  generateCode,
  isChallengeDead,
  isOtpEnabled,
  maskRecipient,
  newChallenge,
  openChallenge,
  retireChallenge,
  sealChallenge,
  sendSignInCode,
  type OtpChallenge,
  type PendingSignIn,
} from "./admin-otp";
import { ROLE_PERMISSIONS } from "./admin-users";
import type { AdminPermission, AdminUserRole } from "../_types/admin";

const COOKIE_NAME = "ibgram_admin_session";
/**
 * The last time a person actually used the console: a click, a key, a scroll.
 * Signed and bound to the session's issuedAt, refreshed only by
 * POST /admin/api/auth/activity (which the shell's IdleWatch sends on real
 * input) and never by background polling, so an open, unattended tab still
 * signs out. Both session readers refuse a session whose mark is missing or
 * older than the idle limit, so the limit holds with the tab closed too.
 */
const SEEN_COOKIE = "ibgram_admin_seen";
const SESSION_TTL_SECONDS = 60 * 60 * 8;
/** "Keep me signed in" lengthens the absolute cap only; the idle limit still applies. Was 14 days. */
const REMEMBER_TTL_SECONDS = 60 * 60 * 12;
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

/**
 * Sign-in budgets, each a fixed window in this process's memory. Each is checked
 * and counted in one synchronous step before any await, so a concurrent burst
 * cannot pass the check before any of it is counted. With these, an attacker who
 * has the password gets 10 guesses at a code per hour, not 5 per email sent.
 */
type Budget = Map<string, { count: number; resetAt: number }>;
/** Per IP: every request to login, otp and resend. 6 per 15 minutes; a verified code clears it. */
const LOGIN_ATTEMPTS: Budget = new Map();
/** Per account: 5 codes mailed per 15 minutes, which also caps the mail an attacker can trigger. */
const CODES_SENT: Budget = new Map();
/** Per account, across every challenge and resend: 10 wrong codes per hour. */
const WRONG_CODES: Budget = new Map();

/** Shaped like a real scrypt hash, so checking a password against it costs what a real check does. */
const DUMMY_PASSWORD_HASH = `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`;

export type AdminSession = {
  username: string;
  email?: string;
  /** The User this sign-in belongs to, when it has one (the backend and staff paths). */
  userId?: string;
  /** The Session row behind this cookie. getStaffContext refuses the cookie once it is revoked. */
  sid?: string;
  /** Minted after the emailed code. While the code step is on, a cookie without it is refused. */
  mfa?: boolean;
  role: AdminUserRole;
  roles?: string[];
  permissions: AdminPermission[];
  backendPermissions?: string[];
  issuedAt: number;
  expiresAt: number;
};

/** A password that checked out, before any session exists. */
type VerifiedLogin = Omit<PendingSignIn, "remember">;

export function getAdminCookieName() {
  return COOKIE_NAME;
}

/**
 * The signed admin cookie, and nothing else: it is minted only after the
 * emailed code checks out.
 *
 * This used to accept the backend's `ibgram_session` cookie on its own. Anyone
 * with the password gets one of those from POST /api/auth/login on the main
 * site, so presenting it here skipped the code entirely. Every console gate
 * reads through this (getStaffContext, requireAdminSession, /admin/api/auth/me);
 * requireAdminRequest already read only the signed cookie.
 */
export const getAdminSession = cache(async (): Promise<AdminSession | null> => {
  const cookieStore = await cookies();
  const session = verifySessionToken(cookieStore.get(COOKIE_NAME)?.value);
  if (!session || !seenIsFresh(session, cookieStore.get(SEEN_COOKIE)?.value)) return null;
  return session;
});

export async function requireAdminSession(): Promise<AdminSession> {
  const session = await getAdminSession();
  if (!session) redirect((await adminSessionIsIdle()) ? "/admin/login/?reason=idle" : "/admin/login");
  return session;
}

export async function redirectIfAdminSession() {
  const session = await getAdminSession();
  if (session) redirect("/admin/dashboard");
}

export function requireAdminRequest(request: NextRequest): AdminSession | Response {
  const localCookie = request.cookies.get(COOKIE_NAME)?.value;
  const session = verifySessionToken(localCookie);
  if (!session || !seenIsFresh(session, request.cookies.get(SEEN_COOKIE)?.value)) {
    return jsonNoStore({ error: "Admin session required." }, { status: 401 });
  }
  return session;
}

/** Minutes without a click, key or scroll before the console signs out: ADMIN_IDLE_MINUTES, 5 to 240, default 30. */
export function idleLimitMs(): number {
  const minutes = Number(process.env.ADMIN_IDLE_MINUTES);
  const whole = Number.isFinite(minutes) && minutes > 0 ? Math.min(240, Math.max(5, Math.round(minutes))) : 30;
  return whole * 60_000;
}

/** The activity mark for a session issued at `issuedAt`, as of `at`. Exported for tests. */
export function sealSeen(issuedAt: number, at: number): string {
  return `${at}.${createHmac("sha256", getSecret()).update(`admin-seen:${issuedAt}:${at}`).digest("base64url")}`;
}

/**
 * Whether `value` is this session's activity mark and younger than the idle
 * limit. Bound to issuedAt, so a mark from another sign-in does not count.
 */
export function seenIsFresh(session: Pick<AdminSession, "issuedAt">, value: string | undefined, now = Date.now()): boolean {
  if (!value || typeof session.issuedAt !== "number") return false;
  const at = Number(value.split(".")[0]);
  if (!Number.isSafeInteger(at) || !safeCompare(value, sealSeen(session.issuedAt, at))) return false;
  return at <= now + 60_000 && now - at <= idleLimitMs();
}

/**
 * Ms before this request's verified activity mark goes stale (0 with no live
 * session). The shell hands it to IdleWatch, whose clock then starts from the
 * server's mark instead of from whenever the page happened to mount: a page
 * render never moves the mark, so a mount is not activity.
 */
export async function idleLeftMs(now = Date.now()): Promise<number> {
  const session = await getAdminSession();
  if (!session) return 0;
  const at = Number((await cookies()).get(SEEN_COOKIE)?.value?.split(".")[0]);
  return Math.max(0, Math.min(idleLimitMs(), at + idleLimitMs() - now));
}

/**
 * A correctly signed session whose activity mark has lapsed: signed out for
 * being idle, not a stranger. Only a cookie this server signed passes, so
 * telling this caller "sign in again" discloses nothing to anyone else.
 */
export async function adminSessionIsIdle(): Promise<boolean> {
  const cookieStore = await cookies();
  const session = verifySessionToken(cookieStore.get(COOKIE_NAME)?.value);
  return Boolean(session) && !seenIsFresh(session!, cookieStore.get(SEEN_COOKIE)?.value);
}

function seenCookieOptions() {
  return cookieOptions(Math.ceil(idleLimitMs() / 1000));
}

/**
 * The shell's "someone is here" ping. Moves the activity mark forward, and only
 * for a session that is still within its idle limit: an idle session cannot be
 * revived by it, only signed in again.
 */
export async function handleAdminActivity(request: NextRequest): Promise<Response> {
  if (!isSameOriginJson(request)) return jsonNoStore({ error: "Not from the admin console." }, { status: 403 });
  const session = verifySessionToken(request.cookies.get(COOKIE_NAME)?.value);
  if (!session || !seenIsFresh(session, request.cookies.get(SEEN_COOKIE)?.value)) {
    return jsonNoStore({ error: "You were signed out after a period without activity.", signedOut: true }, { status: 401 });
  }
  const now = Date.now();
  const response = withNoStoreHeaders(NextResponse.json({ ok: true, idleSeconds: Math.round(idleLimitMs() / 1000) }));
  response.cookies.set(SEEN_COOKIE, sealSeen(session.issuedAt, now), seenCookieOptions());
  return response;
}

export async function handleAdminLogin(request: NextRequest): Promise<Response> {
  const ip = clientIp(request.headers);
  const refused = admit(request, ip);
  if (refused) return refused;

  const parsed = adminLoginSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid login request." }, { status: 400 });
  }

  if (!isAuthConfigured()) {
    return jsonNoStore({ error: "Admin auth is not configured." }, { status: 503 });
  }

  const { username, password, remember } = parsed.data;
  // Checked before the password, so a locked account answers the same whether
  // the guess was right or wrong: the per-IP budget alone let many IPs guess
  // one staff password, reading "code sent" vs 401 as the oracle.
  const account = username.trim().toLowerCase().slice(0, 64);
  const { sharedHits } = await import("@/lib/rate-limit-shared");
  if ((await sharedHits(FAIL_BUCKET, account).catch(() => 0)) >= ACCOUNT_FAIL_LIMIT) {
    logAccess("lockout", "failed", { username: account }, request, ip);
    return jsonNoStore({ error: "Too many failed sign-ins for this account. Try again in 15 minutes." }, { status: 429 });
  }
  const login = (await loginWithBackendAuth(request, username, password)) ?? (await verifyAdminCredentials(username, password));
  if (!login) {
    await recordAccountFailure(account).catch(() => undefined);
    // The name as typed, clipped: who was being guessed at is the useful part.
    logAccess("login", "failed", { username: username.trim().slice(0, 64) }, request, ip);
    return jsonNoStore({ error: "Invalid admin credentials." }, { status: 401 });
  }

  if (!isOtpEnabled()) {
    LOGIN_ATTEMPTS.delete(ip);
    logAccess("login", "ok", whoSignedIn(login), request, ip);
    return sessionResponse({ ...login, remember }, request, ip);
  }
  // The password is right, but no session exists until the emailed code is entered.
  return sendCode({ ...login, remember }, ip, 0);
}

/** POST /admin/api/auth/otp/ { code }: the second step, and the only way to a session while OTP is on. */
export async function handleAdminOtpVerify(request: NextRequest): Promise<Response> {
  const ip = clientIp(request.headers);
  const refused = admit(request, ip);
  if (refused) return refused;

  const challenge = openChallenge(request.cookies.get(OTP_COOKIE)?.value);
  if (!challenge) return restartResponse("Your sign-in code has expired. Sign in again.", 401);

  const body = await request.json().catch(() => ({}));
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) {
    return jsonNoStore({ error: "Enter the 6-digit code from the email." }, { status: 400 });
  }

  // The 5-miss cap is per challenge, and every password entry or resend starts a new one.
  const account = accountKey(challenge);
  if (spent(WRONG_CODES, account) >= 10) {
    return restartResponse("Too many incorrect codes for this account. Try again in an hour.", 429);
  }
  const result = checkCode(challenge, code);
  if (result === "dead") return restartResponse("This code is no longer valid. Sign in again.", 401);
  if (result !== "ok") {
    bump(WRONG_CODES, account, ONE_HOUR);
    if (result === "wrong") {
      return jsonNoStore({ error: "That code is not right. Check the newest email and try again." }, { status: 401 });
    }
    logAccess("lockout", "failed", whoSignedIn(challenge), request, ip);
    return restartResponse("Too many incorrect codes. Sign in again to get a new one.", 429);
  }

  const response = await sessionResponse(challenge, request, ip, challenge.cid);
  if (response.ok) {
    LOGIN_ATTEMPTS.delete(ip);
    logAccess("login", "ok", whoSignedIn(challenge), request, ip);
  }
  return response;
}

/** POST /admin/api/auth/otp/resend/: a new code and challenge, once a minute, three times per sign-in. */
export async function handleAdminOtpResend(request: NextRequest): Promise<Response> {
  const ip = clientIp(request.headers);
  const refused = admit(request, ip);
  if (refused) return refused;

  const challenge = openChallenge(request.cookies.get(OTP_COOKIE)?.value);
  if (!challenge || isChallengeDead(challenge)) return restartResponse("Your sign-in has expired. Sign in again.", 401);

  const wait = Math.ceil((challenge.sentAt + RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000);
  if (wait > 0) {
    return jsonNoStore({ error: `You can ask for a new code in ${wait} seconds.`, retryAfter: wait }, { status: 429 });
  }
  if (challenge.resends >= MAX_RESENDS) {
    return jsonNoStore({ error: "No more codes can be sent for this sign-in. Use the last one, or sign in again." }, { status: 429 });
  }

  return sendCode(challenge, ip, challenge.resends + 1, challenge);
}

export async function handleAdminLogout(request?: NextRequest): Promise<Response> {
  const response = withNoStoreHeaders(NextResponse.json({ ok: true, redirectTo: "/admin/login" }));
  response.cookies.set(COOKIE_NAME, "", cookieOptions(0));
  response.cookies.set(SEEN_COOKIE, "", cookieOptions(0));
  // Clearing this browser's cookie does nothing to a copy of it; revoking the row does.
  const session = verifySessionToken(request?.cookies.get(COOKIE_NAME)?.value);
  if (session && request) {
    logAccess("logout", "ok", { username: session.username, email: session.email, userId: session.userId }, request, clientIp(request.headers));
  }
  const sid = session?.sid;
  if (sid) {
    try {
      const { prisma } = await import("@/lib/db");
      await prisma.session.updateMany({ where: { id: sid, revokedAt: null }, data: { revokedAt: new Date() } });
    } catch (error) {
      console.error("[admin-auth] Could not revoke the console session on logout:", error);
    }
  }
  const backendUrl = getBackendUrl();
  if (backendUrl && request) {
    try {
      const backendResponse = await fetch(`${backendUrl}/api/auth/logout`, {
        method: "POST",
        headers: {
          cookie: request.headers.get("cookie") ?? "",
          "x-request-id": request.headers.get("x-request-id") ?? "",
        },
        cache: "no-store",
      });
      // After cookies.set(), which rewrites Set-Cookie: appended before it, as
      // this used to be, the backend's cleared cookie never reached the browser.
      for (const value of backendResponse.headers.getSetCookie()) response.headers.append("set-cookie", value);
    } catch {
      // The local admin cookie is cleared above even if the backend is unavailable.
    }
  }
  return response;
}

/**
 * Mail a fresh code, and hand the browser the sealed challenge it has to bring back.
 * Everything before the await is synchronous, so concurrent sign-ins or resends
 * cannot get past the budget, or all find `replaces` still live, together.
 */
async function sendCode(pending: PendingSignIn, ip: string, resends: number, replaces?: OtpChallenge): Promise<Response> {
  if (bump(CODES_SENT, accountKey(pending), FIFTEEN_MINUTES) > 5) {
    return jsonNoStore({ error: "Too many sign-in codes were sent for this account. Try again in 15 minutes." }, { status: 429 });
  }
  // A resend replaces its challenge: only the newest code may work.
  if (replaces) retireChallenge(replaces);
  const code = generateCode();
  const challenge = newChallenge(pending, code, resends);
  if (!(await sendSignInCode(pending.email, code, ip))) {
    return jsonNoStore({ error: "We could not send your sign-in code. Try again in a minute." }, { status: 503 });
  }
  const response = withNoStoreHeaders(
    NextResponse.json({ otpRequired: true, sentTo: pending.email ? maskRecipient(pending.email) : "" }),
  );
  response.cookies.set(OTP_COOKIE, sealChallenge(challenge), cookieOptions(OTP_TTL_SECONDS));
  return response;
}

/**
 * The one place a session is minted, so the code step and the kill switch mint
 * the same cookie. `cid` is the verified challenge's; the kill switch has none.
 *
 * The backend's ibgram_session cookie is no longer relayed here: nothing in
 * /admin reads it, and it signed every admin into the main site, where the
 * proxy then sent "/" to /dashboard/. Logout still clears one left from before.
 */
async function sessionResponse(pending: PendingSignIn, request: NextRequest, ip: string, cid?: string): Promise<Response> {
  const ttl = pending.remember ? REMEMBER_TTL_SECONDS : SESSION_TTL_SECONDS;
  const now = Date.now();
  const expiresAt = now + ttl * 1000;
  let sid: string | undefined;
  try {
    sid = await openSessionRow(pending.identity.userId, expiresAt, request, ip, cid);
  } catch (error) {
    // The unique tokenHash says this challenge already minted a session: the
    // used-code ledger is per process, so this is a replay after a restart.
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      return restartResponse("This code has already been used. Sign in again.", 401);
    }
    throw error;
  }
  const response = withNoStoreHeaders(NextResponse.json({ ok: true, redirectTo: "/admin/dashboard" }));
  const session = signSession({ ...pending.identity, sid, mfa: Boolean(cid), issuedAt: now, expiresAt });
  response.cookies.set(COOKIE_NAME, session, cookieOptions(ttl));
  response.cookies.set(SEEN_COOKIE, sealSeen(now, now), seenCookieOptions());
  response.cookies.set(OTP_COOKIE, "", cookieOptions(0));
  return response;
}

/**
 * A Session row for a console sign-in, so the cookie can be ended before it expires.
 *
 * The cookie is signed, not stored: logout only cleared one browser's copy, and
 * "Sign out of every device", offboarding and a password reset revoke Session
 * rows, which a console sign-in never had. The env owner and the JSON store
 * have no User row, so they get none.
 *
 * The tokenHash is an HMAC of the challenge id, so one challenge can mint one
 * row (tokenHash is unique), and random without one. Either way it never leaves
 * the server and no cookie hashes to it, so the row is not a backend login.
 */
async function openSessionRow(userId: string | undefined, expiresAt: number, request: NextRequest, ip: string, cid?: string) {
  if (!userId) return undefined;
  const { prisma } = await import("@/lib/db");
  const row = await prisma.session.create({
    data: {
      userId,
      tokenHash: cid
        ? createHmac("sha256", getSecret()).update(`admin-otp:${cid}`).digest("hex")
        : createHash("sha256").update(randomBytes(32)).digest("hex"),
      expiresAt: new Date(expiresAt),
      ipAddress: ip,
      userAgent: request.headers.get("user-agent"),
    },
    select: { id: true },
  });
  return row.id;
}

/** A challenge that cannot be used: say why, drop its cookie, and send the form back to the password step. */
function restartResponse(error: string, status: number): Response {
  const response = withNoStoreHeaders(NextResponse.json({ error, restart: true }, { status }));
  response.cookies.set(OTP_COOKIE, "", cookieOptions(0));
  return response;
}

/** HttpOnly, Strict, scoped to /admin, Secure in production: the session's flags, and the challenge's. */
function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const, path: "/admin", maxAge };
}

type AccessWho = { username: string; email?: string | null; userId?: string | null };

function whoSignedIn(login: VerifiedLogin): AccessWho {
  return { username: login.identity.username, email: login.email, userId: login.identity.userId };
}

/** Sign-ins (and failed ones), lockouts and sign-outs, into the access log. Not awaited: a log write must never hold up or fail a sign-in. */
function logAccess(kind: "login" | "lockout" | "logout", outcome: "ok" | "failed", who: AccessWho, request: NextRequest, ip: string) {
  void import("./audit")
    .then(({ recordAccess }) =>
      recordAccess({
        kind,
        outcome,
        userId: who.userId ?? null,
        email: who.email ?? null,
        ipAddress: ip,
        userAgent: request.headers.get("user-agent"),
        meta: { username: who.username, secondFactor: isOtpEnabled() ? "email-code" : "none" },
      }),
    )
    .catch(() => {});
}

async function loginWithBackendAuth(request: NextRequest, username: string, password: string): Promise<VerifiedLogin | null> {
  const backendUrl = getBackendUrl();
  if (!backendUrl) return null;

  try {
    const backendResponse = await fetch(`${backendUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": request.headers.get("x-forwarded-for") ?? "",
        "user-agent": request.headers.get("user-agent") ?? "",
        "x-request-id": request.headers.get("x-request-id") ?? "",
      },
      body: JSON.stringify({ usernameOrEmail: username, password }),
      cache: "no-store",
    });

    const payload = await backendResponse.json().catch(() => ({}));
    if (!backendResponse.ok || !payload?.success || !payload?.data?.user) return null;

    const user = payload.data.user;
    if (typeof user.username !== "string" || !user.username) return null;
    const identity = adminIdentityFromBackendUser(user);

    /**
     * The backend accepts any account's password, a student's included, and
     * that used to come back here as a "viewer" console sign-in: an emailed
     * code, then a signed admin cookie. Only staff get either, by the rule
     * getStaffContext applies to every request: an active StaffMember, or no
     * StaffMember and the owner role as ADMIN_USERNAME (the account the seed
     * makes super_admin).
     */
    const { prisma } = await import("@/lib/db");
    const account = await prisma.user.findFirst({
      where: { username: identity.username, deletedAt: null },
      select: { id: true, staffMember: { select: { status: true } } },
    });
    const staff = account?.staffMember;
    const envOwner = identity.role === "owner" && identity.username === process.env.ADMIN_USERNAME;
    if (staff ? staff.status !== "active" : !envOwner) return null;

    // The backend's Set-Cookie is dropped: see sessionResponse.
    return { identity: { ...identity, userId: account?.id }, email: typeof user.email === "string" ? user.email : undefined };
  } catch {
    return null;
  }
}

function getBackendUrl(): string {
  return (process.env.BACKEND_URL ?? "").replace(/\/$/, "");
}

function withNoStoreHeaders<T extends NextResponse>(response: T): T {
  Object.entries(ADMIN_NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
  return response;
}

function adminIdentityFromBackendUser(user: {
  username?: string;
  email?: string;
  roles?: string[];
  permissions?: string[];
  status?: string;
}): PendingSignIn["identity"] {
  const role = mapBackendRole(user.roles ?? []);
  const permissions = mapBackendPermissions(user.permissions ?? [], role);
  return {
    username: user.username ?? "admin",
    email: user.email,
    role,
    roles: user.roles ?? [],
    permissions,
    backendPermissions: user.permissions ?? [],
  };
}

function mapBackendRole(roles: string[]): AdminUserRole {
  if (roles.includes("super_admin")) return "owner";
  if (roles.includes("admin")) return "admin";
  if (roles.includes("editor") || roles.includes("content_manager") || roles.includes("seo_manager") || roles.includes("tutor_manager")) return "editor";
  return "viewer";
}

function mapBackendPermissions(permissions: string[], role: AdminUserRole): AdminPermission[] {
  const mapped = new Set<AdminPermission>();
  if (permissions.includes("pages.read")) mapped.add("pages:read");
  if (permissions.includes("pages.update") || permissions.includes("pages.create")) mapped.add("pages:write");
  if (permissions.includes("pages.publish")) mapped.add("pages:publish");
  if (permissions.includes("pages.create")) mapped.add("generator:use");
  if (permissions.includes("tutors.update") || permissions.includes("tutors.create")) mapped.add("tutors:write");
  if (permissions.includes("locations.update") || permissions.includes("locations.create")) mapped.add("locations:write");
  if (permissions.includes("seo.update") || permissions.includes("internal_links.update")) mapped.add("seo:write");
  if (permissions.includes("assets.upload")) mapped.add("assets:write");
  if (permissions.includes("imports.create")) mapped.add("imports:write");
  if (permissions.includes("settings.update")) mapped.add("settings:write");
  if (permissions.includes("users.update") || permissions.includes("users.create")) mapped.add("users:manage");
  if (mapped.size === 0) return ROLE_PERMISSIONS[role] ?? ROLE_PERMISSIONS.viewer;
  mapped.add("dashboard:read");
  return Array.from(mapped);
}

export function isAuthConfigured(): boolean {
  if (getBackendUrl()) return true;
  return Boolean(process.env.ADMIN_USERNAME && process.env.ADMIN_SESSION_SECRET && (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH));
}

export function signSession(session: AdminSession): string {
  const payload = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
  const signature = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifySessionToken(token?: string): AdminSession | null {
  if (!process.env.ADMIN_SESSION_SECRET) return null;
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;

  const expected = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  if (!safeCompare(signature, expected)) return null;

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AdminSession;
    // `Date.now() > undefined` is false, so a token with no expiresAt never expired.
    if (!session.username || !session.role || typeof session.expiresAt !== "number" || Date.now() > session.expiresAt) return null;
    // While the code step is on, only a cookie minted after it counts: ones from
    // before it existed, or from a kill-switch window, stop working with it.
    if (isOtpEnabled() && session.mfa !== true) return null;
    return {
      ...session,
      permissions: Array.isArray(session.permissions) ? session.permissions : ROLE_PERMISSIONS[session.role] ?? [],
    };
  } catch {
    return null;
  }
}

/**
 * Resolution order, most authoritative first:
 *
 *   1. A StaffMember row in the database — the Phase 1A path. Everyone ends up
 *      here once `scripts/staff/migrate-admin-users.ts --write` has run.
 *   2. The ADMIN_USERNAME environment owner.
 *   3. The local JSON store.
 *
 * 2 and 3 are kept deliberately: removing them before every admin has signed in
 * through the database would lock the owner out of the console with no way back.
 * They are the cutover fallback, not the design.
 *
 * Each also says where that person's sign-in code goes.
 */
async function verifyAdminCredentials(username: string, password: string): Promise<VerifiedLogin | null> {
  const dbUser = await verifyStaffCredentials(username, password);
  if (dbUser) return dbUser;

  const envUsername = process.env.ADMIN_USERNAME ?? "";
  const validEnvUsername = safeCompare(username, envUsername);
  const validEnvPassword = await verifyPassword(password);
  if (validEnvUsername && validEnvPassword) {
    return {
      // With the User row's id, sessionResponse opens a Session row and the
      // cookie carries its sid, so this sign-in can be revoked like any other.
      identity: { username: envUsername, userId: await envOwnerUserId(envUsername), role: "owner", permissions: ROLE_PERMISSIONS.owner },
      email: process.env.ADMIN_EMAIL,
    };
  }

  // The legacy JSON admin store is retired: its users never had a StaffMember,
  // so getStaffContext refused them on every page anyway.
  return null;
}

/**
 * The env owner's User row, when one exists. None, or a database outage, still
 * signs them in without a Session row: this is the cutover path, and it must
 * not lock the owner out before scripts/staff/migrate-admin-users.ts has run.
 */
async function envOwnerUserId(username: string): Promise<string | undefined> {
  try {
    const { prisma } = await import("@/lib/db");
    const user = await prisma.user.findFirst({ where: { username, deletedAt: null }, select: { id: true } });
    return user?.id;
  } catch {
    return undefined;
  }
}

/** The new path: a User with a StaffMember row and an scrypt password. */
async function verifyStaffCredentials(username: string, password: string): Promise<VerifiedLogin | null> {
  const identifier = username.trim().toLowerCase();
  if (!identifier || !password) return null;

  try {
    const { prisma } = await import("@/lib/db");
    const { verifyPassword: verifyStaffPassword } = await import("./staff");
    const { effectiveCapabilities } = await import("./capabilities");
    const { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, withRoleFallback } = await import("./role-columns");

    // With the role (phase17); before that migration, the same read without it,
    // so nobody is locked out of signing in by a column that is not there yet.
    const read = await withRoleFallback((withRoles) =>
      prisma.user.findFirst({
        where: { OR: [{ username: identifier }, { email: identifier }], deletedAt: null },
        select: {
          id: true,
          username: true,
          email: true,
          passwordHash: true,
          staffMember: {
            select: {
              level: true,
              status: true,
              ...(withRoles ? { role: ROLE_SELECT.role } : {}),
              grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
            },
          },
        },
      }),
    );
    const user = read.result as {
      id: string;
      username: string;
      email: string;
      passwordHash: string;
      staffMember: {
        level: string;
        status: string;
        role?: { capabilities: string[] } | null;
        grants: Array<{ capability: string; expiresAt: Date | null; effect?: string | null }>;
      } | null;
    } | null;

    // A paused or offboarded person must not be able to sign in at all.
    if (!user?.staffMember || user.staffMember.status !== "active") {
      // The same scrypt a real check runs, so the response time does not say
      // whether this username is staff.
      verifyStaffPassword(password, DUMMY_PASSWORD_HASH);
      return null;
    }
    if (!verifyStaffPassword(password, user.passwordHash)) return null;

    const level = user.staffMember.level as "owner" | "lead" | "manager" | "operator" | "viewer";
    const capabilities = [
      ...effectiveCapabilities(level, user.staffMember.grants, new Date(), roleOf(user.staffMember, read.rolesReady)),
    ];

    return {
      identity: {
        username: user.username,
        userId: user.id,
        // The legacy AdminSession.role vocabulary is narrower than StaffLevel;
        // the capability set on the staff record is what actually gates anything.
        role: level === "owner" ? "owner" : level === "lead" ? "admin" : level === "viewer" ? "viewer" : "editor",
        // Carried for backwards compatibility with any surface still reading
        // session.permissions; the real check is requireCapability().
        permissions: capabilities as unknown as AdminSession["permissions"],
      },
      email: user.email,
    };
  } catch {
    // A database outage must fall through to the env owner rather than lock
    // everyone out of the console.
    return null;
  }
}

async function verifyPassword(password: string): Promise<boolean> {
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (hash) {
    const digest = createHash("sha256").update(password).digest("hex");
    const normalizedHash = hash.startsWith("sha256:") ? hash.slice("sha256:".length) : hash;
    return safeCompare(digest, normalizedHash);
  }
  const plainPassword = process.env.ADMIN_PASSWORD?.trim();
  // Refuse to compare if no password is configured — prevents empty-string bypass.
  if (!plainPassword) return false;
  return safeCompare(password, plainPassword);
}

function getSecret(): string {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error("ADMIN_SESSION_SECRET is required for admin sessions.");
  return secret;
}

/**
 * The first step of login, otp and resend, before any await: same-origin JSON
 * only, then the per-IP count. A cross-site page can post a text/plain body that
 * request.json() still parses, which with ADMIN_OTP_ENABLED=false would sign a
 * victim's browser into the attacker's console account. Refused here without
 * counting, so a cross-site page cannot spend a victim's per-IP budget either.
 */
/** Failed admin passwords per account, counted in Postgres so every process shares it. */
const FAIL_BUCKET = "admin-login-fail";
const ACCOUNT_FAIL_LIMIT = 10;
let failLimiter: Promise<(key: string) => Promise<boolean>> | undefined;
const recordAccountFailure = async (account: string) =>
  (await (failLimiter ??= import("@/lib/rate-limit-shared").then((m) => m.sharedLimit(FAIL_BUCKET, ACCOUNT_FAIL_LIMIT, FIFTEEN_MINUTES))))(account);

function admit(request: NextRequest, ip: string): Response | null {
  if (!isSameOriginJson(request)) {
    return jsonNoStore({ error: "Sign in from the IB Gram admin login page." }, { status: 403 });
  }
  if (bump(LOGIN_ATTEMPTS, ip, FIFTEEN_MINUTES) > 6) {
    return jsonNoStore({ error: "Too many login attempts. Try again shortly." }, { status: 429 });
  }
  return null;
}

/** Browsers send Sec-Fetch-Site on every fetch; Origin is the fallback for ones that predate it. */
function isSameOriginJson(request: NextRequest): boolean {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return false;
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  try {
    return request.headers.get("origin") === new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "").origin;
  } catch {
    return false;
  }
}

/** Code budgets follow the account, whichever address or challenge it comes from. */
function accountKey({ identity }: PendingSignIn): string {
  return identity.userId ?? identity.username;
}

/** Count one more against `key` and return the count in its current window. */
function bump(budget: Budget, key: string, windowMs: number): number {
  const now = Date.now();
  const row = budget.get(key);
  if (row && now <= row.resetAt) return ++row.count;
  // Re-inserted at the end, so rows stay in resetAt order and the expired ones
  // are a prefix: dropping them is cheap, and the map never outgrows a window.
  budget.delete(key);
  for (const [stale, { resetAt }] of budget) {
    if (resetAt >= now) break;
    budget.delete(stale);
  }
  budget.set(key, { count: 1, resetAt: now + windowMs });
  return 1;
}

/** The count in `key`'s current window, without adding to it. */
function spent(budget: Budget, key: string): number {
  const row = budget.get(key);
  return row && Date.now() <= row.resetAt ? row.count : 0;
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
