import "server-only";

import { createHash } from "node:crypto";
import { hashToken } from "@ibgram/authentication";
import { headers } from "next/headers";
import { cache } from "react";
import { IMPERSONATION_COOKIE } from "@/app/admin/_lib/impersonation-ticket";
import { backendUrl, SESSION_COOKIE } from "@/lib/backend-proxy";
import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { dispatchEvent, recordEvent } from "@/lib/notifications/event";
import { describeDevice, newDeviceSignIn, type DeviceSession } from "./new-device";
import type { CurrentUser } from "./types";

/**
 * The backend could not say who this is: down, restarting, overloaded or too slow.
 *
 * Thrown, not returned as null, because null means "signed out" and every caller answers that
 * with /login or a 401: a backend restart used to sign out everybody who clicked during it. It
 * grants nothing either. A page that does not catch it renders its error boundary, a route
 * handler answers 500, and a caller that wants a gentler "try again" can check `instanceof`.
 */
export class AuthUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Sign-in could not be checked just now. Please try again in a moment.", { cause });
    this.name = "AuthUnavailableError";
  }
}

const ME_TIMEOUT_MS = 3_000;
const SESSION_TTL_MS = 15_000;
/**
 * Has to stay above the number of people active at once: past that, each request pushes out
 * somebody who is about to ask again, and nearly every one goes to the backend. About 1 KB a
 * session, so roughly 50 MB in each process once full, which it gets to over time: an expired
 * entry only leaves when it is asked for or pushed out.
 */
const SESSION_CACHE_MAX = 50_000;

/**
 * Who each session cookie belongs to, keyed by the cookie's sha256 and held for SESSION_TTL_MS,
 * least recently used first. An entry is the lookup's promise, so requests that arrive together
 * share one backend call. Failures are never kept.
 *
 * ponytail: per process. A session revoked or an account suspended keeps working for up to
 * SESSION_TTL_MS in each Next process that already checked it (logout also clears the cookie,
 * so only a copied token can use that window). Close it with a shared store, or by evicting
 * on revoke, if that window ever matters.
 */
const sessions = new Map<string, { at: number; user: Promise<CurrentUser | null> }>();

/**
 * Server-side current user, for layouts, pages, route handlers and server actions.
 *
 * Null means signed out: no session cookie, or the backend said 401. Anything else the backend
 * does (no answer within ME_TIMEOUT_MS, a 5xx, a body without a user) throws
 * AuthUnavailableError. `cache()` makes it one lookup per render: the dashboard layout, the
 * nested layout and the page each ask.
 */
export const getServerUser = cache(async (): Promise<CurrentUser | null> => {
  const cookieHeader = (await headers()).get("cookie");
  // View-as (admin/_lib/impersonation.ts): honoured first, and loaded only when its cookie is
  // here. It throws for a write the session may not make, so this is the one write guard.
  if (cookieHeader?.includes(`${IMPERSONATION_COOKIE}=`)) {
    const viewing = await (await import("@/app/admin/_lib/impersonation")).viewAsSession();
    if (viewing) return viewing.user;
  }

  const token = sessionCookie(cookieHeader);
  if (!token) return null;

  const user = await lookUpSession(token);
  // Here rather than in a layout because every authenticated surface — both
  // dashboards, every server action — already routes through this function,
  // and a sign-in alert wired to one page only covers the people who happen
  // to land on it.
  //
  // The `catch` is not decoration: the alert is allowed to fail, the sign-in
  // it is attached to is not.
  if (user) await noteSignIn(user).catch(() => {});
  return user;
});

/**
 * Whether this request is served under a view-as ticket. A read receipt or a "first opened" stamp
 * records the person's own attention, so a render that writes one skips it while staff are the
 * ones looking (read-only or not). False outside a request (a script, a test).
 */
export async function isViewingAs(): Promise<boolean> {
  let cookieHeader: string | null;
  try {
    cookieHeader = (await headers()).get("cookie");
  } catch {
    return false;
  }
  if (!cookieHeader?.includes(`${IMPERSONATION_COOKIE}=`)) return false;
  return Boolean(await (await import("@/app/admin/_lib/impersonation")).viewAsSession());
}

const SESSION_COOKIE_VALUE = new RegExp(`(?:^|;)\\s*${SESSION_COOKIE}=([^;]*)`);

