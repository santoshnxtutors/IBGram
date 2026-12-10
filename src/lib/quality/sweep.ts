import "server-only";

import { REACH_ALL, type StaffContext } from "@/app/admin/_lib/access";
import { recomputeQuality } from "@/app/admin/_lib/quality";
import { columnReady, tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";

/**
 * Keeping `TutorQuality` filled in, a batch at a time.
 *
 * Before this, `recomputeQuality` had no caller anywhere: the board read a
 * table nothing wrote. Three writers now: a verification decision (one tutor,
 * right after the commit), the "Recompute all" button on /admin/quality, and
 * this sweep, which the automation tick runs every 5 minutes.
 *
 * Order: tutors never scored first, then the stalest score older than a day
 * (or older than the last "Recompute all", whichever is later). Each tutor is
 * its own transaction and audit row, so one bad row costs one tutor.
 */

/** The cron's actor. `env:` ids store a null actor on the audit row. */
export const QUALITY_SWEEPER: StaffContext = {
  staffId: "env:quality-sweep",
  userId: "env:quality-sweep",
  username: "quality-sweep",
  email: null,
  level: "viewer",
  capabilities: new Set(),
  scopes: [],
  roleId: null,
  roleName: null,
  reach: REACH_ALL,
  impersonating: null,
  ip: null,
  userAgent: null,
};

/** Tutors per tick. At 5-minute ticks that is 5,760 a day, well above the tutor count. */
export const QUALITY_SWEEP_BATCH = 20;

/** A score older than this is recomputed by the sweep. */
export const QUALITY_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** SiteSetting key: scores computed before this instant are due, whatever their age. */
export const RECOMPUTE_BEFORE_KEY = "quality.recompute_before";

/** A tutor whose recompute threw is left out for this long, so it cannot hold the front of the queue. */
const FAILURE_BACKOFF_MS = 6 * 60 * 60 * 1000;

/**
 * ponytail: per process, lost on restart — a restart only means a failing
 * tutor is tried once more. Move it to a column if ticks run on several
 * processes and the retries ever show up in the logs.
 */
const backoff = new Map<string, number>();

/** When a score stops being fresh: a day ago, or the last "Recompute all" if that is later. */
export function staleBefore(now: Date, recomputeBefore: Date | null): Date {
  const dayAgo = new Date(now.getTime() - QUALITY_STALE_AFTER_MS);
  return recomputeBefore && recomputeBefore > dayAgo ? recomputeBefore : dayAgo;
}

/** The "Recompute all" watermark, or null when it was never pressed or the row is unreadable. */
export async function readRecomputeBefore(): Promise<Date | null> {
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key: RECOMPUTE_BEFORE_KEY }, select: { value: true } });
    const at = (row?.value as { at?: unknown } | null | undefined)?.at;
    if (typeof at !== "string") return null;
    const parsed = new Date(at);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  } catch (error) {
    if (isMissingTableError(error) || isMissingColumnError(error)) return null;
    throw error;
  }
}

/**
 * Is the table there with every column the write names? Asked first, because
 * `recomputeQuality` swallows a missing-schema write and returns the score
 * anyway: without this the sweep would recompute the same tutors every tick,
 * storing nothing.
 */
async function qualityTableReady(): Promise<boolean> {
  return (await tableReady("TutorQuality")) && (await columnReady("TutorQuality", "teachingScore"));
}

/** Who is due, never-scored first. Bounded by `take`. */
export async function dueTutors(now: Date, take: number): Promise<Array<{ id: string }>> {
  const cutoff = staleBefore(now, await readRecomputeBefore());
  const skip = [...backoff].filter(([, until]) => until > now.getTime()).map(([id]) => id);
  const notSkipped = skip.length > 0 ? { id: { notIn: skip } } : {};

  const never = await prisma.tutor.findMany({
    where: { deletedAt: null, quality: { is: null }, ...notSkipped },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take,
  });
  if (never.length >= take) return never;
  const stale = await prisma.tutor.findMany({
    where: { deletedAt: null, quality: { is: { computedAt: { lt: cutoff } } }, ...notSkipped },
    select: { id: true },
    orderBy: { quality: { computedAt: "asc" } },
    take: take - never.length,
  });
  return [...never, ...stale];
}

/** How many live tutors are due now, for the board's "waiting for the sweep" count. */
export async function countDueTutors(now: Date): Promise<number> {
  const cutoff = staleBefore(now, await readRecomputeBefore());
  return prisma.tutor.count({
    where: { deletedAt: null, OR: [{ quality: { is: null } }, { quality: { is: { computedAt: { lt: cutoff } } } }] },
  });
}

export type QualitySweepResult = {
  processed: number;
  failed: Array<{ tutorId: string; error: string }>;
  /** Set when nothing ran because the table is not migrated here. */
  skipped: string | null;
};

/**
 * Recompute one bounded batch. Idempotent (a recompute of a fresh score is
 * the same score), safe every 5 minutes, and one tutor that throws is
 * reported in `failed` without stopping the rest.
 *
 * `as` lets the "Recompute all" action run a first batch under the staff
 * member who pressed it; the cron leaves it unset.
 */
export async function sweepQualityScores(
  now: Date = new Date(),
  { take = QUALITY_SWEEP_BATCH, as = QUALITY_SWEEPER }: { take?: number; as?: StaffContext } = {},
): Promise<QualitySweepResult> {
  const result: QualitySweepResult = { processed: 0, failed: [], skipped: null };
  if (!(await qualityTableReady())) {
    result.skipped = "TutorQuality is not migrated on this database, so there is nowhere to store a score.";
    return result;
  }

  let candidates: Array<{ id: string }>;
  try {
    candidates = await dueTutors(now, Math.max(1, Math.min(Math.trunc(take), 200)));
  } catch (error) {
    if (isMissingTableError(error) || isMissingColumnError(error)) {
      result.skipped = "A table the sweep reads is not migrated on this database.";
      return result;
    }
    throw error;
  }

  for (const { id } of candidates) {
    try {
      if (await recomputeQuality(id, as)) result.processed += 1;
      backoff.delete(id);
    } catch (error) {
      backoff.set(id, now.getTime() + FAILURE_BACKOFF_MS);
      result.failed.push({ tutorId: id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
