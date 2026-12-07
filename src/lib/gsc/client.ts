/**
 * The Search Console API, as the console talks to it.
 *
 * Ported from `scripts/gsc/inspect.ts`, which mints a service-account JWT with
 * `node:crypto` and calls the REST endpoints directly. The `googleapis`
 * package is a dependency of this repo and the other scripts use it, but it
 * drags roughly 40MB of generated clients into whatever imports it; the raw
 * path is already proven here and is four functions long.
 *
 * ## Nothing in this file throws
 *
 * Every call returns a `GscResult`. A board that renders an exception as a 500
 * tells the operator nothing; a board that renders an empty table tells them
 * something false. So a failure is a value with a reason and a sentence, and
 * the surfaces render it.
 *
 * ## Quota
 *
 * Search Analytics is generous, URL Inspection is capped at 2,000 calls a day.
 * Reads are cached in-process with their fetch time, and every board shows
 * when the figure it is drawing was last refreshed.
 */

import { GoogleAuthError, clearGoogleTokens, mintGoogleToken } from "@/lib/google/token";

import { loadServiceAccount, resolveSiteProperty } from "./credentials";
import type { SearchRow } from "./scoring";

export type GscFailureReason =
  | "no-credentials"
  | "unauthorised"
  | "rate-limited"
  | "unreachable"
  | "api-error";

export type GscFailure = {
  ok: false;
  reason: GscFailureReason;
  /** A sentence for an operator, not a stack trace. */
  message: string;
  fetchedAt: string;
};

export type GscOk<T> = {
  ok: true;
  data: T;
  /** ISO timestamp of the call this data came from. */
  fetchedAt: string;
  /** True when it was served from the in-process cache. */
  cached: boolean;
};

export type GscResult<T> = GscOk<T> | GscFailure;

export function isGscFailure<T>(result: GscResult<T>): result is GscFailure {
  return result.ok === false;
}

const API = "https://searchconsole.googleapis.com";

/* -------------------------------------------------------------------------- */
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */

const REFUSED =
  "Search Console refused the service account. Check that it is still an owner of the property and that the key has not been rotated.";

/**
 * `HttpError` is kept as a local alias of the shared auth error.
 *
 * `failureFor` below matches on `instanceof HttpError` to turn a 401 into
 * "unauthorised" and a 429 into "rate-limited"; aliasing keeps that mapping
 * working unchanged now that the signing lives in `@/lib/google/token`.
 */
const HttpError = GoogleAuthError;

/** Writes need the full scope; reads are fine with read-only. */
const SCOPE = "https://www.googleapis.com/auth/webmasters";

async function accessToken(): Promise<string | null> {
  const credential = await loadServiceAccount();
  if (!credential) return null;
  // The cache now lives with the signing, keyed by scope AND signing identity,
  // so a rotated credential takes effect immediately instead of after 55
  // minutes of serving the previous key's token.
  return mintGoogleToken(credential.account, SCOPE, REFUSED);
}

/* -------------------------------------------------------------------------- */
/* Cache                                                                      */
/* -------------------------------------------------------------------------- */

type Entry = { value: unknown; fetchedAt: number };
const cache = new Map<string, Entry>();

/** Ten minutes. The data itself is three days old; a fresher cache buys nothing. */
const DEFAULT_TTL_MS = 10 * 60_000;

export function clearGscCache(): void {
  cache.clear();
  clearGoogleTokens();
}

function failureFor(error: unknown): GscFailure {
  const fetchedAt = new Date().toISOString();
  if (error instanceof HttpError) {
    // The sentence comes from where the refusal was raised, because "the key
    // is malformed" and "the account lost owner access" need different people
    // to do different things.
    if (error.status === 401 || error.status === 403) {
      return { ok: false, reason: "unauthorised", message: error.message, fetchedAt };
    }
    if (error.status === 429) {
      return {
        ok: false,
        reason: "rate-limited",
        message: "Search Console is rate-limiting this property. The figures below will refresh once the quota resets.",
        fetchedAt,
      };
    }
    return { ok: false, reason: "api-error", message: error.message, fetchedAt };
  }
  return {
    ok: false,
    reason: "unreachable",
    message: `Search Console could not be reached: ${error instanceof Error ? error.message : String(error)}.`,
    fetchedAt,
  };
}

