import "server-only";

import { prisma } from "@/lib/db";
import { getStaffContext, type StaffContext } from "./access";
import { MIN_REASON_LENGTH } from "./capabilities";

/**
 * The audit spine.
 *
 * Before this, exactly one place in the Next app wrote an AuditLog row
 * (account deletion), so /admin/audit-logs rendered a near-empty table while
 * roughly sixty mutating pages left no trace at all.
 *
 * `mutate()` is now the only sanctioned way to change data from the admin. It
 * writes the audit row **inside the same transaction as the change**, so an
 * unlogged mutation is impossible rather than merely discouraged: if the audit
 * insert fails, the whole transaction rolls back and the change never happened.
 */

export type MutateInput<T> = {
  /** Dotted verb, e.g. "tutor.verify", "payment.refund", "page.publish". */
  action: string;
  entityType: string;
  /**
   * A function when `run` creates the row, since its id does not exist yet.
   * Without an id the entry never appears in any record's audit trail.
   */
  entityId?: string | ((result: T) => string | null);
  /** Required for destructive or privileged actions; recorded verbatim. */
  reason?: string;
  /**
   * A delete or other change that cannot be put back. Refused without a reason
   * of at least MIN_REASON_LENGTH characters, before anything runs.
   */
  destructive?: boolean;
  /** State before the change, for the diff shown in the audit trail. */
  before?: unknown;
  /** Explicit after-state. Omit to use whatever `run` returns. */
  after?: unknown;
  /** Extra context worth keeping (row counts, filters, gateway ids). */
  metadata?: Record<string, unknown>;
  run: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>;
  /**
   * Prisma transaction budget, for the handful of mutations that genuinely
   * need longer than the 5s/2s defaults.
   *
   * Exposed because routing a call through `mutate()` must not quietly shorten
   * a budget its author had chosen on purpose: `PATCH /admin/api/tutors/[id]`
   * ran with 20s/20s (it rewrites location rows and re-reads the profile), and
   * inheriting 5s would have turned a slow-but-fine request into a P2028 under
   * load. Leave it unset everywhere else.
   */
  transaction?: { timeout?: number; maxWait?: number; isolationLevel?: never };
};

/** Values Prisma's Json column cannot hold, stripped rather than thrown on. */
function toJson(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, inner) => {
        if (typeof inner === "bigint") return inner.toString();
        if (inner instanceof Date) return inner.toISOString();
        // A Prisma Decimal serialises through its own toJSON; anything else
        // non-plain becomes a string so one odd field cannot abort the audit.
        if (typeof inner === "function") return undefined;
        return inner;
      }),
    );
  } catch {
    return { unserialisable: true };
  }
}

/**
 * Only the fields that actually changed, so the audit trail reads as a diff
 * rather than two large blobs the reviewer has to compare by eye.
 */
export function diffOf(
  before: unknown,
  after: unknown,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

  if (!isPlain(before) || !isPlain(after)) return null;

  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    changedBefore[key] = a;
    changedAfter[key] = b;
  }
  if (Object.keys(changedAfter).length === 0 && Object.keys(changedBefore).length === 0) return null;
  return { before: changedBefore, after: changedAfter };
}

export class AuditRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditRequiredError";
  }
}

/**
 * Run a mutation and record it, atomically.
 *
 * @throws AuditRequiredError when there is no signed-in staff member — an
 * anonymous mutation is a bug, not something to log as "unknown actor".
 */
export async function mutate<T>(input: MutateInput<T>): Promise<T> {
  const ctx = await getStaffContext();
  if (!ctx) {
    throw new AuditRequiredError(
      `Refusing to run "${input.action}": no staff context, so the change could not be attributed.`,
    );
  }
  return mutateAs(ctx, input);
}

/**
 * The same, with an explicit actor. Used by flows that have already resolved
 * the context (API routes that called requireCapabilityForApi), so the session
 * is not looked up twice.
 */
export async function mutateAs<T>(ctx: StaffContext, input: MutateInput<T>): Promise<T> {
  refuseUnexplained(input);

  return prisma.$transaction(async (tx) => {
    const result = await input.run(tx);
    await writeAuditRow(tx, ctx, {
      ...input,
      entityId: typeof input.entityId === "function" ? input.entityId(result) : input.entityId,
      after: input.after !== undefined ? input.after : result,
    });
    return result;
  }, input.transaction);
}

type AuditTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type AuditRowInput = Omit<MutateInput<unknown>, "run" | "transaction" | "entityId"> & { entityId?: string | null };

function refuseUnexplained(input: { action: string; reason?: string; destructive?: boolean }): void {
  if (input.destructive && (input.reason?.trim().length ?? 0) < MIN_REASON_LENGTH) {
    throw new AuditRequiredError(
      `Refusing to run "${input.action}": it cannot be undone, so it needs a reason of at least ${MIN_REASON_LENGTH} characters.`,
    );
  }
}

/**
 * The row `mutateAs` writes, for a caller that has to own its transaction
 * (account deletion cleans up files after commit). Pass the transaction the
 * change runs in, so the row commits or rolls back with it. Same rule: a
 * destructive action without a reason throws.
 */
export async function writeAuditRow(tx: AuditTx, ctx: StaffContext, input: AuditRowInput): Promise<void> {
  refuseUnexplained(input);
  const diff = diffOf(input.before, input.after);
  await tx.auditLog.create({
    data: {
      // `env:` ids belong to the cutover owner who has no User row yet;
      // storing one would violate the foreign key.
      actorId: ctx.userId.startsWith("env:") ? null : ctx.userId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      beforeJson: (diff ? toJson(diff.before) : toJson(input.before)) as never,
      afterJson: (diff ? toJson(diff.after) : toJson(input.after)) as never,
      metadata: toJson({
        ...(input.metadata ?? {}),
        reason: input.reason?.trim() || null,
        actorUsername: ctx.username,
        actorLevel: ctx.level,
        ...(ctx.impersonating ? { impersonatedUserId: ctx.impersonating.userId } : {}),
      }) as never,
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId ?? null,
    },
  });
}

/**
 * The typed reason a DELETE carries in its JSON body, or the 422 to answer
 * without one. Call it after the capability gate, so someone who may not
 * delete gets the 404 rather than a prompt that confirms the route exists.
 */
export async function requireReason(request: Request): Promise<string | Response> {
  const body = (await request.json().catch(() => null)) as { reason?: unknown } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (reason.length >= MIN_REASON_LENGTH) return reason;
  return Response.json(
    { error: `Write a reason of at least ${MIN_REASON_LENGTH} characters. A delete cannot be undone, so the reason goes on the audit trail.` },
    { status: 422, headers: { "cache-control": "no-store" } },
  );
}

/** A page view inside /admin. Never blocks the response. */
export async function recordActivity(input: {
  path: string;
  entityType?: string;
  entityId?: string;
  durationMs?: number;
}): Promise<void> {
  const ctx = await getStaffContext();
  if (!ctx) return;
  try {
    await prisma.activityLog.create({
      data: {
        staffId: ctx.staffId.startsWith("env:") ? null : ctx.staffId,
        userId: ctx.userId.startsWith("env:") ? null : ctx.userId,
        path: input.path,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        durationMs: input.durationMs ?? null,
      },
    });
  } catch {
    // Telemetry must never break a page render.
  }
}

/**
 * Sign-in, sign-out, lockout, impersonation, and refusals.
 *
 * Returns whether the row was actually written. A sign-in must not fail
 * because its log did, so this still swallows the error — but a caller that
 * TELLS somebody the read was recorded has to be able to tell the difference,
 * and a `void` return made the claim unfalsifiable.
 */
export async function recordAccess(input: {
  kind:
    | "login"
    | "logout"
    | "lockout"
    | "impersonate.start"
    | "impersonate.end"
    /** One dashboard request served while viewing as someone; "failed" = a write refused. */
    | "impersonate.request"
    | "denied"
    /** A staff member read a conversation they are not a visible party to. */
    | "thread.read";
  outcome: "ok" | "failed";
  userId?: string | null;
  email?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  meta?: Record<string, unknown>;
}): Promise<boolean> {
  try {
    await prisma.accessLog.create({
      data: {
        userId: input.userId ?? null,
        email: input.email ?? null,
        kind: input.kind,
        outcome: input.outcome,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        meta: toJson(input.meta) as never,
      },
    });
    return true;
  } catch {
    // A logging failure must not block a sign-in or a sign-out.
    return false;
  }
}

