import "server-only";

import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import {
  inspectUrl,
  listSitemaps,
  searchAnalytics,
  sitemapUrls,
  submitSitemap,
  type GscFailure,
  type GscResult,
  type Inspection,
  type SitemapRow,
} from "@/lib/gsc/client";
import { siteOrigin, toSitePath } from "@/lib/gsc/credentials";
import { ownerIndex, ownerOf, type OwnerIndex, type PageOwner } from "@/lib/gsc/page-owner";
import {
  pathOf,
  problemPages,
  segmentMix,
  type ProblemPage,
  type ProblemSummary,
  type Segment,
} from "@/lib/gsc/problem-pages";
import {
  DEFAULT_RANGE_DAYS,
  describeComparison,
  describeRange,
  isoDay,
  previousWindow,
  recentWindow,
  type Comparison,
  type DateRange,
  type RangeDays,
  type RangeSelection,
} from "@/lib/gsc/ranges";
import {
  aggregate,
  ctrOpportunities,
  isBrandQuery,
  positionMovement,
  quotaLedger,
  spendableCalls,
  type CtrOpportunity,
  type Movement,
  type Quota,
  type SearchRow,
  type Totals,
} from "@/lib/gsc/scoring";

import { mutateAs } from "./audit";
import type { StaffContext } from "./access";

/**
 * Everything the seven Search Console boards read and write.
 *
 * The scripts under `scripts/gsc/` are the source of the logic — the window
 * lengths, the CTR thresholds, the sitemap resubmission list, the warning
 * about `lastCrawlTime` being the moment Google looked rather than the moment
 * you asked. This is those scripts with the printing removed, the arithmetic
 * moved into `src/lib/gsc/` where it is tested, and the credential behind an
 * adapter.
 *
 * Three rules hold across this file.
 *
 * **Nothing throws.** `src/lib/gsc/client.ts` returns a `GscResult`, and
 * every loader here passes the failure through rather than unwrapping it. A
 * board renders the sentence. The specific thing being avoided is an empty
 * table that reads as "this site has no search traffic" when what actually
 * happened is that a key expired.
 *
 * **Quota is spent deliberately, never on a render.** URL Inspection is
 * capped at 2,000 calls a day. No loader here inspects anything; only the
 * server actions do, and each one books the spend in the same transaction as
 * the audit row. A board that refreshed its own inspections would burn the
 * day's quota in a few page loads and then show nothing.
 *
 * **The queue table may not exist yet.** `database/migrations/phase9/001`
 * is written but not applied — the user applies migrations. Every read of it
 * is wrapped so a missing relation renders "the migration has not run"
 * instead of a 500.
 */

/* -------------------------------------------------------------------------- */
/* The migration gate                                                         */
/* -------------------------------------------------------------------------- */

/**
 * "The table or column is not there yet" — by SQLSTATE, never by message text.
 *
 * `isMissingTableError` in access.ts reads `error.code`, which is right for
 * the typed Prisma client. A RAW query is different: Prisma wraps the driver
 * error as P2010 and puts the real SQLSTATE in `meta.code`, so the existing
 * predicate returns false for exactly the case this file produces. Hence the
 * `meta.code` branch here.
 *
 * 42P01 is undefined_table, 42703 is undefined_column — the P2021 and P2022
 * the house rules name, in the form a raw query reports them.
 */
export function isMigrationMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "P2022" || code === "42P01" || code === "42703") return true;
  const metaCode = (error as { meta?: { code?: unknown } }).meta?.code;
  if (metaCode === "42P01" || metaCode === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMigrationMissing(cause));
}

export const MIGRATION_NOTICE =
  "The index-queue migration has not run. Apply database/migrations/phase9/001-gsc-index-queue.sql and this board will fill itself.";

/* -------------------------------------------------------------------------- */
/* The queue table                                                            */
/* -------------------------------------------------------------------------- */

export type IndexRequestRow = {
  id: string;
  url: string;
  kind: "queue" | "inspect";
  status: string;
  note: string | null;
  coverageState: string | null;
  verdict: string | null;
  robotsState: string | null;
  indexingState: string | null;
  googleCanonical: string | null;
  lastCrawlTime: Date | null;
  detail: string | null;
  actorId: string | null;
  inspectedAt: Date | null;
  createdAt: Date;
};

/**
 * The newest row per URL — the queue board, and the coverage board's input.
 *
 * The LIMIT has to be applied OUTSIDE the `DISTINCT ON`. Postgres requires
 * `DISTINCT ON` to lead its ORDER BY with the distinct key, so the inner
 * query is ordered by url; limiting there takes the 200 alphabetically first
 * URLs and calls them the newest, and anything queued under /uae/ or /tutors/
 * would never appear on the board at all.
 */
async function latestPerUrl(limit: number): Promise<IndexRequestRow[]> {
  return prisma.$queryRaw<IndexRequestRow[]>`
    SELECT * FROM (
      SELECT DISTINCT ON ("url") *
      FROM "GscIndexRequest"
      ORDER BY "url", "createdAt" DESC
    ) latest
    ORDER BY "createdAt" DESC
    LIMIT ${limit}
  `;
}

