import "server-only";

import { randomUUID } from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";

import type { CurrentUser } from "@/lib/auth/types";
import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { PATHNAME_HEADER } from "@/lib/return-to";
import { getStaffContext } from "./access";
import { getAdminSession } from "./admin-auth";
import { recordAccess } from "./audit";
import { effectiveCapabilities, type StaffLevelName } from "./capabilities";
import { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, withRoleFallback } from "./role-columns";
import { inTerritory } from "./record-scope";
import {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_MINUTES,
  type ImpersonationTicket,
  type ViewAsKind,
  dashboardPathFor,
  isWriteRequest,
  signTicket,
  verifyTicket,
} from "./impersonation-ticket";

/**
 * "View as" — open a student's or tutor's dashboard as them, to see what they
 * see when they report a problem.
 *
 * Safeguards, because this is the most dangerous capability in the console:
 *
 *   1. **Owners and leads only**, holding `impersonate`, with a typed reason.
 *   2. **Read-only by default.** Writing needs the second grant,
 *      `impersonate.write`, AND an explicit "Act as" when the session starts.
 *      Every dashboard write goes through `getServerUser()`, which asks
 *      `viewAsSession()`, which refuses the write in
 *      `assertImpersonationAllowsWrite` — one guard, not one per action.
 *   3. **Bound and short.** The ticket is an HMAC-signed cookie naming the
 *      staff record, their console Session row, the target and an expiry of at
 *      most 30 minutes. It is honoured only while that sign-in is live and the
 *      person still holds the capability.
 *   4. **Visible.** An undismissable banner with Stop on every console and
 *      dashboard page served under it.
 *   5. **Attributable.** Start, end and every dashboard request are written to
 *      AccessLog with the real actor; audited console mutations carry the
 *      impersonated user (access.ts).
 *   6. **No staff targets, no nesting.**
 */

export class ImpersonationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImpersonationError";
  }
}

/** A record page in the console, so Stop can return there. */
const RETURN_TO = /^\/admin\/(students|tutors)\/[A-Za-z0-9_-]{1,64}\/?$/;

/**
 * Begin impersonating. The caller must already have passed
 * `requireConfirmed("impersonate", reason)`.
 *
 * Returns the signed ticket; the route sets it as a cookie on each of
 * `ticketCookiePaths(ticket.targetKind)`.
 */
export async function startImpersonation(input: {
  targetUserId: string;
  reason: string;
  canWrite?: boolean;
  returnTo?: string;
}): Promise<{ ticket: ImpersonationTicket; token: string }> {
  const ctx = await getStaffContext();
  if (!ctx) throw new ImpersonationError("You must be signed in.");

  const reason = input.reason?.trim();
  if (!reason || reason.length < 8) {
    throw new ImpersonationError("Impersonation needs a written reason of at least 8 characters.");
  }
  if ((ctx.level !== "owner" && ctx.level !== "lead") || !ctx.capabilities.has("impersonate")) {
    throw new ImpersonationError("View-as is limited to owners and leads holding the View as capability.");
  }
  // The dashboard renders the target's invoices and earnings; money never reaches someone without money.view.
  if (!ctx.capabilities.has("money.view")) {
    throw new ImpersonationError("View-as shows the person's payments and earnings, so it also needs See money (money.view).");
  }
  if (input.canWrite === true && !ctx.capabilities.has("impersonate.write")) {
    throw new ImpersonationError(
      "Making changes as someone needs the second grant, \"Make changes while viewing as another user\".",
    );
  }

  // The dashboard cannot read the console cookie, so it honours a ticket by
  // looking up these two rows. A sign-in without them has nothing to bind to.
  const sid = (await getAdminSession())?.sid;
  if (ctx.staffId.startsWith("env:") || !sid) {
    throw new ImpersonationError(
      "View-as needs a console sign-in tied to a staff record. Sign out, sign back in with your staff account, and try again.",
    );
  }

  // Starting a second session while one is live would chain tickets and leave
  // the audit trail ambiguous about who was really driving.
  if (await currentImpersonation()) {
    throw new ImpersonationError("Stop the current impersonation session before starting another.");
  }

  const target = await prisma.user.findUnique({
    where: { id: input.targetUserId },
    select: {
      id: true,
      username: true,
      firstName: true,
      lastName: true,
      accountType: true,
      deletedAt: true,
      staffMember: { select: { id: true } },
    },
  });
  if (!target || target.deletedAt) throw new ImpersonationError("That account no longer exists.");

  // Impersonating another staff member would let a lead borrow an owner's
  // console. View-as is for students and tutors only.
  if (target.staffMember) {
    throw new ImpersonationError("Staff accounts cannot be impersonated.");
  }
  if (target.id === ctx.userId) {
    throw new ImpersonationError("You are already yourself.");
  }
  if (!(await inTerritory(ctx, "account", target.id))) {
    throw new ImpersonationError("That account no longer exists.");
  }
  const targetKind: ViewAsKind | null =
    target.accountType === "tutor" ? "tutor" : target.accountType === "student" ? "student" : null;
  if (!targetKind) {
    throw new ImpersonationError("View-as opens a student or tutor dashboard, and this account has neither.");
  }

  const now = Date.now();
  const returnTo = input.returnTo && RETURN_TO.test(input.returnTo) ? input.returnTo : "/admin/dashboard";
  const ticket: ImpersonationTicket = {
    actorUserId: ctx.userId,
    actorUsername: ctx.username,
    actorStaffId: ctx.staffId,
    actorSessionId: sid,
    targetUserId: target.id,
    targetLabel: [target.firstName, target.lastName].filter(Boolean).join(" ").trim() || target.username,
    targetKind,
    returnTo: returnTo.endsWith("/") ? returnTo : `${returnTo}/`,
    canWrite: input.canWrite === true,
    issuedAt: now,
    expiresAt: now + IMPERSONATION_MAX_MINUTES * 60_000,
    nonce: randomUUID(),
  };

  await recordAccess({
    kind: "impersonate.start",
    outcome: "ok",
    userId: ctx.userId,
    email: ctx.email,
    ipAddress: ctx.ip,
    userAgent: ctx.userAgent,
    meta: {
      targetUserId: target.id,
      targetLabel: ticket.targetLabel,
      targetKind,
      staffId: ctx.staffId,
      reason,
      canWrite: ticket.canWrite,
      expiresAt: new Date(ticket.expiresAt).toISOString(),
    },
  });

  return { ticket, token: signTicket(ticket) };
}

