import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

import { prisma } from "@/lib/db";
import { recordAccess } from "./audit";
import { getStaffContext } from "./access";
import {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_MINUTES,
  type ImpersonationTicket,
  signTicket,
  verifyTicket,
} from "./impersonation-ticket";

/**
 * "View as" — open a student's or tutor's dashboard as them, to see what they
 * see when they report a problem.
 *
 * Three safeguards, because this is the most dangerous capability in the
 * console:
 *
 *   1. **Read-only by default.** Writing while impersonating needs a second,
 *      separate grant, so the common case cannot change someone's data.
 *   2. **Visible.** The banner is undismissable and full-width; there is no
 *      state in which you are impersonating and the page looks normal.
 *   3. **Attributable.** Start and end are written to AccessLog, and every
 *      audited mutation carries the real actor plus the impersonated user.
 *
 * The ticket is a signed cookie rather than a database row so it cannot outlive
 * its TTL even if a cleanup job never runs. Its shape and signature live in
 * `impersonation-ticket.ts`, which the access gate also reads.
 */

export class ImpersonationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImpersonationError";
  }
}

/**
 * Begin impersonating. The caller must already have passed
 * `requireConfirmed("impersonate", reason)`.
 */
export async function startImpersonation(input: {
  targetUserId: string;
  reason: string;
  canWrite?: boolean;
  minutes?: number;
}): Promise<ImpersonationTicket> {
  const ctx = await getStaffContext();
  if (!ctx) throw new ImpersonationError("You must be signed in.");

  const reason = input.reason?.trim();
  if (!reason || reason.length < 8) {
    throw new ImpersonationError("Impersonation needs a written reason of at least 8 characters.");
  }

  // Starting a second session while one is live would chain tickets and leave
  // the audit trail ambiguous about who was really driving.
  if (await currentImpersonation()) {
    throw new ImpersonationError("Stop the current impersonation session before starting another.");
  }

  const target = await prisma.user.findUnique({
    where: { id: input.targetUserId },
    select: { id: true, username: true, email: true, deletedAt: true, staffMember: { select: { id: true } } },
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

  const minutes = Math.min(
    Math.max(input.minutes ?? IMPERSONATION_MAX_MINUTES, 1),
    IMPERSONATION_MAX_MINUTES,
  );
  const now = Date.now();
  const ticket: ImpersonationTicket = {
    actorUserId: ctx.userId,
    actorUsername: ctx.username,
    targetUserId: target.id,
    targetLabel: target.username || target.email,
    // Writing requires BOTH the impersonate capability and this explicit flag,
    // which the UI only offers to an owner.
    canWrite: input.canWrite === true && ctx.level === "owner",
    issuedAt: now,
    expiresAt: now + minutes * 60_000,
    nonce: randomUUID(),
  };

  const store = await cookies();
  store.set(IMPERSONATION_COOKIE, signTicket(ticket), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: minutes * 60,
  });

  await recordAccess({
    kind: "impersonate.start",
    outcome: "ok",
    userId: ctx.userId.startsWith("env:") ? null : ctx.userId,
    email: ctx.email,
    ipAddress: ctx.ip,
    userAgent: ctx.userAgent,
    meta: {
      targetUserId: target.id,
      targetLabel: ticket.targetLabel,
      reason,
      canWrite: ticket.canWrite,
      expiresAt: new Date(ticket.expiresAt).toISOString(),
    },
  });

  return ticket;
}

export async function stopImpersonation(): Promise<void> {
  const store = await cookies();
  const current = verifyTicket(store.get(IMPERSONATION_COOKIE)?.value);
  store.set(IMPERSONATION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });

  if (current) {
    await recordAccess({
      kind: "impersonate.end",
      outcome: "ok",
      userId: current.actorUserId.startsWith("env:") ? null : current.actorUserId,
      meta: { targetUserId: current.targetUserId, targetLabel: current.targetLabel },
    });
  }
}

/**
 * The active ticket with its remaining minutes already computed.
 *
 * The countdown is worked out here rather than in the banner because reading
 * the clock during a component's render is impure — and a server component
 * that silently disagrees with the client about the time is how hydration
 * mismatches start.
 */
export async function currentImpersonationView(): Promise<
  (ImpersonationTicket & { minutesLeft: number }) | null
> {
  const ticket = await currentImpersonation();
  if (!ticket) return null;
  return { ...ticket, minutesLeft: Math.max(0, Math.round((ticket.expiresAt - Date.now()) / 60_000)) };
}

/** The active ticket, or null. Safe to call from any server component. */
export async function currentImpersonation(): Promise<ImpersonationTicket | null> {
  try {
    const store = await cookies();
    return verifyTicket(store.get(IMPERSONATION_COOKIE)?.value);
  } catch {
    return null;
  }
}

/**
 * Guard for any write while impersonating. Call at the top of a mutation that
 * a dashboard can reach.
 */
export async function assertImpersonationAllowsWrite(): Promise<void> {
  const ticket = await currentImpersonation();
  if (!ticket) return;
  if (!ticket.canWrite) {
    throw new ImpersonationError(
      "You are viewing as another user. This session is read-only, so the change was not made.",
    );
  }
}

// One import site for everything impersonation-related, so callers and specs
// do not need to know the ticket module exists.
export {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_MINUTES,
  type ImpersonationTicket,
  verifyTicket,
};