/** Inspections spent against Google since midnight UTC. The real quota figure. */
async function inspectionsToday(): Promise<number> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  const rows = await prisma.$queryRaw<Array<{ used: bigint }>>`
    SELECT COUNT(*)::bigint AS used
    FROM "GscIndexRequest"
    WHERE "inspectedAt" >= ${since}
  `;
  return Number(rows[0]?.used ?? 0);
}

export type QuotaView =
  | { ready: true; quota: Quota; resetsAt: string }
  | { ready: false; notice: string };

export async function loadQuota(): Promise<QuotaView> {
  try {
    const resets = new Date();
    resets.setUTCHours(24, 0, 0, 0);
    return { ready: true, quota: quotaLedger(await inspectionsToday()), resetsAt: resets.toISOString() };
  } catch (error) {
    if (isMigrationMissing(error)) return { ready: false, notice: MIGRATION_NOTICE };
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Performance                                                                */
/* -------------------------------------------------------------------------- */

/** `date` is `scripts/gsc/daily.mjs`: one row per day, in date order. */
export const PERFORMANCE_DIMENSIONS = ["page", "query", "country", "device", "date"] as const;
export type PerformanceDimension = (typeof PERFORMANCE_DIMENSIONS)[number];

export function parseDimension(raw: string | string[] | undefined): PerformanceDimension {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (PERFORMANCE_DIMENSIONS as readonly string[]).includes(value ?? "")
    ? (value as PerformanceDimension)
    : "page";
}

/**
 * `?page=` — narrow the board to one URL, which is `scripts/gsc/page-queries.mjs`:
 * the queries a page is shown for say why its CTR is what it is. The exact
 * URL Search Console reported, host included, because this is a domain
 * property and `www.` and bare are separate rows.
 */
export function parsePageFilter(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value ? normaliseUrl(value) : null;
}

/** One host's share of the page rows — `scripts/gsc/www-split.mjs`. */
export type HostShare = { host: string; pages: number; totals: Totals; previous: Totals };

export type PerformanceRow = {
  key: string;
  label: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  clicksDelta: number;
  impressionsDelta: number;
  /** Places gained; positive is better. Null when the row is new. */
  positionDelta: number | null;
};

export type PerformanceBoard = {
  range: DateRange;
  previous: DateRange;
  rangeLabel: string;
  comparison: Comparison;
  /** "the 28 days before it (…)" or "the same dates a year earlier (…)". */
  comparisonLabel: string;
  dimension: PerformanceDimension;
  /** The `?page=` URL every row is narrowed to, or null for the whole property. */
  page: string | null;
  totals: Totals;
  previousTotals: Totals;
  rows: PerformanceRow[];
  /**
   * Only for the page dimension: impressions per host. The property serves
   * `www.` and bare, and a split that drifts is a canonical problem no
   * per-page row shows.
   */
  hosts: HostShare[] | null;
  /** True when the API had more rows than are shown. Boards must SAY so. */
  capped: boolean;
  /**
   * True when the FETCH hit `ROW_CEILING`, so `totalRows` and `totals` are
   * both floors rather than totals. Different fact from `capped`, different
   * consequence: `capped` means scroll, this means the numbers are partial.
   */
  atCeiling: boolean;
  totalRows: number;
  fetchedAt: string;
  cached: boolean;
  /** Only for the query dimension: brand flatters every average. */
  brand: { brand: Totals; nonBrand: Totals } | null;
  /** Fatal: there is no board. */
  failure: GscFailure | null;
  /**
   * Non-fatal: this window loaded and the one before it did not.
   *
   * Kept apart from `failure` on purpose. Folded into one field, a board with
   * perfectly good current numbers renders as a failure notice over an empty
   * table because the comparison call happened to 429 — throwing away the
   * data the operator came for in order to report the garnish.
   */
  comparisonFailure: GscFailure | null;
};

/** Ten thousand rows is already more than any board will show; it is the ceiling. */
const ROW_CEILING = 10_000;

/**
 * Did this fetch stop because it ran out of rows, or because it hit the ceiling?
 *
 * The two cases look identical in the data and mean opposite things, and the
 * boards were reporting only the display cap. `capped` answers "we fetched
 * 4,000 rows and are showing 200" — true, useful, and about presentation.
 * Nothing answered "Google had more rows than we asked for", and when that
 * happens `aggregate()` sums a truncated set while the page prints the result
 * as **Total clicks**. There are 9,556 SEO pages on this site, so a page-by-
 * query board over 90 days reaches 10,000 rows in normal use: the number
 * displayed is then a floor, and `CapNote` saying "the top 200 of 10,000" is a
 * claim that 10,000 is the total.
 *
 * `>=` rather than `===`: the client slices to `maxRows`, so an over-full
 * response lands exactly on the ceiling. Exactly-10,000-real-rows reports as
 * possibly-incomplete, which is the error worth making — a board that
 * overstates its certainty is the one that gets acted on.
 */
function hitCeiling(rowCount: number): boolean {
  return rowCount >= ROW_CEILING;
}
const ROWS_SHOWN = 200;

const COUNTRY_NAMES =
  typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

function labelFor(dimension: PerformanceDimension, key: string): string {
  if (dimension === "page") return toSitePath(key);
  if (dimension === "date") {
    // The weekday, because a Sunday dip is not news and a Tuesday one is.
    const day = new Date(`${key}T00:00:00Z`);
    return Number.isNaN(day.getTime())
      ? key
      : day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }
  if (dimension === "device") return key.charAt(0) + key.slice(1).toLowerCase();
  if (dimension === "country") {
    // The API uses three-letter ISO codes; Intl wants two.
    const alpha2 = ISO3_TO_ISO2[key.toUpperCase()];
    const name = alpha2 ? COUNTRY_NAMES?.of(alpha2) : undefined;
    return name && name !== alpha2 ? `${name}` : key.toUpperCase();
  }
  return key;
}

/**
 * Only the countries this property actually receives traffic from, plus the
 * usual suspects. A full ISO table would be 250 lines of data to label a
 * column; this falls back to the raw code for anything not listed, which is
 * honest and costs nothing.
 *
 * ponytail: hand-listed, swap for a real ISO package only if the board starts
 * showing a lot of bare three-letter codes.
 */
const ISO3_TO_ISO2: Record<string, string> = {
  IND: "IN", ARE: "AE", SAU: "SA", USA: "US", GBR: "GB", CAN: "CA", AUS: "AU",
  SGP: "SG", QAT: "QA", KWT: "KW", OMN: "OM", BHR: "BH", HKG: "HK", MYS: "MY",
  CHE: "CH", DEU: "DE", NLD: "NL", FRA: "FR", ESP: "ES", ITA: "IT", ZAF: "ZA",
  NGA: "NG", KEN: "KE", PAK: "PK", BGD: "BD", LKA: "LK", NPL: "NP", THA: "TH",
  IDN: "ID", PHL: "PH", JPN: "JP", KOR: "KR", CHN: "CN", NZL: "NZ", IRL: "IE",
  SWE: "SE", NOR: "NO", DNK: "DK", BEL: "BE", AUT: "AT", POL: "PL", TUR: "TR",
  EGY: "EG", MAR: "MA", BRA: "BR", MEX: "MX", ARG: "AR", RUS: "RU", UKR: "UA",
};

/**
 * A preset (the old call shape, still used by tests and the other boards) or a
 * parsed `RangeSelection`, as the current window and the one it is compared with.
 */
function windowsOf(window: RangeDays | RangeSelection): { range: DateRange; previous: DateRange; comparison: Comparison } {
  if (typeof window !== "number") return window;
  const range = recentWindow(window);
  return { range, previous: previousWindow(range), comparison: "previous" };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function hostSplit(current: readonly SearchRow[], previous: readonly SearchRow[]): HostShare[] {
  const group = (rows: readonly SearchRow[]) => {
    const byHost = new Map<string, SearchRow[]>();
    for (const row of rows) {
      const host = hostOf(row.keys[0] ?? "");
      const list = byHost.get(host);
      if (list) list.push(row);
      else byHost.set(host, [row]);
    }
    return byHost;
  };
  const now = group(current);
  const then = group(previous);
  return [...new Set([...now.keys(), ...then.keys()])]
    .map((host) => ({
      host,
      pages: now.get(host)?.length ?? 0,
      totals: aggregate(now.get(host) ?? []),
      previous: aggregate(then.get(host) ?? []),
    }))
    .sort((a, b) => b.totals.impressions - a.totals.impressions);
}

export async function loadPerformance(
  window: RangeDays | RangeSelection = DEFAULT_RANGE_DAYS,
  dimension: PerformanceDimension = "page",
  page: string | null = null,
): Promise<PerformanceBoard> {
  const { range, previous, comparison } = windowsOf(window);
  const empty: Totals = { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  const filter = page
    ? { dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: page }] }] }
    : {};

  const [current, before] = await Promise.all([
    searchAnalytics({ ...range, dimensions: [dimension], ...filter }, { maxRows: ROW_CEILING }),
    searchAnalytics({ ...previous, dimensions: [dimension], ...filter }, { maxRows: ROW_CEILING }),
  ]);

  const base = {
    range,
    previous,
    rangeLabel: describeRange(range),
    comparison,
    comparisonLabel: describeComparison({ range, previous, comparison }),
    dimension,
    page,
    capped: false,
    atCeiling: false,
    totalRows: 0,
    brand: null,
    hosts: null,
  };

  if (!current.ok) {
    return {
      ...base,
      totals: empty,
      previousTotals: empty,
      rows: [],
      fetchedAt: current.fetchedAt,
      cached: false,
      failure: current,
      comparisonFailure: null,
    };
  }

  // The comparison failing is survivable — show this period's numbers and no
  // deltas, rather than throwing away a working board over a missing one.
  const previousRows: SearchRow[] = before.ok ? before.data : [];
  // A day has no namesake in the window before it, so each is compared with
  // the day at the same offset — the window's length earlier (the same weekday
  // on the 7- and 28-day windows), or a year earlier. Matching on the raw key
  // would mark every day "new".
  const offset = Date.parse(`${range.startDate}T00:00:00Z`) - Date.parse(`${previous.startDate}T00:00:00Z`);
  const comparable =
    dimension === "date"
      ? previousRows.map((row) => {
          const day = Date.parse(`${row.keys[0]}T00:00:00Z`);
          return Number.isNaN(day) ? row : { ...row, keys: [isoDay(new Date(day + offset))] };
        })
      : previousRows;
  const movement = new Map(positionMovement(current.data, comparable, { minImpressions: 0 }).map((m) => [m.key, m]));

  const rows: PerformanceRow[] = current.data
    .filter((row) => row.keys[0])
    .map((row) => {
      const key = row.keys[0]!;
      const move = movement.get(key);
      return {
        key,
        label: labelFor(dimension, key),
        clicks: row.clicks,
        impressions: row.impressions,
        ctr: row.ctr,
        position: row.position,
        clicksDelta: row.clicks - (move?.previousClicks ?? 0),
        impressionsDelta: row.impressions - (move?.previousImpressions ?? 0),
        positionDelta: move?.delta ?? null,
      };
    })
    // A trend reads in date order; everything else, biggest first.
    .sort((a, b) => (dimension === "date" ? a.key.localeCompare(b.key) : b.impressions - a.impressions));

  return {
    ...base,
    hosts: dimension === "page" && !page ? hostSplit(current.data, previousRows) : null,
    totals: aggregate(current.data),
    previousTotals: before.ok ? aggregate(previousRows) : empty,
    rows: rows.slice(0, ROWS_SHOWN),
    capped: rows.length > ROWS_SHOWN,
    atCeiling: hitCeiling(current.data.length),
    totalRows: rows.length,
    fetchedAt: current.fetchedAt,
    cached: current.cached,
    brand:
      dimension === "query"
        ? {
            brand: aggregate(current.data.filter((row) => isBrandQuery(row.keys[0] ?? ""))),
            nonBrand: aggregate(current.data.filter((row) => !isBrandQuery(row.keys[0] ?? ""))),
          }
        : null,
    failure: null,
    comparisonFailure: before.ok ? null : before,
  };
}

