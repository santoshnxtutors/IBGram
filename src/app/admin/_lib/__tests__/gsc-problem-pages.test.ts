import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GscResult } from "@/lib/gsc/client";
import type { OwnerIndex } from "@/lib/gsc/page-owner";
import { parseRangeSelection } from "@/lib/gsc/ranges";
import type { SearchRow } from "@/lib/gsc/scoring";

/**
 * The problem-pages loader and the performance loader's new windows. Google,
 * the disk walk and the database are all mocked: what is under test is the
 * shape the board receives.
 */

const searchAnalytics = vi.fn();
const ownerIndex = vi.fn();

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/gsc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gsc/client")>()),
  searchAnalytics: (...args: unknown[]) => searchAnalytics(...args),
  listSitemaps: vi.fn(),
  sitemapUrls: vi.fn(),
  inspectUrl: vi.fn(),
  submitSitemap: vi.fn(),
}));
vi.mock("@/lib/gsc/page-owner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gsc/page-owner")>()),
  ownerIndex: () => ownerIndex(),
}));

const { loadPerformance, loadProblemPages } = await import("../gsc-admin");

const row = (keys: string[], impressions: number, clicks: number, position: number): SearchRow => ({
  keys,
  impressions,
  clicks,
  position,
  ctr: impressions ? clicks / impressions : 0,
});
const ok = <T,>(data: T): GscResult<T> => ({ ok: true, data, fetchedAt: "2026-12-10T00:00:00.000Z", cached: false });
const failed: GscResult<never> = {
  ok: false,
  reason: "rate-limited",
  message: "Search Console is rate-limiting this property.",
  fetchedAt: "2026-12-10T00:00:00.000Z",
};

const PUNE = "https://www.ibgram.com/ib-tutors/pune/";
const BLOG = "https://www.ibgram.com/blog/ib-exams/";
const HOME = "https://www.ibgram.com/";
const PAGES = [row([HOME], 1000, 100, 3), row([PUNE], 300, 1, 28), row([BLOG], 50, 0, 22)];
const PAIRS = [row([PUNE, "ib tutors pune"], 200, 1, 26), row([BLOG, "ib exams"], 40, 0, 21)];
const INDEX: OwnerIndex = new Map([
  ["/ib-tutors/pune/", { file: "src/lib/generated-pages/pages/ib-city.json", pageId: "IBG_PUNE", title: null, primaryKeyword: null }],
]);

beforeEach(() => {
  vi.clearAllMocks();
  ownerIndex.mockResolvedValue(INDEX);
});

describe("loadProblemPages", () => {
  it("asks Google for page and page+query rows over the window it was given", async () => {
    searchAnalytics.mockResolvedValueOnce(ok(PAGES)).mockResolvedValueOnce(ok(PAIRS));
    const selection = parseRangeSelection({ from: "2026-10-01", to: "2026-10-31" }, { now: new Date("2026-12-10T00:00:00Z") });

    await loadProblemPages(selection);

    expect(searchAnalytics.mock.calls.map(([query]) => query)).toEqual([
      expect.objectContaining({ startDate: "2026-10-01", endDate: "2026-10-31", dimensions: ["page"] }),
      expect.objectContaining({ startDate: "2026-10-01", endDate: "2026-10-31", dimensions: ["page", "query"] }),
    ]);
  });

  it("returns each page past the gate with its queries, intent and owner", async () => {
    searchAnalytics.mockResolvedValueOnce(ok(PAGES)).mockResolvedValueOnce(ok(PAIRS));

    const board = await loadProblemPages(90);

    expect(board.failure).toBeNull();
    expect(board.rows.map((r) => r.path)).toEqual(["/ib-tutors/pune/", "/blog/ib-exams/"]);
    expect(board.rows[0]).toMatchObject({
      queries: [{ query: "ib tutors pune" }],
      intent: { mode: "strengthen", targetQuery: "ib tutors pune" },
      owner: { contentSet: "Generated SEO pages", editorHref: "/admin/pages/IBG_PUNE/edit" },
    });
    expect(board.rows[1]?.owner).toMatchObject({ contentSet: "Blog (database)", file: null });
    expect(board.summary).toMatchObject({ pages: 2, problemImpressions: 350 });
    expect(board.segments.map((s) => [s.name, s.problemPages])).toEqual([
      ["Home page", 0],
      ["Generated SEO pages", 1],
      ["Blog (database)", 1],
    ]);
  });

  it("hands a failed page call to the board instead of an empty list", async () => {
    searchAnalytics.mockResolvedValue(failed);
    const board = await loadProblemPages(90);
    expect(board.failure?.reason).toBe("rate-limited");
    expect(board.rows).toEqual([]);
  });

  it("keeps the pages when only the query breakdown fails", async () => {
    searchAnalytics.mockResolvedValueOnce(ok(PAGES)).mockResolvedValueOnce(failed);
    const board = await loadProblemPages(90);
    expect(board.failure).toBeNull();
    expect(board.queryFailure?.reason).toBe("rate-limited");
    expect(board.rows).toHaveLength(2);
    expect(board.rows[0]?.queries).toEqual([]);
  });

  it("falls back to URL sections when the file lookup throws", async () => {
    searchAnalytics.mockResolvedValueOnce(ok(PAGES)).mockResolvedValueOnce(ok(PAIRS));
    ownerIndex.mockRejectedValue(new Error("EACCES"));
    const board = await loadProblemPages(90);
    expect(board.ownerFailure).toContain("EACCES");
    expect(board.rows[0]?.owner).toMatchObject({ contentSet: "IB tutor directory", file: null });
  });
});

describe("loadPerformance — year over year", () => {
  it("queries the year-ago window and compares each day with the same date a year earlier", async () => {
    const selection = parseRangeSelection(
      { from: "2026-11-01", to: "2026-11-02", compare: "year" },
      { now: new Date("2026-12-10T00:00:00Z") },
    );
    searchAnalytics
      .mockResolvedValueOnce(ok([row(["2026-11-01"], 100, 5, 6), row(["2026-11-02"], 120, 6, 6)]))
      .mockResolvedValueOnce(ok([row(["2025-11-01"], 60, 2, 9)]));

    const board = await loadPerformance(selection, "date");

    expect(searchAnalytics.mock.calls[1]?.[0]).toMatchObject({ startDate: "2025-11-01", endDate: "2025-11-02" });
    expect(board.comparison).toBe("year");
    expect(board.comparisonLabel).toContain("a year earlier");
    expect(board.rows[0]).toMatchObject({ key: "2026-11-01", clicksDelta: 3, impressionsDelta: 40, positionDelta: 3 });
    // No row a year before 2 Nov, so it reads as new rather than compared with 1 Nov.
    expect(board.rows[1]).toMatchObject({ key: "2026-11-02", impressionsDelta: 120, positionDelta: null });
  });
});