/**
 * Log the end of the current session and return its ticket (for where to send
 * the person next). The route clears the cookies, on every path one may sit on.
 */
export async function stopImpersonation(): Promise<ImpersonationTicket | null> {
  const current = await currentImpersonation();
  if (current) {
    await recordAccess({
      kind: "impersonate.end",
      outcome: "ok",
      userId: current.actorUserId,
      meta: { targetUserId: current.targetUserId, targetLabel: current.targetLabel },
    });
  }
  return current;
}

/**
 * Minutes left on a ticket. Here rather than in the banner because reading the
 * clock during a component's render is impure.
 */
export function minutesLeft(ticket: ImpersonationTicket, now: number = Date.now()): number {
  return Math.max(0, Math.round((ticket.expiresAt - now) / 60_000));
}

/** The active ticket with its remaining minutes already computed. */
export async function currentImpersonationView(): Promise<
  (ImpersonationTicket & { minutesLeft: number }) | null
> {
  const ticket = await currentImpersonation();
  if (!ticket) return null;
  return { ...ticket, minutesLeft: minutesLeft(ticket) };
}

/** The active ticket in this browser, or null. Verifies the signature only. */
export async function currentImpersonation(): Promise<ImpersonationTicket | null> {
  try {
    const store = await cookies();
    return verifyTicket(store.get(IMPERSONATION_COOKIE)?.value);
  } catch {
    // cookies() throws outside a request scope (a script, a unit test).
    return null;
  }
}

/**
 * The one write guard. A request served under a view-as ticket that would
 * change something is refused unless the session may write.
 */
export function assertImpersonationAllowsWrite(view: { canWrite: boolean } | null, write: boolean): void {
  if (!view || !write || view.canWrite) return;
  throw new ImpersonationError(
    "You are viewing as another user. This session is read-only, so the change was not made.",
  );
}

const TARGET_SELECT = {
  id: true,
  email: true,
  username: true,
  firstName: true,
  lastName: true,
  avatarUrl: true,
  accountType: true,
  deletedAt: true,
  staffMember: { select: { id: true } },
  tutorProfile: { select: { avatarUrl: true, deletedAt: true } },
  roles: {
    select: {
      role: { select: { name: true, permissions: { select: { permission: { select: { name: true } } } } } },
    },
  },
} as const;

export type ViewAs = {
  user: CurrentUser;
  ticket: ImpersonationTicket & { minutesLeft: number };
};

