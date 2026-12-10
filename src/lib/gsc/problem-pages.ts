/**
 * Pages dragging the site's average position down, and what to do with each.
 * Pure — no I/O. Ported from three scripts:
 *
 * - `scripts/gsc/problem-pages.mjs`: pages ranked 20+ with real impressions,
 *   each paired with the query Google actually shows it for, and what the
 *   site average would be if they moved up.
 * - `scripts/gsc/page-intent.mjs`: the queries a page ranks for, because its
 *   own topic is not necessarily what Google matched it to.
 * - `scripts/gsc/map-all-targets.mjs`: the call on each page. A page whose top
 *   query is on its own topic needs stronger targeting ("strengthen"); one
 *   matched to a query it cannot win — /australia/ for "ib tutoring online" —
 *   needs re-anchoring to the query its URL deserves ("re-anchor").
 */
import type { SearchRow } from "./scoring";

export const PROBLEM_MIN_POSITION = 20;
export const PROBLEM_MIN_IMPRESSIONS = 5;
/** Queries kept per page. page-intent.mjs printed 12; a table row holds three. */
export const QUERIES_PER_PAGE = 3;

export type PageQuery = { query: string; impressions: number; clicks: number; position: number };

export type IntentRead = {
  mode: "strengthen" | "re-anchor";
  /** The query the page gets most impressions for, or null when Google anonymised all of them. */
  rankingFor: string | null;
  /** What the page should be written to win. */
  targetQuery: string;
};

export type ProblemPage = {
  /** Exactly as Search Console reported it, host included. */
  url: string;
  path: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  queries: PageQuery[];
  intent: IntentRead;
};

export type ProblemSummary = {
  pages: number;
  siteImpressions: number;
  /** Impression-weighted, which is how Search Console computes the site figure. */
  sitePosition: number;
  problemImpressions: number;
  problemShare: number;
  problemPosition: number;
  /** The site average if every problem page moved to position 8, and to 12. */
  ifMovedTo8: number;
  ifMovedTo12: number;
};

export function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/* -------------------------------------------------------------------------- */
/* The intent read (map-all-targets.mjs)                                      */
/* -------------------------------------------------------------------------- */

const STOP = new Set(["the", "a", "in", "for", "of", "and", "to", "best", "top"]);
/**
 * Substring-tested against single tokens, as the script did. Saudi and
 * Gurugram are additions: those sections post-date the script.
 */
const GEO =
  /australia|singapore|hong|kong|qatar|oman|kuwait|bahrain|netherlands|switzerland|brazil|czech|jordan|ireland|kenya|uae|dubai|india|mumbai|gurgaon|noida|delhi|pune|bangalore|chennai|hyderabad|saudi|riyadh|jeddah|dammam/;

function tokens(value: string | null | undefined): Set<string> {
  return new Set(
    String(value ?? "")
      .toLowerCase()
      // One city, two spellings; without this /gurgaon/ vs "gurugram" reads as a geo clash.
      .replace(/gurugram/g, "gurgaon")
      .split(/[^a-z0-9]+/)
      .filter((token) => token && !STOP.has(token)),
  );
}

