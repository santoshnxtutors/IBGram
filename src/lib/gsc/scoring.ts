/**
 * What the boards actually compute. Pure — rows in, rankings out.
 *
 * Ported from the scripts rather than reinvented: the thresholds here are the
 * ones `scripts/gsc/ctr-targets.mjs` and `scripts/gsc/problem-pages.mjs`
 * already use, so the panel and the terminal give the same answer.
 */

/** One Search Analytics row, exactly as the API returns it. */
export type SearchRow = {
  keys: string[];
  clicks: number;
  impressions: number;
  /** A fraction, not a percentage. 0.021 is 2.1%. */
  ctr: number;
  position: number;
};

export type Totals = {
  clicks: number;
  impressions: number;
  /** Fraction. */
  ctr: number;
  /** Impression-weighted, which is the only honest way to average a position. */
  position: number;
};

/**
 * Site or segment totals.
 *
 * The position is impression-weighted. A plain mean treats a page with 4
 * impressions at position 2 as equal to one with 4,000 at position 30, which
 * is how "average position" ends up reading as a number nobody can act on.
 */
export function aggregate(rows: readonly SearchRow[]): Totals {
  let clicks = 0;
  let impressions = 0;
  let weighted = 0;
  for (const row of rows) {
    clicks += row.clicks;
    impressions += row.impressions;
    weighted += row.position * row.impressions;
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? clicks / impressions : 0,
    position: impressions ? weighted / impressions : 0,
  };
}

/**
 * A plain click-through curve by position, used only to size the gap.
 *
 * Deliberately a short table and not a model: the absolute numbers vary by
 * query intent and are not worth fitting. What matters is the ORDER the board
 * puts pages in, and any monotonic curve gives the same order.
 *
 * ponytail: fixed curve, swap for per-query-type curves only if the ranking
 * it produces is ever shown to be wrong.
 */
const CTR_CURVE = [0.27, 0.15, 0.11, 0.08, 0.06, 0.05, 0.04, 0.034, 0.03, 0.026];

export function expectedCtr(position: number): number {
  if (!Number.isFinite(position) || position < 1) return CTR_CURVE[0]!;
  const index = Math.min(CTR_CURVE.length, Math.max(1, Math.round(position))) - 1;
  const base = CTR_CURVE[index] ?? CTR_CURVE[CTR_CURVE.length - 1]!;
  // Past the first page the curve is flat and small; decay slowly rather than
  // claiming a page at position 40 should be earning 2.6%.
  if (position <= CTR_CURVE.length) return base;
  return Math.max(0.002, base * (CTR_CURVE.length / position));
}

export type CtrOpportunity = {
  url: string;
  impressions: number;
  clicks: number;
  /** Fraction. */
  ctr: number;
  position: number;
  /** Clicks the curve says this position should have earned, minus actual. */
  missedClicks: number;
  /** The queries Google actually matched, biggest first. */
  queries: Array<{ query: string; impressions: number; clicks: number; position: number }>;
};

export type CtrOpportunityOptions = {
  /** Ignore pages ranking worse than this — a rewrite will not save them. */
  maxPosition?: number;
  /** Ignore pages with too little data to read. */
  minImpressions?: number;
  /** Fraction. Pages already above this are not leaking. */
  maxCtr?: number;
  /** Queries kept per page, for the writer rewriting the title. */
  queriesPerPage?: number;
};

/**
 * Pages that already rank and still earn nothing.
 *
 * Gate thresholds are `ctr-targets.mjs`'s (position ≤ 15, ≥ 25 impressions,
 * CTR < 2%). The RANKING is by missed clicks rather than by raw impressions,
 * which is the one thing the script got wrong: sorted by impressions, a page
 * at position 14 with 300 impressions outranks one at position 3 with 200,
 * even though the second is leaving four times as many clicks on the table.
 */
export function ctrOpportunities(
  pageTotals: readonly SearchRow[],
  pageQueries: readonly SearchRow[],
  options: CtrOpportunityOptions = {},
): CtrOpportunity[] {
  const maxPosition = options.maxPosition ?? 15;
  const minImpressions = options.minImpressions ?? 25;
  const maxCtr = options.maxCtr ?? 0.02;
  const queriesPerPage = options.queriesPerPage ?? 8;

  const byPage = new Map<string, CtrOpportunity["queries"]>();
  for (const row of pageQueries) {
    const url = row.keys[0];
    const query = row.keys[1];
    if (!url || !query) continue;
    const list = byPage.get(url) ?? [];
    list.push({ query, impressions: row.impressions, clicks: row.clicks, position: row.position });
    byPage.set(url, list);
  }

  const out: CtrOpportunity[] = [];
  for (const row of pageTotals) {
    const url = row.keys[0];
    if (!url) continue;
    if (row.position > maxPosition) continue;
    if (row.impressions < minImpressions) continue;
    if (row.ctr > maxCtr) continue;

    const missedClicks = Math.max(
      0,
      row.impressions * expectedCtr(row.position) - row.clicks,
    );
    out.push({
      url,
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.ctr,
      position: row.position,
      missedClicks,
      queries: (byPage.get(url) ?? [])
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, queriesPerPage),
    });
  }
  return out.sort((a, b) => b.missedClicks - a.missedClicks);
}

