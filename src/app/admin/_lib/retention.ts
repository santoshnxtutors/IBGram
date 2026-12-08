import "server-only";

import { prisma } from "@/lib/db";
import { RETENTION_POLICY, retentionCutoff, type RetentionKey } from "@/lib/admin/retention";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Client = typeof prisma | Tx;

/** EventLog types whose rows are read as state. Add to this before reading another type back. */
export const EVENT_TYPES_KEPT = ["homework.", "message."] as const;

type Ids = Array<{ id: string }>;

/**
 * One counter, one deleter and one chunked pair per category, all over the
 * SAME `where`. The chunked pair re-applies `where` on the delete, so a row
 * that changed between the select and the delete (a session that was
 * refreshed) is not taken.
 */
function operations(db: Client, key: RetentionKey, cutoff: Date) {
  const chunk = (take: number) => ({ select: { id: true }, take });
  const of = (ids: Ids) => ({ in: ids.map((row) => row.id) });

  switch (key) {
    case "activityLog": {
      const where = { createdAt: { lt: cutoff } };
      return {
        count: () => db.activityLog.count({ where }),
        purge: () => db.activityLog.deleteMany({ where }),
        ids: (take: number) => db.activityLog.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.activityLog.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "loginAttempts": {
      const where = { createdAt: { lt: cutoff } };
      return {
        count: () => db.loginAttempt.count({ where }),
        purge: () => db.loginAttempt.deleteMany({ where }),
        ids: (take: number) => db.loginAttempt.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.loginAttempt.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "automationRuns": {
      const where = { startedAt: { lt: cutoff } };
      return {
        count: () => db.automationRun.count({ where }),
        purge: () => db.automationRun.deleteMany({ where }),
        ids: (take: number) => db.automationRun.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.automationRun.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "accessLog": {
      const where = { createdAt: { lt: cutoff } };
      return {
        count: () => db.accessLog.count({ where }),
        purge: () => db.accessLog.deleteMany({ where }),
        ids: (take: number) => db.accessLog.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.accessLog.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "expiredSessions": {
      const where = { expiresAt: { lt: cutoff } };
      return {
        count: () => db.session.count({ where }),
        purge: () => db.session.deleteMany({ where }),
        ids: (take: number) => db.session.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.session.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "expiredRefreshTokens": {
      const where = { expiresAt: { lt: cutoff } };
      return {
        count: () => db.refreshToken.count({ where }),
        purge: () => db.refreshToken.deleteMany({ where }),
        ids: (take: number) => db.refreshToken.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.refreshToken.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "expiredResetTokens": {
      const where = { expiresAt: { lt: cutoff } };
      return {
        count: () => db.passwordResetToken.count({ where }),
        purge: () => db.passwordResetToken.deleteMany({ where }),
        ids: (take: number) => db.passwordResetToken.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.passwordResetToken.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "staleExports": {
      // Never one still waiting on a decision.
      const where = { expiresAt: { lt: cutoff }, status: { not: "pending" } };
      return {
        count: () => db.exportRequest.count({ where }),
        purge: () => db.exportRequest.deleteMany({ where }),
        ids: (take: number) => db.exportRequest.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.exportRequest.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "searchLog": {
      const where = { createdAt: { lt: cutoff } };
      return {
        count: () => db.searchLog.count({ where }),
        purge: () => db.searchLog.deleteMany({ where }),
        ids: (take: number) => db.searchLog.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.searchLog.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "eventLog": {
      // Some event types are read back as state, not history: the latest
      // homework tick decides whether a note shows as done, and a message
      // report is the safety record. Those are never aged out.
      const where = {
        createdAt: { lt: cutoff },
        NOT: EVENT_TYPES_KEPT.map((prefix) => ({ type: { startsWith: prefix } })),
      };
      return {
        count: () => db.eventLog.count({ where }),
        purge: () => db.eventLog.deleteMany({ where }),
        ids: (take: number) => db.eventLog.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.eventLog.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
    case "outboundMessages": {
      // A rule's sends are its memory: a send-once campaign reads them to
      // know it already reached an address, so only rule-less rows age out.
      const where = { createdAt: { lt: cutoff }, ruleId: null };
      return {
        count: () => db.outboundMessage.count({ where }),
        purge: () => db.outboundMessage.deleteMany({ where }),
        ids: (take: number) => db.outboundMessage.findMany({ where, ...chunk(take) }),
        purgeIds: (ids: Ids) => db.outboundMessage.deleteMany({ where: { ...where, id: of(ids) } }),
      };
    }
  }
}


export type RetentionRow = {
  key: RetentionKey;
  label: string;
  detail: string;
  keepDays: number;
  cutoff: Date;
  /** null when the table is not readable here (not migrated). */
  count: number | null;
};

/** The dry run: what the policy would remove right now. Writes nothing. */
export async function retentionDryRun(now: Date = new Date()): Promise<RetentionRow[]> {
  return Promise.all(
    RETENTION_POLICY.map(async (rule) => {
      const cutoff = retentionCutoff(rule.key, now);
      const count = await operations(prisma, rule.key, cutoff)
        .count()
        .catch(() => null);
      return { key: rule.key, label: rule.label, detail: rule.detail, keepDays: rule.keepDays, cutoff, count };
    }),
  );
}

/** Delete one category inside the caller's (audited) transaction. */
export async function purgeRetention(tx: Tx, key: RetentionKey, cutoff: Date): Promise<number> {
  const { count } = await operations(tx, key, cutoff).purge();
  return count;
}

/* -------------------------------------------------------------------------- */
/* The nightly sweep                                                          */
/* -------------------------------------------------------------------------- */

/** The hour (UTC) the sweep works in: 02:30 in India, the quietest hour on the box. */
export const RETENTION_HOUR_UTC = 21;
export const RETENTION_CHUNK = 1000;
/** Chunks per category per tick. Twelve ticks in the hour: up to 60,000 rows a category a night. */
export const RETENTION_CHUNKS_PER_TICK = 5;
/** Leave the rest of the tick its time. */
export const RETENTION_BUDGET_MS = 15_000;

export type RetentionSweepResult = {
  deleted: Partial<Record<RetentionKey, number>>;
  /** Categories that still had rows past retention when this pass stopped. */
  remaining: RetentionKey[];
  errors: string[];
  skipped?: string;
};

/**
 * Apply the retention policy, a little at a time.
 *
 * Runs only in `RETENTION_HOUR_UTC` unless forced (the console's run-now), so
 * a tick every five minutes costs nothing the rest of the day. Each category
 * deletes up to `RETENTION_CHUNKS_PER_TICK` chunks of `RETENTION_CHUNK` rows
 * by id — short statements, no long lock, no transaction held open — and the
 * whole pass stops at `RETENTION_BUDGET_MS`. A backlog drains over the hour's
 * ticks and over nights. Idempotent, and it never throws: one category's
 * failure is a line in `errors` and the others still run.
 *
 * Unaudited by design: the policy is the decision, and it is the one shown on
 * /admin/system/retention. The run itself is recorded by `recordJobRun`.
 */
export async function sweepRetention(
  now: Date = new Date(),
  options: { force?: boolean } = {},
): Promise<RetentionSweepResult> {
  const result: RetentionSweepResult = { deleted: {}, remaining: [], errors: [] };
  if (!options.force && now.getUTCHours() !== RETENTION_HOUR_UTC) {
    return { ...result, skipped: `Runs between ${RETENTION_HOUR_UTC}:00 and ${RETENTION_HOUR_UTC}:59 UTC.` };
  }

  const deadline = Date.now() + RETENTION_BUDGET_MS;

  for (const rule of RETENTION_POLICY) {
    const ops = operations(prisma, rule.key, retentionCutoff(rule.key, now));
    let deleted = 0;
    try {
      for (let pass = 0; pass < RETENTION_CHUNKS_PER_TICK; pass += 1) {
        if (Date.now() > deadline) {
          result.remaining.push(rule.key);
          break;
        }
        const ids = await ops.ids(RETENTION_CHUNK);
        if (ids.length === 0) break;
        deleted += (await ops.purgeIds(ids)).count;
        if (ids.length < RETENTION_CHUNK) break;
        if (pass === RETENTION_CHUNKS_PER_TICK - 1) result.remaining.push(rule.key);
      }
    } catch (error) {
      result.errors.push(`${rule.key}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (deleted > 0) result.deleted[rule.key] = deleted;
  }

  if (result.errors.length) console.error("[retention]", result.errors.join(" | "));
  return result;
}
