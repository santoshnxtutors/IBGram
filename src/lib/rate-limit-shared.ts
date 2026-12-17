import "server-only";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { perKeyLimit } from "@/lib/rate-limit";

const TABLE = "RateLimitHit";

/**
 * perKeyLimit's fixed window, counted in Postgres so every Next.js process
 * (and every box) shares one budget. With NEXT_INSTANCES=N an in-memory limit
 * lets N times the attempts through.
 *
 * One statement per attempt: an upsert on the UNLOGGED "RateLimitHit" table
 * (database/migrations/phase15/151-h2-performance-rate-limit-table.sql) that
 * starts a new window when the old one has lapsed and returns the count.
 * Postgres serialises concurrent attempts on one key, so a burst cannot slip
 * past the check. The clock is the database's, so processes with drifting
 * clocks still agree on the window.
 *
 * Until that migration is applied this falls back to perKeyLimit, so the
 * limit holds per process exactly as before. `bucket` keeps call sites apart:
 * the same IP has one budget for contact and another for reviews.
 */
export function sharedLimit(bucket: string, limit: number, windowMs: number): (key: string) => Promise<boolean> {
  const fallback = perKeyLimit(limit, windowMs);
  return async (key) => {
    if (!(await tableReady(TABLE))) return fallback(key);
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      INSERT INTO "RateLimitHit" ("key", "count", "resetAt")
      VALUES (${`${bucket}:${key}`}, 1, now() + ${windowMs}::int * interval '1 millisecond')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "RateLimitHit"."resetAt" <= now() THEN 1 ELSE "RateLimitHit"."count" + 1 END,
        "resetAt" = CASE WHEN "RateLimitHit"."resetAt" <= now() THEN EXCLUDED."resetAt" ELSE "RateLimitHit"."resetAt" END
      RETURNING "count"`;
    return Number(rows[0]?.count ?? 0) > limit;
  };
}

/** A key's count in its live window, without adding to it. 0 before the migration. */
export async function sharedHits(bucket: string, key: string): Promise<number> {
  if (!(await tableReady(TABLE))) return 0;
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    SELECT "count" FROM "RateLimitHit" WHERE "key" = ${`${bucket}:${key}`} AND "resetAt" > now()`;
  return Number(rows[0]?.count ?? 0);
}

/** How long a lapsed window is kept before the sweep deletes it. */
const KEEP_LAPSED_MS = 60 * 60_000;
const SWEEP_BATCH = 5_000;

/**
 * Deletes counters whose window lapsed over an hour ago, at most SWEEP_BATCH a
 * run. Safe every 5 minutes and idempotent: a lapsed row is dead weight, since
 * the next attempt on its key starts a fresh window anyway. A no-op until the
 * table exists.
 */
export async function sweepRateLimits(now: Date): Promise<{ deleted: number }> {
  if (!(await tableReady(TABLE))) return { deleted: 0 };
  const before = new Date(now.getTime() - KEEP_LAPSED_MS);
  const deleted = await prisma.$executeRaw`
    DELETE FROM "RateLimitHit"
     WHERE "key" IN (SELECT "key" FROM "RateLimitHit" WHERE "resetAt" < ${before} LIMIT ${SWEEP_BATCH})`;
  return { deleted };
}