/* -------------------------------------------------------------------------- */
/* Problem pages                                                              */
/* -------------------------------------------------------------------------- */

export type ProblemRow = ProblemPage & { owner: PageOwner };

export type ProblemBoard = {
  range: DateRange;
  rangeLabel: string;
  /** Every page past the gate, impressions first; the board sorts and pages them. */
  rows: ProblemRow[];
  summary: ProblemSummary;
  /** All pages in the window by content set, problem pages counted per set. */
  segments: Segment[];
  /** The page fetch hit its ceiling, so low-click pages past it are missing. */
  atCeiling: boolean;
  /** The page+query fetch hit its ceiling, so some pages show fewer queries than they have. */
  queriesAtCeiling: boolean;
  fetchedAt: string;
  cached: boolean;
  failure: GscFailure | null;
  /** The per-query breakdown failed; the pages and their figures are still right. */
  queryFailure: GscFailure | null;
  /** The source-file lookup failed; every row falls back to its URL section. */
  ownerFailure: string | null;
};

/**
 * One API call each. 90 days of this property is ~5,900 page rows and ~7,300
 * page+query rows (December 2026), so a single 25,000-row page covers both
 * with room; a 16-month custom window is where the ceiling flags start to matter.
 */
const PROBLEM_ROW_CEILING = 25_000;

