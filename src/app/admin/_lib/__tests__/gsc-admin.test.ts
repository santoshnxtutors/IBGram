import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GscResult } from "@/lib/gsc/client";
import { siteOrigin } from "@/lib/gsc/credentials";
import type { SearchRow } from "@/lib/gsc/scoring";

/**
 * The loaders' two jobs: hand a failure to the board instead of throwing, and
 * never let a secondary failure take a working board down with it.
 *
 * The client is mocked because the point is the SHAPE the board receives, not
 * Google — `src/lib/gsc/__tests__/client.test.ts` covers the wire.
 */

const searchAnalytics = vi.fn();
const listSitemaps = vi.fn();
const sitemapUrls = vi.fn();

vi.mock("@/lib/gsc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gsc/client")>()),
  searchAnalytics: (...args: unknown[]) => searchAnalytics(...args),
  listSitemaps: (...args: unknown[]) => listSitemaps(...args),
  sitemapUrls: (...args: unknown[]) => sitemapUrls(...args),
  inspectUrl: vi.fn(),
  submitSitemap: vi.fn(),
}));

const { isMigrationMissing, loadPerformance, loadSitemaps, normaliseUrl } = await import("../gsc-admin");

const row = (key: string, impressions: number, clicks: number, position: number): SearchRow => ({
  keys: [key],
  impressions,
  clicks,
  position,
  ctr: impressions ? clicks / impressions : 0,
});

const ok = <T,>(data: T): GscResult<T> => ({
  ok: true,
  data,
  fetchedAt: "2026-11-14T00:00:00.000Z",
  cached: false,
});

const failed = (reason: "unauthorised" | "rate-limited" = "rate-limited"): GscResult<never> => ({
  ok: false,
  reason,
  message: "Search Console is rate-limiting this property.",
  fetchedAt: "2026-11-14T00:00:00.000Z",
});

beforeEach(() => {
  vi.clearAllMocks();
  sitemapUrls.mockResolvedValue(ok<string[]>([]));
});

describe("isMigrationMissing", () => {
  it("recognises the typed Prisma codes", () => {
    expect(isMigrationMissing({ code: "P2021" })).toBe(true);
    expect(isMigrationMissing({ code: "P2022" })).toBe(true);
  });

  /**
   * The branch that matters. A raw query against a missing table does NOT
   * surface as P2021: Prisma reports P2010 and puts the SQLSTATE in
   * `meta.code`, so the predicate in access.ts — which reads `error.code`
   * only — returns false for every error this file can actually produce.
   */
  it("recognises a RAW query's missing relation, which arrives as P2010 + meta.code", () => {
    expect(isMigrationMissing({ code: "P2010", meta: { code: "42P01" } })).toBe(true);
    expect(isMigrationMissing({ code: "P2010", meta: { code: "42703" } })).toBe(true);
  });

  it("looks through a wrapped cause", () => {
    expect(isMigrationMissing({ code: "P2010", cause: { code: "42P01" } })).toBe(true);
  });

  /**
   * The direction that would be dangerous to get wrong. If a dropped
   * connection or a permissions error read as "the migration has not run",
   * the board would calmly tell somebody to apply a migration that is
   * already applied, and the real outage would go unreported.
   */
  it("says no to every other failure", () => {
    expect(isMigrationMissing(new Error("Can't reach database server"))).toBe(false);
    expect(isMigrationMissing({ code: "P1001" })).toBe(false);
    expect(isMigrationMissing({ code: "P2002" })).toBe(false);
    expect(isMigrationMissing({ message: "relation GscIndexRequest does not exist" })).toBe(false);
    expect(isMigrationMissing(null)).toBe(false);
    expect(isMigrationMissing("42P01")).toBe(false);
  });
});

describe("normaliseUrl", () => {
  // Read rather than hardcoded: a developer .env points NEXT_PUBLIC_SITE_URL
  // at localhost, and asserting the production origin here would fail on
  // every machine that has one.
  it("resolves a path against the public site", () => {
    expect(normaliseUrl("/uae/")).toBe(`${siteOrigin()}/uae/`);
    expect(normaliseUrl("uae/")).toBe(`${siteOrigin()}/uae/`);
  });

  it("keeps a full URL whatever host it names", () => {
    expect(normaliseUrl("https://www.ibgram.com/mumbai/")).toBe("https://www.ibgram.com/mumbai/");
  });

  it("refuses blanks and anything with a space in it", () => {
    expect(normaliseUrl("")).toBeNull();
    expect(normaliseUrl("   ")).toBeNull();
    expect(normaliseUrl("not a url")).toBeNull();
    expect(normaliseUrl("http://[bad")).toBeNull();
  });
});

