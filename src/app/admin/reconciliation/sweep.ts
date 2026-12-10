import { prisma } from "@/lib/db";
import { razorpayKeys } from "@/lib/integrations/runtime";
import type { SettlementLine } from "@/lib/money/reconcile";
import { resolvePeriod, settlementLineFromRecon, type RazorpayReconItem } from "@/lib/money/settlement-import";
import { razorpay } from "@/lib/razorpay";

import { REACH_ALL, type StaffContext } from "../_lib/access";
import type { Capability } from "../_lib/capabilities";
import { runReconciliation, SETTLEMENT_LAG_DAYS } from "./run-reconciliation";

/**
 * The daily settlement pull, run from the automation tick.
 *
 * `/api/money/reconcile` could pull the gateway's report, but only when an
 * outside scheduler called it, and nothing did: the mismatch queue was only as
 * fresh as the last CSV somebody uploaded. This runs the same pull once per
 * India day, from the tick that already runs every five minutes.
 *
 * It pulls last month and this month to date. Payments paid from three days
 * into last month (`paidFrom`) are compared, so every one of them had time to
 * settle inside what was pulled; a payment that settled before the pull began
 * is never reported as unsettled. The days before `paidFrom` were covered by
 * last month's runs.
 *
 * Once a day, held by a `SiteSetting` row: the first sweep of the day claims
 * it, and a claim that never finished (a crash, a gateway error) can be taken
 * again an hour later. The import underneath is idempotent, so a repeat costs
 * gateway calls, never duplicate queue rows.
 */

export const RECONCILE_SWEEP_KEY = "money.reconcile.daily";

const PAGE_SIZE = 100;
/** Per month pulled. Far past current volume; bounds a loop around the network. */
const MAX_PAGES = 50;
/** One gateway call, at most. `razorpay()` sets no timeout of its own. */
const CALL_TIMEOUT_MS = 20_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** India has no daylight saving, so the offset is fixed. */
const IST_OFFSET_MS = 330 * 60_000;

/** A scheduled run is nobody: `env:` keeps `mutateAs` from inventing an actor. */
const SWEEPER: StaffContext = {
  staffId: "env:money-reconcile-sweep",
  userId: "env:money-reconcile-sweep",
  username: "money-reconcile-sweep",
  email: null,
  level: "viewer",
  capabilities: new Set<Capability>(),
  scopes: [],
  roleId: null,
  roleName: null,
  reach: REACH_ALL,
  impersonating: null,
  ip: null,
  userAgent: null,
};

export type ReconcileSweep =
  | { ran: false; note: string }
  | { ran: true; fetched: number; lines: number; mismatches: number; created: number; summary: string };

/** Midnight at the start of `now`'s India day, as a UTC instant. */
function indiaDayStart(now: Date): Date {
  const local = now.getTime() + IST_OFFSET_MS;
  return new Date(local - (local % DAY_MS) - IST_OFFSET_MS);
}

/** Midnight on the 1st of an India month, as a UTC instant. */
function indiaMonthStart(year: number, month: number): Date {
  return new Date(Date.UTC(year, month - 1, 1) - IST_OFFSET_MS);
}

function withTimeout<T>(work: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} took over ${CALL_TIMEOUT_MS / 1000}s`)), CALL_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * True when this sweep owns today's run.
 *
 * Claimable when the row was last written before today began, or when it holds
 * an unfinished claim (`ok: false`) more than an hour old.
 */
async function claimDay(now: Date): Promise<boolean> {
  const value = { ok: false, at: now.toISOString() };
  const row = await prisma.siteSetting.findUnique({ where: { key: RECONCILE_SWEEP_KEY }, select: { id: true } });
  if (!row) {
    try {
      await prisma.siteSetting.create({ data: { key: RECONCILE_SWEEP_KEY, value, isPublic: false } });
      return true;
    } catch (caught) {
      // Another sweep created it a moment ago and holds today's run.
      if ((caught as { code?: string }).code === "P2002") return false;
      throw caught;
    }
  }
  const moved = await prisma.siteSetting.updateMany({
    where: {
      key: RECONCILE_SWEEP_KEY,
      OR: [
        { updatedAt: { lt: indiaDayStart(now) } },
        { value: { path: ["ok"], equals: false }, updatedAt: { lt: new Date(now.getTime() - HOUR_MS) } },
      ],
    },
    data: { value },
  });
  return moved.count > 0;
}

async function pullMonth(period: { year: number; month: number }): Promise<{ lines: SettlementLine[]; skipped: number; fetched: number }> {
  const lines: SettlementLine[] = [];
  let skipped = 0;
  let fetched = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const search = new URLSearchParams({
      year: String(period.year),
      month: String(period.month),
      count: String(PAGE_SIZE),
      skip: String(page * PAGE_SIZE),
    });
    const batch = await withTimeout(
      razorpay<{ items?: RazorpayReconItem[] }>(`/settlements/recon/combined?${search.toString()}`),
      "The settlement report",
    );
    const items = batch.items ?? [];
    fetched += items.length;
    for (const item of items) {
      const line = settlementLineFromRecon(item);
      if (line) lines.push(line);
      else skipped += 1;
    }
    if (items.length < PAGE_SIZE) break;
  }
  return { lines, skipped, fetched };
}

/** Run today's reconciliation if it has not run. Never throws. */
export async function sweepReconciliation(now: Date): Promise<ReconcileSweep> {
  try {
    // Before the claim, so keys added mid-day are used on the next sweep.
    if (!(await razorpayKeys())) {
      return { ran: false, note: "Razorpay credentials are not set, so there is no settlement report to pull." };
    }
    if (!(await claimDay(now))) return { ran: false, note: "Today's reconciliation has already run." };

    const current = resolvePeriod(null, null, null, now);
    if ("error" in current) return { ran: false, note: current.error };
    const previous = current.month === 1 ? { year: current.year - 1, month: 12 } : { year: current.year, month: current.month - 1 };

    const pulls = [await pullMonth(previous), await pullMonth(current)];
    const lines = pulls.flatMap((pull) => pull.lines);
    const run = await runReconciliation({
      lines,
      ctx: SWEEPER,
      ignored: pulls.reduce((sum, pull) => sum + pull.skipped, 0),
      now,
      paidFrom: new Date(indiaMonthStart(previous.year, previous.month).getTime() + SETTLEMENT_LAG_DAYS * DAY_MS),
    });

    await prisma.siteSetting.update({
      where: { key: RECONCILE_SWEEP_KEY },
      data: { value: { ok: true, at: now.toISOString(), summary: run.summary, created: run.created } },
    });
    return {
      ran: true,
      fetched: pulls.reduce((sum, pull) => sum + pull.fetched, 0),
      lines: run.lines,
      mismatches: run.mismatches,
      created: run.created,
      summary: run.summary,
    };
  } catch (caught) {
    // The claim stays unfinished, so a sweep an hour from now tries again.
    const note = caught instanceof Error ? caught.message : "unknown error";
    console.error(`[money] the daily reconciliation failed: ${note}`);
    return { ran: false, note: `The daily reconciliation failed: ${note}` };
  }
}
