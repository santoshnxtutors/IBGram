import "server-only";

import {
  type Ga4Failure,
  type Ga4Report,
  type Ga4Result,
  isGa4Failure,
  loadGa4Credential,
  runReport,
} from "@/lib/ga4/client";
import { searchAnalytics } from "@/lib/gsc/client";
import { toSitePath } from "@/lib/gsc/credentials";

/**
 * The GA4 panel's loaders.
 *
 * Phase 9: "GA4 in-panel — sessions, source/medium, landing pages,
 * conversions, correlated with GSC on one screen."
 *
 * ## The correlation is the point
 *
 * Sessions and source/medium are a weaker version of what Google's own UI
 * already shows, and nobody will come here for them. The reason this screen
 * earns its place is the last clause: **the same landing page, with Search
 * Console's impressions and clicks beside GA4's sessions and conversions.**
 *
 * That join answers the questions neither tool answers alone:
 *
 *   - a page with impressions and clicks but no sessions is a **tracking or
 *     redirect fault**, not a content problem;
 *   - a page with sessions and no conversions is a **page problem**;
 *   - a page with conversions and few clicks is where more impressions are
 *     worth buying.
 *
 * With 9,556 SEO pages on this site, that third category is the whole content
 * strategy, and until now it needed two browser tabs and a spreadsheet.
 *
 * ## Failures are per-panel
 *
 * Both halves can fail independently and the board shows whichever arrived.
 * Folding them into one error is how a working GA4 panel disappears because
 * Search Console happened to 429 — the same mistake `loadPerformance` already
 * has a regression test for.
 */

export type Ga4Range = 7 | 28 | 90;

/** GA4 accepts `NdaysAgo`, which avoids every timezone question a date would raise. */
function range(days: Ga4Range): { startDate: string; endDate: string } {
  // `yesterday`, not `today`: the current day is partial, and a partial day
  // dragged into a 7-day comparison reads as a collapse in traffic every
  // morning.
  return { startDate: `${days}daysAgo`, endDate: "yesterday" };
}

export type Ga4Totals = {
  sessions: number;
  users: number;
  conversions: number;
  engagementRate: number;
};

const ZERO: Ga4Totals = { sessions: 0, users: 0, conversions: 0, engagementRate: 0 };

const TOTAL_METRICS = ["sessions", "totalUsers", "conversions", "engagementRate"] as const;

function totalsOf(report: Ga4Report): Ga4Totals {
  // `totals` when Google sends it, otherwise summed from the rows — a
  // single-row report with no dimensions has no `totals` block.
  const source =
    report.totals.length >= TOTAL_METRICS.length
      ? report.totals
      : TOTAL_METRICS.map((_, index) =>
          report.rows.reduce((sum, row) => sum + (row.metrics[index] ?? 0), 0),
        );
  return {
    sessions: source[0] ?? 0,
    users: source[1] ?? 0,
    conversions: source[2] ?? 0,
    // An engagement RATE cannot be summed. Averaged across rows when Google
    // did not provide the real figure — stated here because a silently summed
    // rate reads as 400% and makes the whole panel untrustworthy.
    engagementRate:
      report.totals.length >= TOTAL_METRICS.length
        ? (source[3] ?? 0)
        : report.rows.length
          ? report.rows.reduce((sum, row) => sum + (row.metrics[3] ?? 0), 0) / report.rows.length
          : 0,
  };
}

export type ChannelRow = {
  source: string;
  medium: string;
  sessions: number;
  users: number;
  conversions: number;
};

export type LandingRow = {
  path: string;
  sessions: number;
  conversions: number;
  /** From Search Console, null when that half failed or the page has no data. */
  impressions: number | null;
  clicks: number | null;
  /**
   * What this row means, decided here rather than in the page so the rule is
   * testable and stated once.
   */
  verdict: "tracking-gap" | "page-problem" | "buy-more" | "healthy" | "unknown";
};

export type Ga4Board = {
  rangeLabel: string;
  days: Ga4Range;
  configured: boolean;
  totals: Ga4Totals;
  previousTotals: Ga4Totals;
  channels: ChannelRow[];
  landing: LandingRow[];
  fetchedAt: string;
  cached: boolean;
  /** Fatal for the GA4 half: there are no analytics numbers. */
  failure: Ga4Failure | null;
  /** Non-fatal: GA4 loaded, Search Console did not, so the join is missing. */
  correlationUnavailable: string | null;
  /** Non-fatal: this window loaded and the one before it did not. */
  comparisonUnavailable: boolean;
};

const ROWS_SHOWN = 100;

/**
 * Which of the four stories this landing page is telling.
 *
 * Thresholds rather than ratios on purpose: a page with 2 impressions and 0
 * sessions is noise, not a tracking fault, and a rule without a floor labels
 * nine thousand noise rows as problems and buries the twenty that matter.
 */
export function verdictFor(row: {
  sessions: number;
  conversions: number;
  impressions: number | null;
  clicks: number | null;
}): LandingRow["verdict"] {
  const { sessions, conversions, impressions, clicks } = row;
  if (impressions === null || clicks === null) return "unknown";
  // Clicks landed but no session was recorded: the page redirects, the tag is
  // missing, or consent is blocking it. Not a content problem, and the one
  // verdict here that points at engineering rather than at writing.
  if (clicks >= 10 && sessions === 0) return "tracking-gap";
  if (sessions >= 20 && conversions === 0) return "page-problem";
  if (conversions >= 1 && impressions >= 100 && clicks < impressions * 0.02) return "buy-more";
  return "healthy";
}