const emptySummary: ProblemSummary = {
  pages: 0,
  siteImpressions: 0,
  sitePosition: 0,
  problemImpressions: 0,
  problemShare: 0,
  problemPosition: 0,
  ifMovedTo8: 0,
  ifMovedTo12: 0,
};

export async function loadProblemPages(window: RangeDays | RangeSelection = 90): Promise<ProblemBoard> {
  const { range } = windowsOf(window);
  const [pages, pairs] = await Promise.all([
    searchAnalytics({ ...range, dimensions: ["page"] }, { maxRows: PROBLEM_ROW_CEILING }),
    searchAnalytics({ ...range, dimensions: ["page", "query"] }, { maxRows: PROBLEM_ROW_CEILING }),
  ]);

  const base = {
    range,
    rangeLabel: describeRange(range),
    rows: [],
    summary: emptySummary,
    segments: [],
    atCeiling: false,
    queriesAtCeiling: false,
    queryFailure: null,
    ownerFailure: null,
  };
  if (!pages.ok) return { ...base, fetchedAt: pages.fetchedAt, cached: false, failure: pages };

  const { rows, summary } = problemPages(pages.data, pairs.ok ? pairs.data : []);

  // The lookup reads the disk; a failure there costs the file column, not the board.
  let index: OwnerIndex = new Map();
  let ownerFailure: string | null = null;
  try {
    index = await ownerIndex();
  } catch (error) {
    ownerFailure = `The source-file lookup failed (${error instanceof Error ? error.message : String(error)}), so pages show their URL section only.`;
  }
  const root = process.cwd();
  const owners = new Map<string, PageOwner>();
  const owner = (url: string) => {
    let found = owners.get(url);
    if (!found) owners.set(url, (found = ownerOf(pathOf(url), index, root)));
    return found;
  };

  return {
    ...base,
    rows: rows.map((row) => ({ ...row, owner: owner(row.url) })),
    summary,
    segments: segmentMix(pages.data, (url) => owner(url).contentSet, new Set(rows.map((row) => row.url))),
    atCeiling: pages.data.length >= PROBLEM_ROW_CEILING,
    queriesAtCeiling: pairs.ok && pairs.data.length >= PROBLEM_ROW_CEILING,
    fetchedAt: pages.fetchedAt,
    cached: pages.cached,
    failure: null,
    queryFailure: pairs.ok ? null : pairs,
    ownerFailure,
  };
}

/* -------------------------------------------------------------------------- */
/* CTR opportunities                                                          */
/* -------------------------------------------------------------------------- */