const titleCase = (slug: string) =>
  slug
    .split("-")
    .filter(Boolean)
    .map((word) => (word.toUpperCase() === word ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join(" ");

const boards = (value: string) => value.replace(/\bIb\b/g, "IB").replace(/\bIgcse\b/g, "IGCSE");

/** The query a page intrinsically deserves, read from its own URL. */
export function intrinsicQuery(path: string): string {
  const seg = path.replace(/^\/|\/$/g, "").split("/").filter(Boolean);
  const last = seg[seg.length - 1];
  if (!last) return "IB Gram";
  if (seg.length === 1) return `IB tutor ${titleCase(last)}`; // /australia/
  if (seg[0] === "courses") return `IB ${titleCase(last)} tutor`; // /courses/ib/mathematics/
  if (seg[0] === "programmes") return `IB ${last.toUpperCase()} tutor`; // /programmes/pyp/
  if (seg[0] === "igcse" && seg[1] === "subject") return `IGCSE ${titleCase(last)} tutor`;
  if (seg[0] === "ib-tutors") return `IB tutor in ${titleCase(seg[1] ?? last)}`;
  if (seg[0] === "igcse-tutors") return `IGCSE tutor in ${titleCase(seg[1] ?? last)}`;
  return boards(titleCase(last));
}

/**
 * Is the query Google matched this page to one it can win?
 *
 * Off-topic when the geography clashes (the URL names a place the query does
 * not, or they name different places) or when under a third of the query's
 * words appear in the URL — the script's 0.34.
 */
export function readIntent(path: string, topQuery: string | null): IntentRead {
  const query = tokens(topQuery);
  const url = tokens(path);
  const queryGeo = [...query].filter((token) => GEO.test(token));
  const urlGeo = [...url].filter((token) => GEO.test(token));
  const geoClash =
    (urlGeo.length > 0 && queryGeo.length === 0) ||
    (queryGeo.length > 0 && urlGeo.length > 0 && !queryGeo.some((token) => urlGeo.includes(token)));
  let overlap = 0;
  for (const token of query) if (url.has(token)) overlap++;
  const relevant = !geoClash && overlap / Math.max(query.size, 1) >= 0.34;
  return {
    mode: relevant ? "strengthen" : "re-anchor",
    rankingFor: topQuery,
    targetQuery: relevant && topQuery ? topQuery : intrinsicQuery(path),
  };
}

/* -------------------------------------------------------------------------- */
/* The gate and the arithmetic (problem-pages.mjs)                            */
/* -------------------------------------------------------------------------- */

/** page+query rows grouped by page URL, biggest first. */
export function queriesByPage(pairs: readonly SearchRow[], keep = QUERIES_PER_PAGE): Map<string, PageQuery[]> {
  const grouped = new Map<string, PageQuery[]>();
  for (const row of pairs) {
    const [page, query] = row.keys;
    if (!page || !query) continue;
    const list = grouped.get(page) ?? [];
    list.push({ query, impressions: row.impressions, clicks: row.clicks, position: row.position });
    grouped.set(page, list);
  }
  for (const [page, list] of grouped) {
    grouped.set(page, list.sort((a, b) => b.impressions - a.impressions).slice(0, keep));
  }
  return grouped;
}

const weighted = (rows: ReadonlyArray<{ impressions: number; position: number }>) =>
  rows.reduce((sum, row) => sum + row.position * row.impressions, 0);

/**
 * `pages` is the page dimension alone — authoritative for totals, because the
 * query breakdown drops anonymised queries. `pairs` only supplies the queries.
 */
export function problemPages(
  pages: readonly SearchRow[],
  pairs: readonly SearchRow[],
  options: { minPosition?: number; minImpressions?: number } = {},
): { rows: ProblemPage[]; summary: ProblemSummary } {
  const minPosition = options.minPosition ?? PROBLEM_MIN_POSITION;
  const minImpressions = options.minImpressions ?? PROBLEM_MIN_IMPRESSIONS;
  const queries = queriesByPage(pairs);

  const rows: ProblemPage[] = pages
    .filter((row) => row.keys[0] && row.position >= minPosition && row.impressions >= minImpressions)
    .map((row) => {
      const url = row.keys[0]!;
      const path = pathOf(url);
      const top = queries.get(url) ?? [];
      return {
        url,
        path,
        impressions: row.impressions,
        clicks: row.clicks,
        ctr: row.impressions ? row.clicks / row.impressions : 0,
        position: row.position,
        queries: top,
        intent: readIntent(path, top[0]?.query ?? null),
      };
    })
    .sort((a, b) => b.impressions - a.impressions);

  const siteImpressions = pages.reduce((sum, row) => sum + row.impressions, 0);
  const siteWeighted = weighted(pages);
  const problemImpressions = rows.reduce((sum, row) => sum + row.impressions, 0);
  const problemWeighted = weighted(rows);
  const movedTo = (target: number) =>
    siteImpressions ? (siteWeighted - problemWeighted + problemImpressions * target) / siteImpressions : 0;

  return {
    rows,
    summary: {
      pages: rows.length,
      siteImpressions,
      sitePosition: siteImpressions ? siteWeighted / siteImpressions : 0,
      problemImpressions,
      problemShare: siteImpressions ? problemImpressions / siteImpressions : 0,
      problemPosition: problemImpressions ? problemWeighted / problemImpressions : 0,
      ifMovedTo8: movedTo(8),
      ifMovedTo12: movedTo(12),
    },
  };
}

export type Segment = {
  name: string;
  pages: number;
  impressions: number;
  /** Fraction of the site's impressions. */
  share: number;
  clicks: number;
  ctr: number;
  position: number;
  problemPages: number;
};

/**
 * The impression mix by content set — `daily.mjs`'s segment dilution. Which
 * families of pages supply the impressions, and at what weighted position.
 */
export function segmentMix(
  pages: readonly SearchRow[],
  segmentOf: (url: string) => string,
  problemUrls: ReadonlySet<string>,
): Segment[] {
  const total = pages.reduce((sum, row) => sum + row.impressions, 0);
  const buckets = new Map<string, { pages: number; impressions: number; clicks: number; weighted: number; problems: number }>();
  for (const row of pages) {
    const url = row.keys[0];
    if (!url) continue;
    const name = segmentOf(url);
    const bucket = buckets.get(name) ?? { pages: 0, impressions: 0, clicks: 0, weighted: 0, problems: 0 };
    bucket.pages += 1;
    bucket.impressions += row.impressions;
    bucket.clicks += row.clicks;
    bucket.weighted += row.position * row.impressions;
    if (problemUrls.has(url)) bucket.problems += 1;
    buckets.set(name, bucket);
  }
  return [...buckets]
    .map(([name, b]) => ({
      name,
      pages: b.pages,
      impressions: b.impressions,
      share: total ? b.impressions / total : 0,
      clicks: b.clicks,
      ctr: b.impressions ? b.clicks / b.impressions : 0,
      position: b.impressions ? b.weighted / b.impressions : 0,
      problemPages: b.problems,
    }))
    .sort((a, b) => b.impressions - a.impressions);
}
