import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

const { normalisePath, verdictFor } = await import("../ga4-admin");

/**
 * The two pieces of the GA4 panel that can be wrong without looking wrong.
 *
 * Everything else on that page is a number Google handed us and we printed.
 * These two are judgements this code makes, and each has a failure mode that
 * renders as plausible data:
 *
 *   - **The path join.** GA4 reports `landingPagePlusQueryString`
 *     (`/uae/?utm_source=x`) and Search Console reports an absolute URL on a
 *     domain property (`https://www.ibgram.com/uae/`). If the two sides are not
 *     normalised to one spelling, every row matches nothing, the impressions
 *     and clicks columns are empty, and the page reads as "Search Console has
 *     no data for these pages" rather than "the join is broken". There are
 *     9,556 pages to be silently wrong about.
 *
 *   - **The verdict.** This is the only thing on the screen that tells somebody
 *     what to do. Without floors it labels noise: a page with 2 impressions and
 *     0 sessions is not a tracking fault, and nine thousand false "tracking
 *     gap" rows hide the twenty real ones.
 */

describe("normalisePath", () => {
  it("drops the query string GA4 appends", () => {
    // The actual case: UTM-tagged traffic to a page that also has clean
    // traffic arrives as two GA4 rows for one Search Console row.
    expect(normalisePath("/uae/?utm_source=newsletter")).toBe("/uae/");
    expect(normalisePath("/uae/?utm_source=x&utm_medium=y")).toBe("/uae/");
  });

  it("drops a fragment", () => {
    expect(normalisePath("/uae/#fees")).toBe("/uae/");
  });

  it("settles on one trailing-slash spelling", () => {
    // Search Console returns both forms depending on the property and the
    // redirect; without this, `/uae` and `/uae/` are two rows for one page.
    expect(normalisePath("/uae")).toBe("/uae/");
    expect(normalisePath("/uae/")).toBe("/uae/");
    expect(normalisePath("/uae//")).toBe("/uae/");
  });

  it("keeps the root as the root rather than collapsing it to empty", () => {
    expect(normalisePath("/")).toBe("/");
    expect(normalisePath("")).toBe("/");
    expect(normalisePath("?utm_source=x")).toBe("/");
  });

  it("is idempotent, because both sides of the join run through it", () => {
    for (const input of ["/uae/", "/uae", "/", "/a/b/c?q=1"]) {
      expect(normalisePath(normalisePath(input))).toBe(normalisePath(input));
    }
  });
});

describe("verdictFor", () => {
  it("calls clicks-without-sessions a tracking gap", () => {
    /**
     * The verdict worth the whole page. Google recorded people arriving and
     * GA4 recorded nobody — a redirect, a missing tag or a consent block.
     * It points at engineering, and every other verdict points at writing.
     */
    expect(verdictFor({ sessions: 0, conversions: 0, impressions: 4000, clicks: 120 })).toBe(
      "tracking-gap",
    );
  });

  it("does not call a nearly-unvisited page a tracking gap", () => {
    // 9 clicks and no sessions is sampling noise. Without the floor this
    // verdict lands on thousands of long-tail pages and means nothing.
    expect(verdictFor({ sessions: 0, conversions: 0, impressions: 50, clicks: 9 })).toBe("healthy");
    expect(verdictFor({ sessions: 0, conversions: 0, impressions: 2, clicks: 0 })).toBe("healthy");
  });

  it("calls traffic-without-conversions a page problem", () => {
    expect(verdictFor({ sessions: 240, conversions: 0, impressions: 5000, clicks: 300 })).toBe(
      "page-problem",
    );
  });

  it("requires real traffic before blaming the page", () => {
    // 19 sessions and no enquiry is an ordinary week for a long-tail page.
    expect(verdictFor({ sessions: 19, conversions: 0, impressions: 500, clicks: 25 })).toBe("healthy");
  });

  it("flags a converting page that is barely clicked", () => {
    // 2,000 impressions, 20 clicks (1%), and it still converted. More
    // visibility here is the cheapest win on the site.
    expect(verdictFor({ sessions: 18, conversions: 3, impressions: 2000, clicks: 20 })).toBe(
      "buy-more",
    );
  });

  it("does not flag a converting page that already gets clicked well", () => {
    expect(verdictFor({ sessions: 150, conversions: 9, impressions: 2000, clicks: 160 })).toBe(
      "healthy",
    );
  });

  it("refuses to judge a row with no Search Console data", () => {
    /**
     * `null` means the Search Console half failed or returned no row for this
     * path. Treating it as zero would label every page a tracking gap the
     * moment GSC rate-limits — a screen full of red that means nothing except
     * that Google was busy.
     */
    expect(verdictFor({ sessions: 0, conversions: 0, impressions: null, clicks: null })).toBe(
      "unknown",
    );
    expect(verdictFor({ sessions: 500, conversions: 0, impressions: null, clicks: 20 })).toBe(
      "unknown",
    );
  });

  it("ranks the tracking gap above the page problem when both could apply", () => {
    /**
     * Order matters and this pins it. A page with clicks, no sessions and no
     * conversions satisfies the tracking-gap test; it cannot satisfy the
     * page-problem test (which needs sessions), but a future edit that
     * loosened either threshold could make both true. The tracking gap must
     * win: there is no point rewriting a page whose arrivals are not being
     * recorded.
     */
    expect(verdictFor({ sessions: 0, conversions: 0, impressions: 9000, clicks: 400 })).toBe(
      "tracking-gap",
    );
  });
});