/**
 * The first session cookie in the header, which is the one the backend's cookie parser reads.
 * Only that cookie is forwarded, so the cache key and what the backend checks cannot differ.
 */
function sessionCookie(cookieHeader: string | null): string | null {
  return cookieHeader?.match(SESSION_COOKIE_VALUE)?.[1].trim() || null;
}

function lookUpSession(token: string): Promise<CurrentUser | null> {
  const key = createHash("sha256").update(token).digest("hex");
  const now = Date.now();

  const hit = sessions.get(key);
  sessions.delete(key);
  if (hit && now - hit.at < SESSION_TTL_MS) {
    sessions.set(key, hit); // back to the most recently used end
    return hit.user;
  }

  if (sessions.size >= SESSION_CACHE_MAX) sessions.delete(sessions.keys().next().value!);
  const entry = { at: now, user: askBackend(token) };
  sessions.set(key, entry);
  entry.user.catch(() => {
    if (sessions.get(key) === entry) sessions.delete(key);
  });
  return entry.user;
}

async function askBackend(token: string): Promise<CurrentUser | null> {
  const ask = () =>
    fetch(`${backendUrl()}/api/auth/me`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(ME_TIMEOUT_MS),
    });

  let res: Response;
  try {
    // One retry when the connection itself failed (a dropped keep-alive socket, the backend
    // mid-restart). None after a timeout, which has already spent the time a page can wait.
    res = await ask().catch((error: unknown) => {
      if ((error as { name?: string } | null)?.name === "TimeoutError") throw error;
      return ask();
    });
  } catch (error) {
    throw new AuthUnavailableError(error);
  }

  const body = await res.json().catch(() => null);
  if (res.status === 401) return null;
  const user = res.ok ? body?.data?.user : null;
  if (!user?.id) throw new AuthUnavailableError(new Error(`GET /api/auth/me answered ${res.status}`));
  return user as CurrentUser;
}

/* -------------------------------------------------------------------------- */
/* New-device alerts                                                          */
/* -------------------------------------------------------------------------- */

/**
 * How many of the account's sign-ins to read back.
 *
 * ponytail: an account with more than this many sign-ins newer than its last
 * one from the device in hand reads as a new device. That errs towards an
 * extra alert rather than a missed one, which is the right direction for a
 * security notice. A per-device query would need the fingerprint in SQL, which
 * means a stored column, which means a migration.
 */
const SIGN_IN_HISTORY = 50;

/**
 * Who has already been checked in this process, as the promise that checked
 * them.
 *
 * Two jobs, one map. `getServerUser` is called several times per render — a
 * layout, a nested layout, the page — and concurrently, so a plain boolean set
 * would let two of those calls both find no `EventLog` row and both send. The
 * second caller instead awaits the first caller's promise. Everything after
 * that is a map hit, which is what keeps two queries off the hot path of every
 * authenticated render.
 *
 * It is a cost optimisation and NOT where correctness lives: the `EventLog`
 * row is, so clearing this map or restarting the process cannot cause a second
 * email.
 */
const checked = new Map<string, Promise<void>>();
/** As many as SESSION_CACHE_MAX, for the same reason. About 12 MB in each process once full. */
const CHECKED_CEILING = 50_000;

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

/**
 * Not the first `x-forwarded-for` hop: the client writes that one, and this
 * address is printed in the new-device alert, where a familiar forged one
 * would hide a stranger's sign-in.
 */
async function requestDevice(): Promise<{ userAgent: string | null; ipAddress: string | null }> {
  const head = await headers();
  const ip = clientIp(head);
  return {
    userAgent: head.get("user-agent")?.slice(0, 400) || null,
    ipAddress: ip === "unknown" ? null : ip,
  };
}

async function noteSignIn(user: CurrentUser): Promise<void> {
  const { userAgent, ipAddress } = await requestDevice();
  if (!userAgent) return;

  const key = `${user.id}:${describeDevice(userAgent)}`;
  const seen = checked.get(key);
  if (seen) return seen;

  // Started and recorded with no `await` between the two, so two concurrent
  // renders cannot both get past the lookup above. The cost of claiming it
  // this early is that a transient database failure is not retried until the
  // process restarts — one missed alert, weighed against a duplicate that
  // tells somebody their account was signed into twice when it was not.
  //
  // Full, it drops its oldest entry. Clearing it all at once sent every active
  // user back through the two queries above on their next request.
  if (checked.size >= CHECKED_CEILING) checked.delete(checked.keys().next().value!);
  const run = alertOnNewDevice({
    userId: user.id,
    accountType: user.accountType,
    userAgent,
    ipAddress,
  });
  checked.set(key, run);
  return run;
}

