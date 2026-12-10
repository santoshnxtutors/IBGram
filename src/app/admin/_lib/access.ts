import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { cookies } from "next/headers";

import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { adminSessionIsIdle, getAdminSession, type AdminSession } from "./admin-auth";
import {
  type Capability,
  type DataReach,
  type StaffLevelName,
  LEGACY_ROLE_TO_LEVEL,
  MIN_REASON_LENGTH,
  effectiveCapabilities,
  isDataReach,
  outranks,
  requiresReason,
} from "./capabilities";
import { reportingLine } from "./access-rules";
import { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, withRoleFallback } from "./role-columns";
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
  /** Their access role, if they hold one (null for L0 and the pre-migration window). */
  roleId: string | null;
  roleName: string | null;
  /**
   * Whose owned records they see (leads, work items). `staffIds`/`teamIds` are
   * filled only for "team": themselves, everyone below them in the reporting
   * line, and the members of every team they are on or lead.
   */
  reach: ReachRef;
  /** True while this request is running as someone else. */
  impersonating: { userId: string; label: string } | null;
  ip: string | null;
  userAgent: string | null;
  /** The request's x-request-id (or one minted for it), stamped on audit rows. */
  requestId?: string | null;
};

export { MIN_REASON_LENGTH };

export type ReachRef = { mode: DataReach; staffIds: string[]; teamIds: string[] };

/** Every record. Also the reach of the cron actors: "team"/"own" would match no rows for an `env:` id. */
export const REACH_ALL: ReachRef = { mode: "all", staffIds: [], teamIds: [] };

/**
 * Expand a "team" reach into the ids the filters need. Cheap: the staff table
 * is a few dozen rows, and only people on team reach pay for it.
 *
 * The same tree as `loadHierarchy`, leavers included: offboarding hands none of
 * their open leads or work on, so their manager has to keep seeing it.
 */
async function resolveReach(staffId: string, mode: DataReach): Promise<ReachRef> {
  if (mode !== "team") return { mode, staffIds: [staffId], teamIds: [] };
  const [nodes, memberships, led] = await Promise.all([
    prisma.staffMember.findMany({ select: { id: true, reportsToId: true } }),
    prisma.teamMember.findMany({ where: { staffId, leftAt: null }, select: { teamId: true } }),
    prisma.team.findMany({ where: { leadId: staffId }, select: { id: true } }),
  ]);
  const teamIds = [...new Set([...memberships.map((m) => m.teamId), ...led.map((t) => t.id)])];
  const mates = teamIds.length
    ? await prisma.teamMember.findMany({ where: { teamId: { in: teamIds }, leftAt: null }, select: { staffId: true } })
    : [];
  const line = reportingLine(nodes.map((n) => ({ staffId: n.id, reportsToId: n.reportsToId })), staffId);
  return { mode, staffIds: [...new Set([staffId, ...line, ...mates.map((m) => m.staffId)])], teamIds };
}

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

/** A forwarded request id is kept only when it looks like one. */
const REQUEST_ID = /^[\w.:-]{1,128}$/;

async function requestMeta(): Promise<{ ip: string | null; userAgent: string | null; requestId: string | null }> {
  try {
    const h = await headers();
    // Not the first X-Forwarded-For entry: the client writes that one, and this
    // is the address stamped on every audit and reveal row.
    const ip = clientIp(h);
    // The proxy's id when it sent one, so an audit row joins up with the
    // access log line; otherwise one minted here. getStaffContext is cached per
    // request, so every row a request writes carries the same id.
    const forwarded = h.get("x-request-id")?.trim() ?? "";
    const requestId = REQUEST_ID.test(forwarded) ? forwarded : crypto.randomUUID();
    return { ip: ip === "unknown" ? null : ip, userAgent: h.get("user-agent"), requestId };
  } catch {
    // headers() throws outside a request scope (e.g. in a unit test).
    return { ip: null, userAgent: null, requestId: null };
  }
}

/**
 * An AccessLog "denied" row for a signed-in staff member who was refused.
 *
 * Fire-and-forget through a dynamic import: audit.ts imports this module, and a
 * refusal must stay a 404 even when logging fails. Signed-out requests are not
 * logged: the proxy sends them to sign in, and a row per anonymous probe would
 * let anyone grow the table.
 */
function logDenied(ctx: StaffContext, capability: Capability, why: "missing-capability" | "out-of-scope"): void {
  void import("./audit")
    .then(({ recordAccess }) =>
      recordAccess({
        kind: "denied",
        outcome: "failed",
        userId: ctx.userId.startsWith("env:") ? null : ctx.userId,
        email: ctx.email,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        meta: { capability, why, username: ctx.username },
      }),
    )
    .catch(() => {});
}