describe("loadPerformance", () => {
  it("passes a fatal failure to the board instead of throwing", async () => {
    searchAnalytics.mockResolvedValue(failed("unauthorised"));

    const board = await loadPerformance(28, "page");

    expect(board.failure?.reason).toBe("unauthorised");
    expect(board.rows).toEqual([]);
    expect(board.totals.impressions).toBe(0);
  });

  /**
   * The regression this test exists for.
   *
   * The first version folded both calls into one `failure` field, so a 429 on
   * the COMPARISON window rendered a failure notice over an empty table —
   * throwing away a perfectly good current period in order to report the
   * garnish. The two have to stay separate.
   */
  it("keeps the board when only the comparison window fails", async () => {
    searchAnalytics
      .mockResolvedValueOnce(ok([row("https://www.ibgram.com/uae/", 100, 4, 6)]))
      .mockResolvedValueOnce(failed("rate-limited"));

    const board = await loadPerformance(28, "page");

    expect(board.failure).toBeNull();
    expect(board.comparisonFailure?.reason).toBe("rate-limited");
    expect(board.rows).toHaveLength(1);
    expect(board.totals.impressions).toBe(100);
  });

  it("reads a move up the page as a positive delta", async () => {
    searchAnalytics
      .mockResolvedValueOnce(ok([row("https://www.ibgram.com/uae/", 100, 4, 4)]))
      .mockResolvedValueOnce(ok([row("https://www.ibgram.com/uae/", 80, 1, 9)]));

    const board = await loadPerformance(28, "page");

    expect(board.rows[0]).toMatchObject({
      label: "/uae/",
      clicksDelta: 3,
      impressionsDelta: 20,
      positionDelta: 5,
    });
  });

  it("splits brand from non-brand on the query dimension only", async () => {
    searchAnalytics
      .mockResolvedValueOnce(ok([row("ibgram", 50, 40, 1), row("ib tutor dubai", 200, 2, 7)]))
      .mockResolvedValueOnce(ok([]));

    const byQuery = await loadPerformance(28, "query");
    expect(byQuery.brand?.brand.clicks).toBe(40);
    expect(byQuery.brand?.nonBrand.clicks).toBe(2);

    searchAnalytics.mockResolvedValue(ok([row("https://www.ibgram.com/", 10, 1, 3)]));
    expect((await loadPerformance(28, "page")).brand).toBeNull();
  });

  it("says a long list is capped rather than presenting 200 rows as all of them", async () => {
    const many = Array.from({ length: 260 }, (_, index) =>
      row(`https://www.ibgram.com/p-${index}/`, 1000 - index, 1, 5),
    );
    searchAnalytics.mockResolvedValueOnce(ok(many)).mockResolvedValueOnce(ok([]));

    const board = await loadPerformance(28, "page");

    expect(board.rows).toHaveLength(200);
    expect(board.capped).toBe(true);
    expect(board.totalRows).toBe(260);
    // 260 rows is a display cap, not a truncated fetch. Claiming otherwise
    // would put a "these numbers are a floor" warning on every normal board
    // and train everyone to ignore it.
    expect(board.atCeiling).toBe(false);
  });

  it("admits the totals are a floor when the fetch hit its ceiling", async () => {
    /**
     * The defect this covers was invisible on screen and wrong in the number
     * an operator would report upward.
     *
     * `loadPerformance` asks for at most `ROW_CEILING` (10,000) rows and then
     * sums them into `totals`. When Google has more than that, the client
     * slices to the ceiling, `aggregate()` adds up a truncated set, and the
     * page printed the result as **Total clicks** with a `CapNote` reading
     * "Showing the top 200 of 10,000 page rows" — which asserts that 10,000
     * *is* the total.
     *
     * This is not a hypothetical ceiling. The site has 9,556 SEO pages, so a
     * page- or query-dimension board over a 90-day window reaches 10,000 rows
     * in ordinary use, and the board was most wrong exactly when it was being
     * used for the biggest decisions.
     */
    const ceiling = Array.from({ length: 10_000 }, (_, index) =>
      row(`https://www.ibgram.com/p-${index}/`, 10, 1, 5),
    );
    searchAnalytics.mockResolvedValueOnce(ok(ceiling)).mockResolvedValueOnce(ok([]));

    const board = await loadPerformance(28, "page");

    expect(board.atCeiling, "a fetch that filled its ceiling was reported as complete").toBe(true);
    expect(board.capped).toBe(true);
    // The totals are still returned — a floor is more useful than nothing.
    // The flag is what stops them being read as exact.
    expect(board.totals.impressions).toBe(100_000);
  });
});