async function call<T>(
  key: string | null,
  ttlMs: number,
  run: (token: string) => Promise<T>,
): Promise<GscResult<T>> {
  if (key) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.fetchedAt < ttlMs) {
      return { ok: true, data: hit.value as T, fetchedAt: new Date(hit.fetchedAt).toISOString(), cached: true };
    }
  }

  try {
    const token = await accessToken();
    if (!token) {
      return {
        ok: false,
        reason: "no-credentials",
        message:
          "No Search Console credential is configured. Set GSC_SERVICE_ACCOUNT_JSON, or keep the service-account key readable at the repo root, until the integrations store holds it.",
        fetchedAt: new Date().toISOString(),
      };
    }
    const data = await run(token);
    const fetchedAt = Date.now();
    if (key) cache.set(key, { value: data, fetchedAt });
    return { ok: true, data, fetchedAt: new Date(fetchedAt).toISOString(), cached: false };
  } catch (error) {
    // A token minted before a key rotation fails once and then keeps failing;
    // dropping it means the next request re-mints rather than inheriting it.
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) clearGoogleTokens();
    return failureFor(error);
  }
}

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new HttpError(response.status, REFUSED);
    const text = await response.text().catch(() => "");
    throw new HttpError(
      response.status,
      `Search Console answered ${response.status}${text ? `: ${text.slice(0, 200)}` : "."}`,
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/* -------------------------------------------------------------------------- */
/* Search Analytics                                                           */
/* -------------------------------------------------------------------------- */

export type SearchAnalyticsQuery = {
  startDate: string;
  endDate: string;
  dimensions: string[];
  rowLimit?: number;
  /** `final` excludes the last unsettled days; `all` includes them. */
  dataState?: "all" | "final";
  dimensionFilterGroups?: unknown[];
};

const PAGE_SIZE = 25_000;

/**
 * One query, paged to exhaustion like `queries.mjs` does.
 *
 * `maxRows` is a real ceiling and not a suggestion: 2,219 Mumbai URLs and
 * 2,654 UAE URLs crossed with queries is six figures of rows, and a board
 * that tries to hold all of them in a server component is a board that times
 * out. Callers that cap SAY SO on screen.
 */
export async function searchAnalytics(
  query: SearchAnalyticsQuery,
  options: { maxRows?: number; ttlMs?: number } = {},
): Promise<GscResult<SearchRow[]>> {
  const maxRows = options.maxRows ?? 25_000;
  const site = await resolveSiteProperty();
  const key = `sa:${site}:${JSON.stringify(query)}:${maxRows}`;

  return call(key, options.ttlMs ?? DEFAULT_TTL_MS, async (token) => {
    const rows: SearchRow[] = [];
    for (let startRow = 0; rows.length < maxRows; startRow += PAGE_SIZE) {
      const body = await request<{ rows?: SearchRow[] }>(
        token,
        `/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
        {
          method: "POST",
          body: JSON.stringify({
            startDate: query.startDate,
            endDate: query.endDate,
            dimensions: query.dimensions,
            rowLimit: Math.min(PAGE_SIZE, maxRows - rows.length),
            startRow,
            dataState: query.dataState ?? "all",
            ...(query.dimensionFilterGroups ? { dimensionFilterGroups: query.dimensionFilterGroups } : {}),
          }),
        },
      );
      const batch = body.rows ?? [];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return rows.slice(0, maxRows);
  });
}

/* -------------------------------------------------------------------------- */
/* Sitemaps                                                                   */
/* -------------------------------------------------------------------------- */

export type SitemapRow = {
  path: string;
  lastSubmitted: string | null;
  lastDownloaded: string | null;
  isPending: boolean;
  isSitemapsIndex: boolean;
  errors: number;
  warnings: number;
  submitted: number;
  indexed: number;
};

type RawSitemap = {
  path?: string;
  lastSubmitted?: string;
  lastDownloaded?: string;
  isPending?: boolean;
  isSitemapsIndex?: boolean;
  errors?: string | number;
  warnings?: string | number;
  contents?: Array<{ type?: string; submitted?: string | number; indexed?: string | number }>;
};

const count = (value: string | number | undefined): number => Number(value ?? 0) || 0;

export async function listSitemaps(options: { ttlMs?: number } = {}): Promise<GscResult<SitemapRow[]>> {
  const site = await resolveSiteProperty();
  return call(`sitemaps:${site}`, options.ttlMs ?? 5 * 60_000, async (token) => {
    const body = await request<{ sitemap?: RawSitemap[] }>(
      token,
      `/webmasters/v3/sites/${encodeURIComponent(site)}/sitemaps`,
    );
    return (body.sitemap ?? [])
      .map((row): SitemapRow => {
        const web = (row.contents ?? []).find((entry) => entry.type === "web") ?? row.contents?.[0] ?? {};
        return {
          path: row.path ?? "",
          lastSubmitted: row.lastSubmitted ?? null,
          lastDownloaded: row.lastDownloaded ?? null,
          isPending: Boolean(row.isPending),
          isSitemapsIndex: Boolean(row.isSitemapsIndex),
          errors: count(row.errors),
          warnings: count(row.warnings),
          submitted: count(web.submitted),
          indexed: count(web.indexed),
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  });
}

/** A write. Never cached, and it invalidates the sitemap listing. */
export async function submitSitemap(feedpath: string): Promise<GscResult<true>> {
  const site = await resolveSiteProperty();
  const result = await call(null, 0, async (token) => {
    await request<void>(
      token,
      `/webmasters/v3/sites/${encodeURIComponent(site)}/sitemaps/${encodeURIComponent(feedpath)}`,
      { method: "PUT" },
    );
    return true as const;
  });
  cache.delete(`sitemaps:${site}`);
  return result;
}

/* -------------------------------------------------------------------------- */
/* URL Inspection                                                             */
/* -------------------------------------------------------------------------- */

export type Inspection = {
  url: string;
  /** Google's own words, e.g. "Submitted and indexed". */
  coverageState: string;
  verdict: string;
  robotsTxtState: string | null;
  indexingState: string | null;
  /**
   * When Google LAST LOOKED. Everything else in this record is the state at
   * that moment, which is why `scripts/gsc/inspect.ts` warns in its header
   * that a page can sit in "Excluded by noindex" for months after the fix
   * shipped. The boards print this next to the verdict for that reason.
   */
  lastCrawlTime: string | null;
  googleCanonical: string | null;
  userCanonical: string | null;
  pageFetchState: string | null;
  mobileUsable: boolean | null;
  richResults: string[];
  inspectionLink: string | null;
};

type RawInspection = {
  inspectionResult?: {
    inspectionResultLink?: string;
    indexStatusResult?: {
      verdict?: string;
      coverageState?: string;
      robotsTxtState?: string;
      indexingState?: string;
      lastCrawlTime?: string;
      googleCanonical?: string;
      userCanonical?: string;
      pageFetchState?: string;
    };
    mobileUsabilityResult?: { verdict?: string };
    richResultsResult?: { detectedItems?: Array<{ richResultType?: string }> };
  };
};

export async function inspectUrl(
  url: string,
  options: { ttlMs?: number } = {},
): Promise<GscResult<Inspection>> {
  const site = await resolveSiteProperty();
  // An hour: an inspection costs quota and Google's answer changes on its own
  // crawl schedule, not on ours.
  return call(`inspect:${site}:${url}`, options.ttlMs ?? 60 * 60_000, async (token) => {
    const body = await request<RawInspection>(token, `/v1/urlInspection/index:inspect`, {
      method: "POST",
      body: JSON.stringify({ inspectionUrl: url, siteUrl: site, languageCode: "en-US" }),
    });
    const index = body.inspectionResult?.indexStatusResult ?? {};
    return {
      url,
      coverageState: index.coverageState ?? "Unknown",
      verdict: index.verdict ?? "VERDICT_UNSPECIFIED",
      robotsTxtState: index.robotsTxtState ?? null,
      indexingState: index.indexingState ?? null,
      lastCrawlTime: index.lastCrawlTime ?? null,
      googleCanonical: index.googleCanonical ?? null,
      userCanonical: index.userCanonical ?? null,
      pageFetchState: index.pageFetchState ?? null,
      mobileUsable:
        body.inspectionResult?.mobileUsabilityResult?.verdict === undefined
          ? null
          : body.inspectionResult.mobileUsabilityResult.verdict === "PASS",
      richResults: (body.inspectionResult?.richResultsResult?.detectedItems ?? [])
        .map((item) => item.richResultType)
        .filter((value): value is string => Boolean(value)),
      inspectionLink: body.inspectionResult?.inspectionResultLink ?? null,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* The live sitemap                                                           */
/* -------------------------------------------------------------------------- */

const LOC = /<loc>([^<]+)<\/loc>/g;

async function locsOf(url: string): Promise<{ xml: string; locs: string[] }> {
  const response = await fetch(url, {
    headers: { "user-agent": "IBGram-Console" },
    cache: "no-store",
  });
  if (!response.ok) throw new HttpError(response.status, `${url} answered ${response.status}.`);
  const xml = await response.text();
  return { xml, locs: [...xml.matchAll(LOC)].map((match) => match[1]!) };
}

/**
 * Every URL the site currently publishes, one level of sitemap index deep.
 *
 * Read from the site rather than from Search Console deliberately: the point
 * of comparing them is that they disagree, and `sitemap-lag.mjs` exists
 * because a stale Google-side count has to be attributed to a specific child.
 * This is that script's `live()` helper, following the index.
 */
export async function sitemapUrls(options: { limit?: number; ttlMs?: number } = {}): Promise<GscResult<string[]>> {
  const limit = options.limit ?? 20_000;
  const origin = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://www.ibgram.com").replace(/\/+$/, "");
  const key = `sitemap-urls:${origin}:${limit}`;
  const ttl = options.ttlMs ?? 30 * 60_000;

  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < ttl) {
    return { ok: true, data: hit.value as string[], fetchedAt: new Date(hit.fetchedAt).toISOString(), cached: true };
  }

  try {
    const root = await locsOf(`${origin}/sitemap.xml`);
    let urls = root.locs;
    if (/<sitemapindex/i.test(root.xml)) {
      urls = [];
      // Twelve children is already more than this property has; the cap is
      // there so a sitemap index that accidentally points at itself cannot
      // turn a page render into an unbounded crawl.
      for (const child of root.locs.slice(0, 12)) {
        if (urls.length >= limit) break;
        try {
          urls.push(...(await locsOf(child)).locs);
        } catch {
          // One unreachable child must not lose the other eight.
        }
      }
    }
    const data = urls.slice(0, limit);
    const fetchedAt = Date.now();
    cache.set(key, { value: data, fetchedAt });
    return { ok: true, data, fetchedAt: new Date(fetchedAt).toISOString(), cached: false };
  } catch (error) {
    return failureFor(error);
  }
}