/** Presence for People "Last seen". Throttled in `touchLastSeen`; never awaited. */
function markSeen(staffId: string): void {
  void import("./staff").then(({ touchLastSeen }) => touchLastSeen(staffId)).catch(() => {});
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
          dataReach?: string | null;
          role?: { id: string; name: string; capabilities: string[] } | null;
          grants: Array<{ capability: string; expiresAt: Date | null; effect?: string | null }>;
          scopes: ScopeRow[];
        } | null;
      }
    | null = null;
  let staffTablesReady = true;
  let rolesReady = true;

  try {
    // Roles and allow/deny came with phase17; before it runs, the same read
    // without them (role-columns.ts), so the console keeps working.
    const read = await withRoleFallback((withRoles) =>
      prisma.user.findFirst({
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
              ...(withRoles ? ROLE_SELECT : {}),
              grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
              scopes: { select: { kind: true, refId: true, startedAt: true, endedAt: true } },
            },
          },
        },
      }),
    );
    user = read.result as typeof user;
    rolesReady = read.rolesReady;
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
      roleId: null,
      roleName: null,
      reach: REACH_ALL,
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
    // With a User row behind the env owner, sign-in now opens a Session row and
    // the cookie carries its sid (admin-auth.ts), which the check above holds to
    // that row, so logout and "sign out everywhere" end it.
    // ponytail: a cookie with no sid is still admitted. Older sign-ins carry
    // none (they expire within 14 days), and so does the one the e2e harness
    // signs for itself (e2e/admin-auth.setup.ts). Refusing them goes with this
    // whole branch once scripts/staff/migrate-admin-users.ts --write has run.
    return {
      staffId: `env:${session.username}`,
      userId: user?.id ?? `env:${session.username}`,
      username: session.username,
      email: user?.email ?? session.email ?? null,
      level: "owner",
      capabilities: effectiveCapabilities("owner"),
      scopes: [],
      roleId: null,
      roleName: null,
      reach: REACH_ALL,
      impersonating,
      ...meta,
    };
  }

  if (staff.status !== "active") return null;

  markSeen(staff.id);
  const level = staff.level as StaffLevelName;
  // L0 sees every record. Everyone else: their stored reach, "all" before the
  // migration (what they had), and "all" for a value this build does not know.
  const reachMode: DataReach = level === "owner" || !rolesReady || !isDataReach(staff.dataReach) ? "all" : staff.dataReach;
  return {
    staffId: staff.id,
    userId: user.id,
    username: user.username,
    email: user.email,
    level,
    capabilities: effectiveCapabilities(level, staff.grants, new Date(), roleOf(staff, rolesReady)),
    scopes: staff.scopes,
    roleId: rolesReady ? (staff.role?.id ?? null) : null,
    roleName: rolesReady ? (staff.role?.name ?? null) : null,
    reach: await resolveReach(staff.id, reachMode),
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
  if (!ctx) {
    // Signed out for being idle (yesterday's tab, a bookmark): back to sign-in,
    // not a 404 that reads as "this page is gone".
    if (await adminSessionIsIdle()) redirect("/admin/login/?reason=idle");
    notFound();
  }
  if (!ctx.capabilities.has(capability)) {
    logDenied(ctx, capability, "missing-capability");
    notFound();
  }
  if (options.target !== undefined && !isWithinScope(ctx.scopes, options.target)) {
    logDenied(ctx, capability, "out-of-scope");
    notFound();
  }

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
  if (!ctx.capabilities.has(capability)) {
    logDenied(ctx, capability, "missing-capability");
    return deny();
  }
  if (options.target !== undefined && !isWithinScope(ctx.scopes, options.target)) {
    logDenied(ctx, capability, "out-of-scope");
    return deny();
  }

  // The same bar as requireConfirmed: "x" is not a reason.
  if (!options.reading && requiresReason(capability) && (options.reason?.trim().length ?? 0) < MIN_REASON_LENGTH) {
    return new Response(JSON.stringify({ error: `Write a reason of at least ${MIN_REASON_LENGTH} characters.` }), {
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
  // Capability first: someone without it gets the 404, not a "write a reason"
  // message that confirms the action exists.
  const ctx = await requireCapability(capability, { target });
  if ((reason?.trim() ?? "").length < MIN_REASON_LENGTH) {
    throw new AccessDeniedError(capability, "no-reason");
  }
  return ctx;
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
  // L1 sees contacts by level until pii.reveal is in the Senior Admin role (owner decision pending).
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

export { isMissingTableError, isMissingColumnError } from "@/lib/db-errors";
import { isMissingTableError, isMissingColumnError } from "@/lib/db-errors";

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
 * to published only with the capability for it. A row that is ALREADY live is
 * the same thing from the other side: editing or deleting it changes the public
 * site just as publishing does, so pass `existingStatus` and that needs the
 * capability too.
 *
 * 403 rather than the usual 404 here, deliberately. The 404 convention exists
 * so nobody learns a route exists; this caller already holds `content.edit` and
 * has reached the route, so there is nothing left to conceal and a clear
 * message is worth more than the pretence.
 */
export function refusePublishWithoutRights(
  ctx: StaffContext,
  status: string | null | undefined,
  existingStatus?: string | null,
): Response | null {
  const live = existingStatus === "published";
  if (status !== "published" && !live) return null;
  if (ctx.capabilities.has("content.publish")) return null;
  return new Response(
    JSON.stringify({
      error: live
        ? 'This is live on the site, so changing or deleting it needs the "Publish content" capability. Ask a lead to make the change.'
        : 'Publishing needs the "Publish content" capability. Save this as a draft, or ask a lead to publish it.',
    }),
    { status: 403, headers: { "content-type": "application/json", "cache-control": "no-store" } },
  );
}