/**
 * Raise `auth.new_device` when this account has not signed in from this device
 * before.
 *
 * Never throws. It runs inside somebody's page render and a page must not fail
 * because a notification rule, or the mail transport, did.
 *
 * Exported for its test, which is the only way to prove the one thing in here
 * that is genuinely dangerous: the payload MUST name the user. `resolveAudience`
 * narrows to named users only when the payload names some, so a dispatch
 * without an id turns a rule for the `student` audience into an email to every
 * student on the platform.
 */
export async function alertOnNewDevice(input: {
  userId: string;
  accountType: string | null;
  userAgent: string | null;
  ipAddress: string | null;
}): Promise<void> {
  try {
    // Revoked and expired rows included on purpose: a laptop signed out last
    // month is still a laptop this account has used, and dropping those rows
    // would alert somebody every time they returned to a device they own.
    const sessions: DeviceSession[] = await prisma.session.findMany({
      where: { userId: input.userId },
      orderBy: { createdAt: "desc" },
      take: SIGN_IN_HISTORY,
      select: { id: true, userAgent: true, createdAt: true },
    });

    const signIn = newDeviceSignIn({ userAgent: input.userAgent, sessions, now: new Date() });
    if (!signIn) return;

    // One alert per session row. Without this the same sign-in would be
    // reported again on the next render inside the grace window, and after
    // every deploy, because nothing else records that it was sent.
    //
    // ponytail: two processes can still pass this check at the same moment and
    // send twice. A unique index on (type, subjectType, subjectId) would close
    // it; that is a migration, and a duplicate security notice is a far
    // smaller fault than a missing one.
    const already = await prisma.eventLog.findFirst({
      where: { type: "auth.new_device", subjectType: "Session", subjectId: signIn.sessionId },
      select: { id: true },
    });
    if (already) return;

    const when = signIn.signedInAt.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    const where = input.ipAddress ? ` from ${input.ipAddress}` : "";
    // Tutors and students each have a signed-in device list to be sent to.
    // Staff accounts have none, and get no link rather than a wrong one.
    const deviceList =
      input.accountType === "tutor"
        ? "/tutor/policy"
        : input.accountType === "student"
          ? "/student/account#security"
          : null;

    const payload: Record<string, string> = {
      // Not optional. See the note on this function.
      userId: input.userId,
      device: signIn.device,
      ipAddress: input.ipAddress ?? "",
      signedInAt: signIn.signedInAt.toISOString(),
      heading: "A new device signed in to your account",
      body: `${signIn.device}${where} signed in on ${when}. If that was you there is nothing to do. If it was not, change your password and sign that device out.`,
    };
    if (deviceList) {
      payload.href = deviceList;
      payload.ctaHref = `${SITE_URL}${deviceList}`;
      payload.ctaLabel = "Review my devices";
    }

    const logged = await recordEvent({
      type: "auth.new_device",
      actorType: "user",
      actorId: input.userId,
      subjectType: "Session",
      subjectId: signIn.sessionId,
      payload,
    });

    await dispatchEvent({
      id: logged.id,
      type: "auth.new_device",
      subjectType: "Session",
      subjectId: signIn.sessionId,
      payload,
    });
  } catch (caught) {
    console.error("[auth] could not check for a new-device sign-in:", caught);
  }
}

/* -------------------------------------------------------------------------- */
/* One device for students                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Did this browser's session end because the same student account signed in
 * on another device? The backend ends a student's other sessions at sign-in
 * and stamps them with the new session's creation time, so this is exact:
 * expiry and an ordinary sign-out never match.
 */
export async function endedBySignInElsewhere(): Promise<boolean> {
  const token = sessionCookie((await headers()).get("cookie"));
  if (!token) return false;
  try {
    const ended = await prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { id: true, userId: true, revokedAt: true, user: { select: { accountType: true } } },
    });
    if (!ended?.revokedAt || ended.user.accountType !== "student") return false;
    const newer = await prisma.session.findFirst({
      where: { userId: ended.userId, id: { not: ended.id }, createdAt: ended.revokedAt },
      select: { id: true },
    });
    return newer !== null;
  } catch {
    return false;
  }
}
