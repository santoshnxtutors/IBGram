import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { cookies } from "next/headers";

import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { getAdminSession, type AdminSession } from "./admin-auth";
import {
  type Capability,
  type StaffLevelName,
  LEGACY_ROLE_TO_LEVEL,
  effectiveCapabilities,
  outranks,
  requiresReason,
} from "./capabilities";
import { IMPERSONATION_COOKIE, verifyTicket } from "./impersonation-ticket";
import { isWithinScope, type ScopeRef, type ScopeRow } from "./scope";

/**
 * The single access gate. Every admin route handler and every server action
 * goes through `requireCapability`; nothing checks permissions by hand.
 *
 * Two rules, both deliberate:
 *
 *   1. **No access answers 404, not 403.** A person without `money.view` must
 *      not learn that /admin/money exists. `notFound()` renders the same page a
 *      genuinely missing route would.
 *   2. **Reason-gated actions need a typed reason**, recorded on the audit row.
 *      There is no OTP/authenticator step — that was cut from scope — so the
 *      reason plus an explicit confirm is the step-up.
 */

export type StaffContext = {
  staffId: string;
  userId: string;
  username: string;
  email: string | null;
  level: StaffLevelName;
  capabilities: ReadonlySet<Capability>;
  scopes: ScopeRow[];
  /** True while this request is running as someone else. */
  impersonating: { userId: string; label: string } | null;
  ip: string | null;
  userAgent: string | null;
};

export class AccessDeniedError extends Error {
  constructor(
    readonly capability: Capability,
    readonly reason: "no-session" | "no-staff-record" | "missing-capability" | "out-of-scope" | "no-reason",
  ) {
    super(`Access denied: ${capability} (${reason})`);
    this.name = "AccessDeniedError";
  }
}

/**
 * Who, if anyone, this request is being made on behalf of.
 *
 * Read here rather than left as a hardcoded `null`: `mutateAs` writes
 * `impersonating.userId` onto the audit row, so while this returned null every
 * change made during a view-as session was recorded as though the staff member
 * had made it directly against their own account. The ticket is verified by
 * HMAC in `impersonation-ticket.ts`; a forged or expired cookie reads as null.
 */
async function currentImpersonationTarget(): Promise<{ userId: string; label: string } | null> {
  try {
    const store = await cookies();
    const ticket = verifyTicket(store.get(IMPERSONATION_COOKIE)?.value);
    if (!ticket) return null;
    return { userId: ticket.targetUserId, label: ticket.targetLabel };
  } catch {
    // cookies() throws outside a request scope (e.g. in a unit test).
    return null;
  }
}

async function requestMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  try {
    const h = await headers();
    // Not the first X-Forwarded-For entry: the client writes that one, and this
    // is the address stamped on every audit and reveal row.
    const ip = clientIp(h);
    return { ip: ip === "unknown" ? null : ip, userAgent: h.get("user-agent") };
  } catch {
    // headers() throws outside a request scope (e.g. in a unit test).
    return { ip: null, userAgent: null };
  }
}

/**
 * Resolve the signed-in staff member, or null.
 *
 * Memoised per request with React `cache`, because the gate is called many
 * times while rendering one page and each call would otherwise be two queries.
 */