export type CtrBoard = {
  rangeLabel: string;
  rows: CtrOpportunity[];
  capped: boolean;
  atCeiling: boolean;
  totalRows: number;
  /** Clicks the whole board is leaving behind, for the headline. */
  missedClicks: number;
  fetchedAt: string;
  cached: boolean;
  failure: GscFailure | null;
  /** The per-query breakdown failed; the board still works without it. */
  queryFailure: GscFailure | null;
};

export async function loadCtrBoard(window: RangeDays | RangeSelection = 90): Promise<CtrBoard> {
  const { range } = windowsOf(window);
  const [pages, pairs] = await Promise.all([
    searchAnalytics({ ...range, dimensions: ["page"] }, { maxRows: ROW_CEILING }),
    searchAnalytics({ ...range, dimensions: ["page", "query"] }, { maxRows: ROW_CEILING }),
  ]);

  const base = { rangeLabel: describeRange(range), capped: false, atCeiling: false, totalRows: 0, missedClicks: 0 };

  if (!pages.ok) {
    return { ...base, rows: [], fetchedAt: pages.fetchedAt, cached: false, failure: pages, queryFailure: null };
  }

  // The page dimension alone is authoritative for totals — `ctr-targets.mjs`
  // says so and it is right: the query breakdown drops anonymised queries, so
  // its per-page sums are lower than the page row's own.
  const all = ctrOpportunities(pages.data, pairs.ok ? pairs.data : []);
  return {
    ...base,
    rows: all.slice(0, ROWS_SHOWN),
    capped: all.length > ROWS_SHOWN,
    atCeiling: hitCeiling(pages.data.length),
    totalRows: all.length,
    missedClicks: all.reduce((sum, row) => sum + row.missedClicks, 0),
    fetchedAt: pages.fetchedAt,
    cached: pages.cached,
    failure: null,
    queryFailure: pairs.ok ? null : pairs,
  };
}

/* -------------------------------------------------------------------------- */
/* Movement                                                                   */
/* -------------------------------------------------------------------------- */

export type MovementBoard = {
  rangeLabel: string;
  previousLabel: string;
  dimension: "page" | "query";
  rows: Movement[];
  counts: Record<Movement["state"], number>;
  capped: boolean;
  atCeiling: boolean;
  totalRows: number;
  fetchedAt: string;
  cached: boolean;
  failure: GscFailure | null;
};