export async function loadGa4Board(days: Ga4Range = 28): Promise<Ga4Board> {
  const credential = await loadGa4Credential();
  const window = range(days);
  const base = {
    rangeLabel: `Last ${days} days, to yesterday`,
    days,
    configured: credential !== null,
    totals: ZERO,
    previousTotals: ZERO,
    channels: [] as ChannelRow[],
    landing: [] as LandingRow[],
    cached: false,
    correlationUnavailable: null,
    comparisonUnavailable: false,
  };

  /**
   * All four GA4 calls and the Search Console call go out together.
   *
   * Serially this page is five round trips to Google, which is several seconds
   * on an admin screen somebody opens to answer one question. They are
   * independent, so there is no reason to wait.
   */
  const [totals, previous, channels, landing, gsc] = await Promise.all([
    runReport({ dateRanges: [window], metrics: [...TOTAL_METRICS] }),
    runReport({
      dateRanges: [{ startDate: `${days * 2}daysAgo`, endDate: `${days + 1}daysAgo` }],
      metrics: [...TOTAL_METRICS],
    }),
    runReport({
      dateRanges: [window],
      dimensions: ["sessionSource", "sessionMedium"],
      metrics: ["sessions", "totalUsers", "conversions"],
      orderByMetric: "-sessions",
      limit: ROWS_SHOWN,
    }),
    runReport({
      dateRanges: [window],
      dimensions: ["landingPagePlusQueryString"],
      metrics: ["sessions", "conversions"],
      orderByMetric: "-sessions",
      limit: ROWS_SHOWN,
    }),
    searchAnalytics(
      { startDate: isoDaysAgo(days), endDate: isoDaysAgo(1), dimensions: ["page"] },
      { maxRows: 10_000 },
    ),
  ]);

  if (isGa4Failure(totals)) {
    return { ...base, fetchedAt: totals.fetchedAt, failure: totals };
  }

  /**
   * Search Console paths, keyed for the join.
   *
   * `toSitePath` strips the origin, because GSC returns absolute URLs on a
   * domain property (both hosts) and GA4 returns a path with its query string.
   * Without normalising both sides the join silently matches nothing and every
   * row reports `unknown` — which looks like missing data rather than a bug.
   */
  const searchByPath = new Map<string, { impressions: number; clicks: number }>();
  if (gsc.ok) {
    for (const row of gsc.data) {
      const path = normalisePath(toSitePath(row.keys[0] ?? ""));
      const current = searchByPath.get(path);
      // A domain property returns www and non-www as separate rows for the
      // same page; summing is what makes the comparison honest.
      searchByPath.set(path, {
        impressions: (current?.impressions ?? 0) + row.impressions,
        clicks: (current?.clicks ?? 0) + row.clicks,
      });
    }
  }

  return {
    ...base,
    totals: totalsOf(totals.data),
    previousTotals: previous.ok ? totalsOf(previous.data) : ZERO,
    comparisonUnavailable: !previous.ok,
    channels: channels.ok
      ? channels.data.rows.map((row) => ({
          // "(direct)" and "(none)" are GA4's own labels for absent values and
          // are kept verbatim: rewriting them to "Direct" makes this table
          // disagree with the one in Google's UI beside it.
          source: row.dimensions[0] || "(not set)",
          medium: row.dimensions[1] || "(not set)",
          sessions: row.metrics[0] ?? 0,
          users: row.metrics[1] ?? 0,
          conversions: row.metrics[2] ?? 0,
        }))
      : [],
    landing: landing.ok
      ? landing.data.rows.map((row) => {
          const path = normalisePath(row.dimensions[0] ?? "");
          const search = searchByPath.get(path);
          const sessions = row.metrics[0] ?? 0;
          const conversions = row.metrics[1] ?? 0;
          const impressions = gsc.ok ? (search?.impressions ?? 0) : null;
          const clicks = gsc.ok ? (search?.clicks ?? 0) : null;
          return {
            path,
            sessions,
            conversions,
            impressions,
            clicks,
            verdict: verdictFor({ sessions, conversions, impressions, clicks }),
          };
        })
      : [],
    correlationUnavailable: gsc.ok
      ? null
      : "Search Console did not answer, so the impressions and clicks columns are blank. The analytics numbers are unaffected.",
    fetchedAt: totals.fetchedAt,
    cached: totals.cached,
    failure: null,
  };
}

/** `YYYY-MM-DD`, N days before today, in UTC — which is the window GSC reports in. */
function isoDaysAgo(days: number): string {
  const date = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

/**
 * One spelling of a path, so the two sides of the join can meet.
 *
 * GA4 returns `landingPagePlusQueryString`, so `/uae/?utm_source=x` and
 * `/uae/` are different rows for the same page; GSC returns neither query nor
 * (always) a trailing slash. Query dropped, trailing slash enforced, empty
 * normalised to `/`.
 */
export function normalisePath(raw: string): string {
  const withoutQuery = raw.split("?")[0]?.split("#")[0] ?? raw;
  if (!withoutQuery || withoutQuery === "/") return "/";
  const trimmed = withoutQuery.replace(/\/+$/, "");
  return trimmed === "" ? "/" : `${trimmed}/`;
}

export type { Ga4Result };