/**
 * The dashboard's half: who this request is, if it is being made under a
 * view-as ticket. `getServerUser()` asks this first whenever the ticket cookie
 * is present, so every dashboard page, server action and route handler under
 * the ticket's path resolves the same way.
 *
 * Null — and the request falls back to the browser's own session — unless the
 * ticket verifies AND its staff record is still active at owner or lead level
 * with `impersonate` AND the console Session it names is still live AND the
 * target is still a non-staff, non-deleted account.
 *
 * Every honoured request writes one AccessLog row naming the real actor. A
 * write the session may not make is logged as failed, then refused, and a
 * request whose row could not be written is refused too.
 *
 * `cache` makes it one check and one log row per render, shared by the layout,
 * the page and the banner.
 */
export const viewAsSession = cache(async (): Promise<ViewAs | null> => {
  const [head, store] = await Promise.all([headers(), cookies()]);
  const ticket = verifyTicket(store.get(IMPERSONATION_COOKIE)?.value);
  if (!ticket) return null;

  const now = new Date();
  const [session, staffRead, target] = await Promise.all([
    prisma.session.findUnique({
      where: { id: ticket.actorSessionId },
      select: { userId: true, revokedAt: true, expiresAt: true },
    }),
    withRoleFallback((withRoles) =>
      prisma.staffMember.findUnique({
        where: { id: ticket.actorStaffId },
        select: {
          userId: true,
          level: true,
          status: true,
          ...(withRoles ? { role: ROLE_SELECT.role } : {}),
          grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
          user: { select: { email: true } },
        },
      }),
    ),
    prisma.user.findUnique({ where: { id: ticket.targetUserId }, select: TARGET_SELECT }),
  ]);

  const staff = staffRead.result as {
    userId: string;
    level: string;
    status: string;
    role?: { capabilities: string[] } | null;
    grants: Array<{ capability: string; expiresAt: Date | null; effect?: string | null }>;
    user: { email: string | null };
  } | null;
  if (!session || !staff || session.userId !== ticket.actorUserId || staff.userId !== ticket.actorUserId) return null;
  if (session.revokedAt || session.expiresAt.getTime() <= now.getTime()) return null;
  const level = staff.level as StaffLevelName;
  if (staff.status !== "active" || (level !== "owner" && level !== "lead")) return null;
  const capabilities = effectiveCapabilities(level, staff.grants, now, roleOf(staff, staffRead.rolesReady));
  // money.view too: the dashboard shows the target's payments. Re-read per request, so revoking either ends it.
  if (!capabilities.has("impersonate") || !capabilities.has("money.view")) return null;
  if (!target || target.deletedAt || target.staffMember) return null;

  const write = isWriteRequest(head);
  // The grant is re-checked on every request: revoking it ends writing now,
  // not when the ticket runs out.
  const canWrite = ticket.canWrite && capabilities.has("impersonate.write");
  const ip = clientIp(head);
  const action = head.get("next-action");
  const logged = await recordAccess({
    kind: "impersonate.request",
    outcome: write && !canWrite ? "failed" : "ok",
    userId: ticket.actorUserId,
    email: staff.user.email,
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: head.get("user-agent"),
    meta: {
      targetUserId: target.id,
      targetLabel: ticket.targetLabel,
      staffId: ticket.actorStaffId,
      path: head.get(PATHNAME_HEADER),
      write,
      ...(action ? { action } : {}),
    },
  });
  assertImpersonationAllowsWrite({ canWrite }, write);
  // Every impersonated request names the real actor, so one that could not be logged is not
  // served as them. Thrown rather than null: null would quietly answer as the browser's own session.
  if (!logged) {
    throw new ImpersonationError("The view-as log could not be written, so this was not opened as them. Try again.");
  }

  const tutorPhoto = target.tutorProfile && !target.tutorProfile.deletedAt ? target.tutorProfile.avatarUrl : null;
  return {
    user: {
      id: target.id,
      email: target.email,
      username: target.username,
      firstName: target.firstName,
      lastName: target.lastName,
      avatarUrl: tutorPhoto ?? target.avatarUrl,
      accountType: target.accountType ?? null,
      roles: target.roles.map((row) => row.role.name),
      permissions: [
        ...new Set(target.roles.flatMap((row) => row.role.permissions.map((entry) => entry.permission.name))),
      ],
    },
    ticket: { ...ticket, canWrite, minutesLeft: minutesLeft(ticket, now.getTime()) },
  };
});

// One import site for everything impersonation-related, so callers and specs
// do not need to know the ticket module exists.
export {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_MINUTES,
  type ImpersonationTicket,
  dashboardPathFor,
  verifyTicket,
};