export async function loadMovement(
  window: RangeDays | RangeSelection = DEFAULT_RANGE_DAYS,
  dimension: "page" | "query" = "page",
): Promise<MovementBoard> {
  const { range, previous } = windowsOf(window);
  const [current, before] = await Promise.all([
    searchAnalytics({ ...range, dimensions: [dimension] }, { maxRows: ROW_CEILING }),
    searchAnalytics({ ...previous, dimensions: [dimension] }, { maxRows: ROW_CEILING }),
  ]);

  const counts: Record<Movement["state"], number> = { gained: 0, lost: 0, new: 0, dropped: 0, flat: 0 };
  const base = {
    rangeLabel: describeRange(range),
    previousLabel: describeRange(previous),
    dimension,
    counts,
    capped: false,
    atCeiling: false,
    totalRows: 0,
  };

  if (!current.ok) return { ...base, rows: [], fetchedAt: current.fetchedAt, cached: false, failure: current };
  if (!before.ok) return { ...base, rows: [], fetchedAt: before.fetchedAt, cached: false, failure: before };

  const all = positionMovement(current.data, before.data, { minImpressions: 10 });
  for (const row of all) counts[row.state] += 1;

  return {
    ...base,
    counts,
    rows: all.slice(0, ROWS_SHOWN),
    capped: all.length > ROWS_SHOWN,
    atCeiling: hitCeiling(current.data.length),
    totalRows: all.length,
    fetchedAt: current.fetchedAt,
    cached: current.cached,
    failure: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Sitemaps                                                                   */
/* -------------------------------------------------------------------------- */

export type SitemapBoard = {
  rows: SitemapRow[];
  index: SitemapRow | null;
  childSubmitted: number;
  fetchedAt: string;
  cached: boolean;
  failure: GscFailure | null;
};

export async function loadSitemaps(): Promise<SitemapBoard> {
  const result = await listSitemaps();
  if (!result.ok) {
    return { rows: [], index: null, childSubmitted: 0, fetchedAt: result.fetchedAt, cached: false, failure: result };
  }
  const index = result.data.find((row) => row.isSitemapsIndex) ?? null;
  return {
    rows: result.data,
    index,
    // `sitemap-lag.mjs`'s central number: the index's own total against the
    // sum of its children, which is how a stale child is attributed rather
    // than hand-waved as caching.
    childSubmitted: result.data
      .filter((row) => !row.isSitemapsIndex)
      .reduce((sum, row) => sum + row.submitted, 0),
    fetchedAt: result.fetchedAt,
    cached: result.cached,
    failure: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Coverage                                                                   */
/* -------------------------------------------------------------------------- */

export type CoverageState = {
  state: string;
  count: number;
  /** Oldest and newest crawl among these, so a stale bucket is visible. */
  oldestCrawl: Date | null;
  newestCrawl: Date | null;
  samples: Array<{ url: string; lastCrawlTime: Date | null; googleCanonical: string | null }>;
};

export type CoverageBoard =
  | { ready: false; notice: string }
  | {
      ready: true;
      states: CoverageState[];
      inspected: number;
      /** How many sitemap URLs exist, so the sample size means something. */
      sitemapSize: number | null;
      sitemapFailure: GscFailure | null;
      quota: Quota;
    };

export async function loadCoverage(): Promise<CoverageBoard> {
  let rows: IndexRequestRow[];
  let used: number;
  try {
    [rows, used] = await Promise.all([latestPerUrl(5000), inspectionsToday()]);
  } catch (error) {
    if (isMigrationMissing(error)) return { ready: false, notice: MIGRATION_NOTICE };
    throw error;
  }

  const inspected = rows.filter((row) => row.inspectedAt);
  const buckets = new Map<string, CoverageState>();
  for (const row of inspected) {
    const state = row.coverageState ?? "Unknown";
    const bucket = buckets.get(state) ?? {
      state,
      count: 0,
      oldestCrawl: null,
      newestCrawl: null,
      samples: [],
    };
    bucket.count += 1;
    if (row.lastCrawlTime) {
      if (!bucket.oldestCrawl || row.lastCrawlTime < bucket.oldestCrawl) bucket.oldestCrawl = row.lastCrawlTime;
      if (!bucket.newestCrawl || row.lastCrawlTime > bucket.newestCrawl) bucket.newestCrawl = row.lastCrawlTime;
    }
    if (bucket.samples.length < 5) {
      bucket.samples.push({
        url: row.url,
        lastCrawlTime: row.lastCrawlTime,
        googleCanonical: row.googleCanonical,
      });
    }
    buckets.set(state, bucket);
  }

  const sitemap = await sitemapUrls();
  return {
    ready: true,
    states: [...buckets.values()].sort((a, b) => b.count - a.count),
    inspected: inspected.length,
    sitemapSize: sitemap.ok ? sitemap.data.length : null,
    sitemapFailure: sitemap.ok ? null : sitemap,
    quota: quotaLedger(used),
  };
}

/* -------------------------------------------------------------------------- */
/* The index-request queue                                                    */
/* -------------------------------------------------------------------------- */

export type QueueBoard =
  | { ready: false; notice: string }
  | {
      ready: true;
      rows: IndexRequestRow[];
      waiting: number;
      /** Distinct URLs in the queue, so the cap note can name what is hidden. */
      total: number;
      quota: Quota;
      /** Where the manual "Request indexing" click lives. */
      consoleUrl: string;
    };

const QUEUE_SHOWN = 200;

export async function loadQueue(): Promise<QueueBoard> {
  try {
    const [rows, used, totals] = await Promise.all([
      latestPerUrl(QUEUE_SHOWN),
      inspectionsToday(),
      // Counted rather than inferred from the page: a capped table has to say
      // how many rows it is hiding, and "200, and some more" is not that.
      prisma.$queryRaw<Array<{ total: bigint; waiting: bigint }>>`
        SELECT COUNT(*)::bigint AS total,
               COUNT(*) FILTER (WHERE "status" = 'queued')::bigint AS waiting
        FROM (
          SELECT DISTINCT ON ("url") "status" FROM "GscIndexRequest" ORDER BY "url", "createdAt" DESC
        ) latest
      `,
    ]);
    return {
      ready: true,
      rows: rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      waiting: Number(totals[0]?.waiting ?? 0),
      total: Number(totals[0]?.total ?? 0),
      quota: quotaLedger(used),
      consoleUrl: "https://search.google.com/search-console",
    };
  } catch (error) {
    if (isMigrationMissing(error)) return { ready: false, notice: MIGRATION_NOTICE };
    throw error;
  }
}

/** The one inspection recorded for a URL, for the inspect board. */
export async function latestInspection(url: string): Promise<IndexRequestRow | null | "migration-missing"> {
  try {
    const rows = await prisma.$queryRaw<IndexRequestRow[]>`
      SELECT * FROM "GscIndexRequest"
      WHERE "url" = ${url} AND "inspectedAt" IS NOT NULL
      ORDER BY "inspectedAt" DESC
      LIMIT 1
    `;
    return rows[0] ?? null;
  } catch (error) {
    if (isMigrationMissing(error)) return "migration-missing";
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

export type WriteResult = { ok: true; detail: string } | { ok: false; error: string };

/** "https://www.ibgram.com/uae/" from "/uae/", "uae", or the full URL. */
export function normaliseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).toString();
    } catch {
      return null;
    }
  }
  if (trimmed.includes(" ")) return null;
  return `${siteOrigin()}/${trimmed.replace(/^\/+/, "")}`;
}

/** Add URLs to the queue. One audit row for the batch, written with it. */
export async function enqueueUrls(
  ctx: StaffContext,
  urls: string[],
  note: string | null,
): Promise<WriteResult> {
  const cleaned = [...new Set(urls.map(normaliseUrl).filter((url): url is string => Boolean(url)))];
  if (!cleaned.length) return { ok: false, error: "None of those lines looked like a URL on this site." };
  if (cleaned.length > 500) {
    return { ok: false, error: `That is ${cleaned.length} URLs. Queue 500 or fewer at a time.` };
  }

  try {
    await mutateAs(ctx, {
      action: "gsc.queue.add",
      entityType: "GscIndexRequest",
      metadata: { count: cleaned.length, note },
      after: { urls: cleaned.slice(0, 20), count: cleaned.length },
      /**
       * One statement, not a loop.
       *
       * `src/lib/db.ts` pins the pool to a single connection against a REMOTE
       * database, and `mutateAs` runs inside a transaction with Prisma's 5s
       * default budget. Five hundred serial round-trips do not fit in that,
       * and the failure mode is a P2028 half-way through a queue somebody
       * thought they had added.
       */
      run: async (tx) => {
        const actorId = ctx.userId.startsWith("env:") ? null : ctx.userId;
        const values = cleaned.map(
          (url) => Prisma.sql`(${randomUUID()}, ${url}, 'queue', 'queued', ${note}, ${actorId})`,
        );
        await tx.$executeRaw`
          INSERT INTO "GscIndexRequest" ("id", "url", "kind", "status", "note", "actorId")
          VALUES ${Prisma.join(values)}
        `;
        return cleaned.length;
      },
    });
    return { ok: true, detail: `Queued ${cleaned.length} URL${cleaned.length === 1 ? "" : "s"}.` };
  } catch (error) {
    if (isMigrationMissing(error)) return { ok: false, error: MIGRATION_NOTICE };
    return { ok: false, error: describeWriteFailure(error) };
  }
}

function describeWriteFailure(error: unknown): string {
  return `That did not save: ${error instanceof Error ? error.message : String(error)}.`;
}

function rowFromInspection(inspection: Inspection) {
  return {
    coverageState: inspection.coverageState,
    verdict: inspection.verdict,
    robotsState: inspection.robotsTxtState,
    indexingState: inspection.indexingState,
    googleCanonical: inspection.googleCanonical,
    lastCrawlTime: inspection.lastCrawlTime ? new Date(inspection.lastCrawlTime) : null,
  };
}

/**
 * Spend quota on a batch of URLs and record what Google said.
 *
 * Serial on purpose. `coverage-sample.mjs` runs three workers with a 200ms
 * gap; a board doing the same under a request would hold the connection for
 * minutes. The caller passes a small `wanted` and the board says how many
 * were done.
 */
export async function inspectAndRecord(
  ctx: StaffContext,
  urls: string[],
  options: { note?: string | null; action?: string } = {},
): Promise<WriteResult> {
  const cleaned = [...new Set(urls.map(normaliseUrl).filter((url): url is string => Boolean(url)))];
  if (!cleaned.length) return { ok: false, error: "None of those lines looked like a URL on this site." };

  /**
   * ponytail: the quota check is a read-then-act, not a reservation. Two
   * operators pressing Inspect at the same moment can between them ask for
   * more than the day allows. The ceiling is Google's, not ours — the excess
   * calls come back as errors and are recorded as `failed`, so the count
   * stays truthful and nothing is lost but a few seconds. Upgrade to a
   * reserve-then-spend row only if two people ever work this board at once.
   */
  let quota: Quota;
  try {
    quota = quotaLedger(await inspectionsToday());
  } catch (error) {
    if (isMigrationMissing(error)) return { ok: false, error: MIGRATION_NOTICE };
    throw error;
  }

  const budget = spendableCalls(quota, cleaned.length);
  if (budget === 0) {
    return {
      ok: false,
      error: `Today's URL Inspection quota is spent (${quota.used} of ${quota.limit}). It resets at midnight UTC.`,
    };
  }

  const done: Array<{ url: string; inspection: Inspection | null; detail: string | null }> = [];
  for (const url of cleaned.slice(0, budget)) {
    const result = await inspectUrl(url, { ttlMs: 0 });
    done.push(
      result.ok
        ? { url, inspection: result.data, detail: null }
        : { url, inspection: null, detail: result.message },
    );
  }

  const succeeded = done.filter((entry) => entry.inspection).length;

  try {
    await mutateAs(ctx, {
      action: options.action ?? "gsc.inspect",
      entityType: "GscIndexRequest",
      metadata: { requested: cleaned.length, inspected: done.length, succeeded, quotaBefore: quota.used },
      after: { urls: done.map((entry) => entry.url).slice(0, 20), succeeded },
      // One statement, for the reason `enqueueUrls` gives.
      run: async (tx) => {
        const actorId = ctx.userId.startsWith("env:") ? null : ctx.userId;
        const now = new Date();
        const values = done.map((entry) => {
          const fields = entry.inspection ? rowFromInspection(entry.inspection) : null;
          return Prisma.sql`(
            ${randomUUID()}, ${entry.url}, 'inspect',
            ${entry.inspection ? "inspected" : "failed"}, ${options.note ?? null},
            ${fields?.coverageState ?? null}, ${fields?.verdict ?? null},
            ${fields?.robotsState ?? null}, ${fields?.indexingState ?? null},
            ${fields?.googleCanonical ?? null}, ${fields?.lastCrawlTime ?? null},
            ${entry.detail}, ${actorId},
            ${entry.inspection ? now : null}
          )`;
        });
        await tx.$executeRaw`
          INSERT INTO "GscIndexRequest"
            ("id", "url", "kind", "status", "note", "coverageState", "verdict",
             "robotsState", "indexingState", "googleCanonical", "lastCrawlTime",
             "detail", "actorId", "inspectedAt")
          VALUES ${Prisma.join(values)}
        `;
        return done.length;
      },
    });
  } catch (error) {
    if (isMigrationMissing(error)) return { ok: false, error: MIGRATION_NOTICE };
    return { ok: false, error: describeWriteFailure(error) };
  }

  const skipped = cleaned.length - done.length;
  const failed = done.length - succeeded;
  return {
    ok: true,
    detail: [
      `Inspected ${succeeded} of ${done.length}.`,
      failed ? `${failed} failed — see the detail column.` : null,
      skipped ? `${skipped} were left for tomorrow: the daily quota would not cover them.` : null,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** The queue's "inspect the next N waiting" action. */
export async function inspectNextQueued(ctx: StaffContext, wanted: number): Promise<WriteResult> {
  let waiting: Array<{ url: string }>;
  try {
    // De-duplicate FIRST, then filter. Filtering inside the `DISTINCT ON`
    // picks the newest row that happens to be 'queued', so a URL queued in
    // March and inspected in April is still "waiting" and gets inspected
    // again on every run — quota spent on a question already answered.
    // Oldest first, because that is what a queue means.
    waiting = await prisma.$queryRaw<Array<{ url: string }>>`
      SELECT "url" FROM (
        SELECT DISTINCT ON ("url") "url", "status", "createdAt"
        FROM "GscIndexRequest"
        ORDER BY "url", "createdAt" DESC
      ) latest
      WHERE "status" = 'queued'
      ORDER BY "createdAt" ASC
      LIMIT ${Math.max(1, Math.min(50, Math.floor(wanted)))}
    `;
  } catch (error) {
    if (isMigrationMissing(error)) return { ok: false, error: MIGRATION_NOTICE };
    throw error;
  }
  if (!waiting.length) return { ok: false, error: "Nothing is waiting in the queue." };
  return inspectAndRecord(ctx, waiting.map((row) => row.url), { action: "gsc.queue.inspect" });
}

/**
 * Take a sample of sitemap URLs that have never been inspected and inspect it.
 *
 * Stratified the way `coverage-sample.mjs` does it — an even stride through
 * the list rather than the first N — because the sitemap is grouped by
 * section and the first N would all be the same kind of page.
 */
export async function sampleCoverage(ctx: StaffContext, wanted: number): Promise<WriteResult> {
  const sitemap = await sitemapUrls();
  if (!sitemap.ok) return { ok: false, error: sitemap.message };
  if (!sitemap.data.length) return { ok: false, error: "The sitemap came back empty, so there is nothing to sample." };

  let seen: Set<string>;
  try {
    const rows = await prisma.$queryRaw<Array<{ url: string }>>`
      SELECT DISTINCT "url" FROM "GscIndexRequest" WHERE "inspectedAt" IS NOT NULL
    `;
    seen = new Set(rows.map((row) => row.url));
  } catch (error) {
    if (isMigrationMissing(error)) return { ok: false, error: MIGRATION_NOTICE };
    throw error;
  }

  const candidates = sitemap.data.filter((url) => !seen.has(url));
  if (!candidates.length) {
    return { ok: false, error: "Every URL in the sitemap has been inspected at least once already." };
  }

  const size = Math.max(1, Math.min(50, Math.floor(wanted)));
  const stride = Math.max(1, Math.floor(candidates.length / size));
  const sample: string[] = [];
  for (let index = 0; index < candidates.length && sample.length < size; index += stride) {
    sample.push(candidates[index]!);
  }

  return inspectAndRecord(ctx, sample, { action: "gsc.coverage.sample", note: "coverage sample" });
}

/** Re-submit sitemaps so Google re-crawls rather than waiting on its schedule. */
export async function resubmitSitemaps(ctx: StaffContext, feedpaths: string[]): Promise<WriteResult> {
  const targets = [...new Set(feedpaths.map((path) => path.trim()).filter(Boolean))];
  if (!targets.length) return { ok: false, error: "No sitemap was named." };
  if (targets.length > 50) return { ok: false, error: "That is more sitemaps than this property has." };

  // Together, not one after another: eleven sequential PUTs left the button
  // dead for seconds, and people clicked again. At most 50, by the cap above.
  const results: Array<{ path: string; ok: boolean; message?: string }> = await Promise.all(
    targets.map(async (feedpath) => {
      const result = await submitSitemap(feedpath);
      return result.ok ? { path: feedpath, ok: true } : { path: feedpath, ok: false, message: result.message };
    }),
  );

  const ok = results.filter((row) => row.ok).length;
  try {
    await mutateAs(ctx, {
      action: "gsc.sitemap.resubmit",
      entityType: "Sitemap",
      entityId: targets.length === 1 ? targets[0] : undefined,
      metadata: { submitted: ok, failed: results.length - ok },
      after: { results },
      // Nothing of ours changes; the audit row IS the record that somebody
      // poked Google, which is the only trace this action leaves anywhere.
      run: async () => results,
    });
  } catch (error) {
    return { ok: false, error: describeWriteFailure(error) };
  }

  const firstFailure = results.find((row) => !row.ok);
  return ok === results.length
    ? { ok: true, detail: `Re-submitted ${ok} sitemap${ok === 1 ? "" : "s"}.` }
    : { ok: false, error: `Re-submitted ${ok} of ${results.length}. ${firstFailure?.message ?? ""}`.trim() };
}

export type { GscFailure, GscResult, Inspection, SitemapRow, Quota, Movement, CtrOpportunity, Totals };