export type Movement = {
  key: string;
  impressions: number;
  previousImpressions: number;
  clicks: number;
  previousClicks: number;
  position: number | null;
  previousPosition: number | null;
  /**
   * Places gained. POSITIVE means it moved up the page, because a Search
   * Console position of 3 is better than one of 9 and a delta that reads
   * backwards is a board nobody can use.
   */
  delta: number | null;
  state: "gained" | "lost" | "new" | "dropped" | "flat";
};

export type MovementOptions = {
  /** Rows below this in BOTH windows are noise. */
  minImpressions?: number;
  /** Smaller than this is not a move, it is sampling. */
  flatBand?: number;
};

/**
 * Position change between two windows, keyed on the first dimension.
 *
 * Works for pages or for queries — the caller decides which dimension it
 * asked the API for, and this only joins on `keys[0]`.
 */
export function positionMovement(
  current: readonly SearchRow[],
  previous: readonly SearchRow[],
  options: MovementOptions = {},
): Movement[] {
  const minImpressions = options.minImpressions ?? 10;
  const flatBand = options.flatBand ?? 0.5;

  const before = new Map<string, SearchRow>();
  for (const row of previous) {
    const key = row.keys[0];
    if (key) before.set(key, row);
  }

  const out: Movement[] = [];
  const seen = new Set<string>();

  for (const row of current) {
    const key = row.keys[0];
    if (!key) continue;
    seen.add(key);
    const was = before.get(key);
    if (Math.max(row.impressions, was?.impressions ?? 0) < minImpressions) continue;

    const delta = was ? was.position - row.position : null;
    out.push({
      key,
      impressions: row.impressions,
      previousImpressions: was?.impressions ?? 0,
      clicks: row.clicks,
      previousClicks: was?.clicks ?? 0,
      position: row.position,
      previousPosition: was?.position ?? null,
      delta,
      state:
        delta === null
          ? "new"
          : delta > flatBand
            ? "gained"
            : delta < -flatBand
              ? "lost"
              : "flat",
    });
  }

  // Rows that had impressions before and none now. Without these the board
  // only ever shows good news: a page that fell out of the index entirely
  // simply vanishes from `current` and is never mentioned again.
  for (const row of previous) {
    const key = row.keys[0];
    if (!key || seen.has(key)) continue;
    if (row.impressions < minImpressions) continue;
    out.push({
      key,
      impressions: 0,
      previousImpressions: row.impressions,
      clicks: 0,
      previousClicks: row.clicks,
      position: null,
      previousPosition: row.position,
      delta: null,
      state: "dropped",
    });
  }

  return out.sort((a, b) => Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0));
}

export type Quota = {
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
  /** 0–1, for the meter. */
  fraction: number;
};

/**
 * URL Inspection is capped at 2,000 calls a day per property.
 *
 * Tracked rather than hoped for: once it is spent every inspection on every
 * board fails for the rest of the day, and a board that cannot say why reads
 * as "the site has no data".
 */
export const INSPECTION_DAILY_LIMIT = 2000;

export function quotaLedger(used: number, limit: number = INSPECTION_DAILY_LIMIT): Quota {
  const safeLimit = Math.max(0, Math.floor(limit));
  const safeUsed = Math.min(safeLimit, Math.max(0, Math.floor(used)));
  return {
    used: safeUsed,
    limit: safeLimit,
    remaining: safeLimit - safeUsed,
    exhausted: safeLimit > 0 && safeUsed >= safeLimit,
    fraction: safeLimit ? safeUsed / safeLimit : 1,
  };
}

/** How many of `wanted` calls may actually be made right now. */
export function spendableCalls(quota: Quota, wanted: number): number {
  return Math.max(0, Math.min(Math.max(0, Math.floor(wanted)), quota.remaining));
}

const BRAND = /ib\s*gram|ibgram|ib-gram/i;

/** Brand queries flatter every average; the boards split them out. */
export function isBrandQuery(query: string): boolean {
  return BRAND.test(query);
}