export const getStaffContext = cache(async (): Promise<StaffContext | null> => {
  const session: AdminSession | null = await getAdminSession();
  if (!session) return null;

  const [meta, impersonating] = await Promise.all([requestMeta(), currentImpersonationTarget()]);

  // Username only. Every sign-in path puts User.username in the session, and
  // matching the email too let an account whose username was set to the
  // owner's email address resolve to the owner's row.
  const where = { username: session.username, deletedAt: null };

  let user:
    | {
        id: string;
        username: string;
        email: string | null;
        staffMember: {
          id: string;
          level: string;
          status: string;
          grants: Array<{ capability: string; expiresAt: Date | null }>;
          scopes: ScopeRow[];
        } | null;
      }
    | null = null;
  let staffTablesReady = true;

  try {
    user = await prisma.user.findFirst({
      where,
      select: {
        id: true,
        username: true,
        email: true,
        staffMember: {
          select: {
            id: true,
            level: true,
            status: true,
            grants: { select: { capability: true, expiresAt: true } },
            scopes: { select: { kind: true, refId: true, startedAt: true, endedAt: true } },
          },
        },
      },
    });
  } catch (error) {
    // Only "the table does not exist" — the pre-migration window. Any other
    // database failure must propagate: treating a dropped connection or a
    // permissions error as "fall back to the legacy role" would turn a blip
    // into a silent downgrade of the access model, which is worse than a 500.
    if (!isMissingTableError(error)) throw error;
    staffTablesReady = false;
    const legacy = await prisma.user.findFirst({
      where,
      select: { id: true, username: true, email: true },
    });
    user = legacy ? { ...legacy, staffMember: null } : null;
  }

  // The signed cookie has a Session row behind it (admin-auth.ts). Logout,
  // "Sign out of every device", offboarding and a password reset revoke that
  // row, and the cookie stops working with it.
  if (session.sid) {
    const row = user
      ? await prisma.session.findUnique({
          where: { id: session.sid },
          select: { userId: true, revokedAt: true, expiresAt: true },
        })
      : null;
    if (!row || row.userId !== user?.id || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return null;
  }

  /**
   * Before the Phase 1A tables exist, the signed-in admin's only identity is
   * their legacy session role, so it is mapped to a level and used as-is.
   *
   * This path exists because the gate is called by every admin page: without
   * it, deploying the code before running the migration takes the entire
   * console down rather than degrading to the access model it already had.
   * It disappears on its own the moment the tables are there.
   */
  if (!staffTablesReady) {
    const level = LEGACY_ROLE_TO_LEVEL[session.role] ?? "viewer";
    return {
      staffId: `env:${session.username}`,
      userId: user?.id ?? `env:${session.username}`,
      username: session.username,
      email: user?.email ?? session.email ?? null,
      level,
      capabilities: effectiveCapabilities(level),
      scopes: [],
      impersonating,
      ...meta,
    };
  }

  const staff = user?.staffMember;

  // Fallback for the cutover window: the environment owner signs in before a
  // StaffMember row exists. Treated as owner, which matches the behaviour of
  // the store this replaces. Removed once every admin has a row. That one
  // username only: role "owner" alone is whatever a signed cookie says, and
  // CI's e2e cookie said it for "ci-admin".
  if (!user || !staff) {
    if (session.role !== "owner" || session.username !== process.env.ADMIN_USERNAME) return null;
    return {
      staffId: `env:${session.username}`,
      userId: user?.id ?? `env:${session.username}`,
      username: session.username,
      email: user?.email ?? session.email ?? null,
      level: "owner",
      capabilities: effectiveCapabilities("owner"),
      scopes: [],
      impersonating,
      ...meta,
    };
  }

  if (staff.status !== "active") return null;

  return {
    staffId: staff.id,
    userId: user.id,
    username: user.username,
    email: user.email,
    level: staff.level as StaffLevelName,
    capabilities: effectiveCapabilities(staff.level as StaffLevelName, staff.grants),
    scopes: staff.scopes,
    impersonating,
    ...meta,
  };
});

/** Non-throwing check. Use this to decide whether to render a nav item. */
export async function can(capability: Capability, target?: ScopeRef | null): Promise<boolean> {
  const ctx = await getStaffContext();
  if (!ctx) return false;
  if (!ctx.capabilities.has(capability)) return false;
  if (target !== undefined && !isWithinScope(ctx.scopes, target)) return false;
  return true;
}

/** Which of these capabilities the signed-in person holds — for nav filtering. */
export async function heldCapabilities(
  capabilities: readonly Capability[],
): Promise<ReadonlySet<Capability>> {
  const ctx = await getStaffContext();
  if (!ctx) return new Set();
  return new Set(capabilities.filter((capability) => ctx.capabilities.has(capability)));
}

/**
 * The gate for a page or server action. Renders the 404 page when the person
 * may not be here, so the route's existence is not disclosed.
 *
 * Holding the capability is all this asks for. It deliberately does NOT enforce
 * the written reason that `REASON_REQUIRED` capabilities need, because a page
 * render has no reason to give — and when it did, every page gated on one threw
 * `AccessDeniedError("no-reason")` the moment it was opened. `/admin/people/add`
 * and `/admin/system/roles` both shipped broken that way.
 *
 * A reason belongs to the mutation, not to the view of the form, so it is
 * enforced in `requireConfirmed` — which every reason-required write already
 * goes through, and which holds the stricter bar of eight characters. The API
 * gate keeps its own check for the same reason: a route handler that writes is
 * the mutation.
 */
export async function requireCapability(
  capability: Capability,
  options: { target?: ScopeRef | null; reason?: string } = {},
): Promise<StaffContext> {
  const ctx = await getStaffContext();
  if (!ctx) notFound();
  if (!ctx.capabilities.has(capability)) notFound();
  if (options.target !== undefined && !isWithinScope(ctx.scopes, options.target)) notFound();

  return ctx;
}

/**
 * The gate for an API route. Returns a Response instead of rendering, and uses
 * 404 for the same disclosure reason — a 403 confirms the endpoint exists.
 */
export async function requireCapabilityForApi(
  capability: Capability,
  options: {
    target?: ScopeRef | null;
    reason?: string;
    /**
     * Set on a GET. A reason-gated capability like `access.manage` is gated
     * because of what it *changes*; demanding a sentence before someone may
     * read a list makes the read impossible to perform honestly — the only way
     * to satisfy it is to invent a reason in the client, which is worse than
     * not asking. So reads hold the capability without the step-up.
     *
     * Only ever correct on a non-mutating handler; `api-gates.test.ts` fails
     * the build if it appears anywhere else.
     */
    reading?: boolean;
  } = {},
): Promise<StaffContext | Response> {
  const ctx = await getStaffContext();
  const deny = () =>
    new Response(JSON.stringify({ error: "Not found." }), {
      status: 404,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });

  if (!ctx) return deny();
  if (!ctx.capabilities.has(capability)) return deny();
  if (options.target !== undefined && !isWithinScope(ctx.scopes, options.target)) return deny();

  if (!options.reading && requiresReason(capability) && !options.reason?.trim()) {
    return new Response(JSON.stringify({ error: "A reason is required for this action." }), {
      status: 422,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  return ctx;
}

/**
 * Step-up for money and access changes: a typed reason plus the capability.
 *
 * This is what replaced fresh-2FA when OTP was cut from scope. The reason is
 * not decoration — `mutate()` writes it onto the audit row, so every privileged
 * action carries a sentence explaining itself.
 */
export async function requireConfirmed(
  capability: Capability,
  reason: string,
  target?: ScopeRef | null,
): Promise<StaffContext> {
  const trimmed = reason?.trim() ?? "";
  if (trimmed.length < 8) {
    throw new AccessDeniedError(capability, "no-reason");
  }
  return requireCapability(capability, { target, reason: trimmed });
}

/**
 * May this person read contact details directly, without revealing them?
 *
 * Masking exists so a support operator working a queue all day does not have
 * every customer's phone number on screen, and so that reading one leaves a
 * trace. It was never meant to apply to the people who own the data: making an
 * owner click "reveal" on each of their own leads — against a daily cap — adds
 * friction, fills the reveal log with noise that hides the reads worth seeing,
 * and protects nothing, since they hold `pii.reveal` and are one click away.
 *
 * So owners and leads see contact details as they are. Everyone else sees them
 * masked, with a reveal control if they have been granted `pii.reveal` — which
 * is where the reason, the cap and the log do real work.
 */
export async function canSeeContactDetails(): Promise<boolean> {
  const ctx = await getStaffContext();
  if (!ctx) return false;
  return ctx.level === "owner" || ctx.level === "lead";
}

/** Can the signed-in person act on a staff member at `targetLevel`? */
export async function canActOnLevel(targetLevel: StaffLevelName): Promise<boolean> {
  const ctx = await getStaffContext();
  if (!ctx) return false;
  return outranks(ctx.level, targetLevel);
}

export function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

/**
 * Prisma's "table does not exist" (P2021), and the raw Postgres 42P01 it wraps.
 *
 * Matched narrowly and by code, never by message text or by catching
 * everything: this predicate is what decides whether a database error is
 * allowed to downgrade the access model, so it must say yes to exactly one
 * situation — the schema has not been migrated yet.
 */
export function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01") return true;
  // Prisma wraps the driver error; the cause carries the SQLSTATE.
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingTableError(cause));
}

/**
 * Prisma's "column does not exist" (P2022) and the raw Postgres 42703.
 *
 * The other half of the pre-migration window: `db push` adds a table in one
 * deploy and a column in the next, so a surface can find its table present and
 * a field missing. Matched by code for the same reason as its sibling — a
 * message-text match would also swallow a genuine typo in a raw query, and
 * then the page would claim "the migration has not run" forever.
 */
export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2022" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingColumnError(cause));
}

/** Either half of the pre-migration window: the table or one of its columns. */
export function isUnmigratedSchemaError(error: unknown): boolean {
  return isMissingTableError(error) || isMissingColumnError(error);
}

/**
 * Refuse a write that would publish, when the writer may only edit.
 *
 * `content.publish` is a separate capability — the level baselines say in so
 * many words that a manager "cannot publish content" — but on the CMS routes
 * publishing is not a separate endpoint. It arrives as `status: "published"` on
 * the same payload as an ordinary edit. So gating those routes on
 * `content.edit` alone let any manager or operator publish, and gating them on
 * `content.publish` instead would stop them editing a draft at all.
 *
 * Hence a second check, after the body is parsed: edit freely, and transition
 * to published only with the capability for it.
 *
 * 403 rather than the usual 404 here, deliberately. The 404 convention exists
 * so nobody learns a route exists; this caller already holds `content.edit` and
 * has reached the route, so there is nothing left to conceal and a clear
 * message is worth more than the pretence.
 */
export function refusePublishWithoutRights(
  ctx: StaffContext,
  status: string | null | undefined,
): Response | null {
  if (status !== "published") return null;
  if (ctx.capabilities.has("content.publish")) return null;
  return new Response(
    JSON.stringify({
      error:
        'Publishing needs the "Publish content" capability. Save this as a draft, or ask a lead to publish it.',
    }),
    { status: 403, headers: { "content-type": "application/json", "cache-control": "no-store" } },
  );
}