/** Reveals are capped per person per day so a bulk scrape is not possible. */
export const REVEAL_DAILY_CAP = 50;

export class RevealCapError extends Error {
  constructor(readonly cap: number) {
    super(`Daily reveal limit of ${cap} reached. Ask an owner if you need more.`);
    this.name = "RevealCapError";
  }
}

/**
 * Record an unmasking. Throws once the daily cap is hit, so the cap is enforced
 * at the only place a reveal can legitimately happen.
 */
export async function recordReveal(input: {
  subjectType: string;
  subjectId: string;
  field: string;
  reason: string;
}): Promise<void> {
  const ctx = await getStaffContext();
  if (!ctx) throw new AuditRequiredError("Refusing to reveal: no staff context.");

  const reason = input.reason?.trim();
  if (!reason || reason.length < 8) {
    throw new AuditRequiredError("A reveal needs a written reason of at least 8 characters.");
  }

  // The cutover owner's `env:` id is stored as-is rather than dropped to null.
  // RevealLog.staffId carries no foreign key, so this is safe — and the
  // alternative was worse: skipping the write meant the one account that holds
  // every capability during the cutover could read unlimited PII, uncapped and
  // unlogged, which is the exact opposite of what this function is for.
  const staffId = ctx.staffId;

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  // Count and insert under one per-person lock. Checked apart, parallel reveals
  // near the cap all read "49 used" and every one of them goes through.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`reveal:${staffId}`}))`;
    const used = await tx.revealLog.count({ where: { staffId, createdAt: { gte: since } } });
    if (used >= REVEAL_DAILY_CAP) throw new RevealCapError(REVEAL_DAILY_CAP);

    await tx.revealLog.create({
      data: {
        staffId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        field: input.field,
        reason,
        ipAddress: ctx.ip,
      },
    });
  });
}

/** How many reveals this person has left today. */
export async function revealsRemaining(): Promise<number> {
  const ctx = await getStaffContext();
  if (!ctx) return 0;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const used = await prisma.revealLog.count({
    where: { staffId: ctx.staffId, createdAt: { gte: since } },
  });
  return Math.max(0, REVEAL_DAILY_CAP - used);
}

/** Every CSV that leaves the building. */
export async function recordExport(input: {
  surface: string;
  rowCount: number;
  containsPii?: boolean;
  filters?: Record<string, unknown>;
  approvedById?: string | null;
}): Promise<void> {
  const ctx = await getStaffContext();
  if (!ctx) throw new AuditRequiredError("Refusing to export: no staff context.");

  /**
   * The cutover owner's `env:` id is stored as-is, exactly as `recordReveal`
   * does twenty lines up and for the same reason.
   *
   * This previously read:
   *
   *     const staffId = ctx.staffId.startsWith("env:") ? null : ctx.staffId;
   *     if (!staffId) return;
   *
   * — which meant that the one account holding **every** capability during the
   * cutover could download any CSV on any surface, of any size, containing any
   * amount of personal data, and **no `ExportLog` row was written at all**. Not
   * an anonymous row: no row. The export board showed nothing, the per-person
   * 360° view showed nothing, and "who took this data out of the building" had
   * no answer for the single most privileged login on the system.
   *
   * The null-then-return shape was copied from `recordAudit` and
   * `recordActivity`, where it is correct — `AuditLog.actorId` and
   * `ActivityLog.staffId` are real foreign keys to rows the cutover owner does
   * not have, so writing the id would violate the constraint. `ExportLog.staffId`
   * is a bare `String` with an index and no relation (schema.prisma:2050), so
   * there is no constraint to violate and nothing was being protected. The
   * guard was pure loss.
   */
  const staffId = ctx.staffId;

  await prisma.exportLog.create({
    data: {
      staffId,
      surface: input.surface,
      rowCount: input.rowCount,
      containsPii: input.containsPii ?? false,
      filters: toJson(input.filters) as never,
      approvedById: input.approvedById ?? null,
      approvedAt: input.approvedById ? new Date() : null,
    },
  });
}

/** Exports above this size, or any export containing PII, need approval. */
export const EXPORT_APPROVAL_THRESHOLD = 500;

export function exportNeedsApproval(rowCount: number, containsPii: boolean): boolean {
  return containsPii || rowCount > EXPORT_APPROVAL_THRESHOLD;
}
