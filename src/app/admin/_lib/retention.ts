import "server-only";

import { prisma } from "@/lib/db";
import { RETENTION_POLICY, retentionCutoff, type RetentionKey } from "@/lib/admin/retention";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Client = typeof prisma | Tx;

/** One counter and one deleter per category, over the SAME `where`. */
function operations(db: Client, key: RetentionKey, cutoff: Date) {
  switch (key) {
    case "activityLog": {
      const where = { createdAt: { lt: cutoff } };
      return { count: () => db.activityLog.count({ where }), purge: () => db.activityLog.deleteMany({ where }) };
    }
    case "loginAttempts": {
      const where = { createdAt: { lt: cutoff } };
      return { count: () => db.loginAttempt.count({ where }), purge: () => db.loginAttempt.deleteMany({ where }) };
    }
    case "automationRuns": {
      const where = { startedAt: { lt: cutoff } };
      return { count: () => db.automationRun.count({ where }), purge: () => db.automationRun.deleteMany({ where }) };
    }
    case "accessLog": {
      const where = { createdAt: { lt: cutoff } };
      return { count: () => db.accessLog.count({ where }), purge: () => db.accessLog.deleteMany({ where }) };
    }
    case "expiredSessions": {
      const where = { expiresAt: { lt: cutoff } };
      return { count: () => db.session.count({ where }), purge: () => db.session.deleteMany({ where }) };
    }
    case "expiredRefreshTokens": {
      const where = { expiresAt: { lt: cutoff } };
      return { count: () => db.refreshToken.count({ where }), purge: () => db.refreshToken.deleteMany({ where }) };
    }
    case "expiredResetTokens": {
      const where = { expiresAt: { lt: cutoff } };
      return {
        count: () => db.passwordResetToken.count({ where }),
        purge: () => db.passwordResetToken.deleteMany({ where }),
      };
    }
    case "staleExports": {
      // Never one still waiting on a decision.
      const where = { expiresAt: { lt: cutoff }, status: { not: "pending" } };
      return { count: () => db.exportRequest.count({ where }), purge: () => db.exportRequest.deleteMany({ where }) };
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