/**
 * The three terminal scripts the board replaces: `page-queries.mjs` (one
 * page's queries), `daily.mjs` (the day-by-day trend) and `www-split.mjs`.
 */
describe("loadPerformance — drilldown, daily trend and host split", () => {
  it("narrows BOTH windows to the one URL, or the deltas compare a page with the whole site", async () => {
    searchAnalytics.mockResolvedValue(ok([row("ib tutor dubai", 40, 2, 6)]));

    const board = await loadPerformance(28, "query", "https://www.ibgram.com/uae/");

    expect(searchAnalytics).toHaveBeenCalledTimes(2);
    for (const [query] of searchAnalytics.mock.calls) {
      expect(query).toMatchObject({
        dimensions: ["query"],
        dimensionFilterGroups: [
          { filters: [{ dimension: "page", operator: "equals", expression: "https://www.ibgram.com/uae/" }] },
        ],
      });
    }
    expect(board.page).toBe("https://www.ibgram.com/uae/");
    expect(board.rows[0]?.key).toBe("ib tutor dubai");
  });

  it("sends no filter without a page", async () => {
    searchAnalytics.mockResolvedValue(ok([]));

    await loadPerformance(28, "query");

    expect(searchAnalytics.mock.calls[0]?.[0]).not.toHaveProperty("dimensionFilterGroups");
  });

  it("orders days by date and compares each with the day a window earlier, not with nothing", async () => {
    searchAnalytics
      .mockResolvedValueOnce(ok([row("2026-11-08", 100, 5, 6), row("2026-11-07", 300, 9, 5)]))
      // Seven days earlier on a 7-day window: the same weekday, the same slot.
      .mockResolvedValueOnce(ok([row("2026-11-01", 80, 2, 8), row("2026-10-31", 300, 9, 5)]));

    const board = await loadPerformance(7, "date");

    expect(board.rows.map((r) => r.key)).toEqual(["2026-11-07", "2026-11-08"]);
    expect(board.rows[1]).toMatchObject({ clicksDelta: 3, impressionsDelta: 20, positionDelta: 2 });
    expect(board.rows[1]?.label).toContain("8 Nov 2026");
    expect(board.hosts).toBeNull();
  });

  it("splits the page rows by host, with the window before for direction", async () => {
    searchAnalytics
      .mockResolvedValueOnce(
        ok([
          row("https://www.ibgram.com/uae/", 300, 6, 5),
          row("https://www.ibgram.com/mumbai/", 100, 1, 9),
          row("https://ibgram.com/uae/", 50, 0, 20),
        ]),
      )
      .mockResolvedValueOnce(ok([row("https://ibgram.com/uae/", 400, 2, 18)]));

    const board = await loadPerformance(28, "page");

    expect(board.hosts).toEqual([
      expect.objectContaining({ host: "www.ibgram.com", pages: 2, totals: expect.objectContaining({ impressions: 400 }) }),
      expect.objectContaining({
        host: "ibgram.com",
        pages: 1,
        totals: expect.objectContaining({ impressions: 50 }),
        previous: expect.objectContaining({ impressions: 400 }),
      }),
    ]);
    // www's weighted position: (300*5 + 100*9) / 400.
    expect(board.hosts?.[0]?.totals.position).toBe(6);
  });
});

describe("loadSitemaps", () => {
  it("hands the failure through rather than reporting an empty property", async () => {
    listSitemaps.mockResolvedValue(failed("unauthorised"));

    const board = await loadSitemaps();

    expect(board.failure?.reason).toBe("unauthorised");
    expect(board.rows).toEqual([]);
  });

  it("sums the children apart from the index, which is the whole lag check", async () => {
    listSitemaps.mockResolvedValue(
      ok([
        { path: "https://x/sitemap.xml", isSitemapsIndex: true, submitted: 6784, indexed: 0, errors: 0, warnings: 0, lastSubmitted: null, lastDownloaded: null, isPending: false },
        { path: "https://x/sitemap-uae.xml", isSitemapsIndex: false, submitted: 2654, indexed: 0, errors: 0, warnings: 0, lastSubmitted: null, lastDownloaded: null, isPending: false },
        { path: "https://x/sitemap-mumbai.xml", isSitemapsIndex: false, submitted: 2219, indexed: 0, errors: 0, warnings: 0, lastSubmitted: null, lastDownloaded: null, isPending: false },
      ]),
    );

    const board = await loadSitemaps();

    expect(board.index?.submitted).toBe(6784);
    // Counting the index into the child sum would make the two always agree
    // and the lag check would never fire.
    expect(board.childSubmitted).toBe(4873);
  });
});
