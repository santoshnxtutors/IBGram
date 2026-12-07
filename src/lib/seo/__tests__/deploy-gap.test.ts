import { describe, expect, it } from "vitest";

import { findDeployGap, gapBySet, isSeriousGap } from "../deploy-gap";

/**
 * Content in git but absent from the live sitemap is reported.
 *
 * Named by the Phase 9 plan, and it exists because of a real twenty-seven-day
 * failure: the blog rewrite was finished, committed, green, and never
 * deployed. 2,735 internal links pointed at pages the live site had never
 * heard of, and nothing anybody was looking at said so — the repository, the
 * tests and the build were all telling the truth about the wrong machine.
 */

describe("content written and never deployed", () => {
  it("reports a sitemap page the live site does not serve", () => {
    const gap = findDeployGap({
      expected: ["/a/", "/b/", "/c/"],
      live: ["/a/", "/b/"],
    });

    expect(gap.missing).toEqual(["/c/"]);
    expect(gap.matched).toBe(2);
    expect(gap.agreement).toBe(67);
  });

  it("calls a whole undeployed content set what it is", () => {
    // The 27-day shape: everything written, nothing shipped.
    const gap = findDeployGap({
      expected: Array.from({ length: 118 }, (_, i) => `/blog/post-${i}/`),
      live: [],
    });

    expect(gap.missing).toHaveLength(100); // capped for display
    expect(gap.matched).toBe(0);
    expect(gap.agreement).toBe(0);
    expect(gap.verdict).toMatch(/deploy that did not happen/i);
  });

  it("does not describe a handful of stragglers as a failed deploy", () => {
    const gap = findDeployGap({
      expected: Array.from({ length: 200 }, (_, i) => `/p/${i}/`),
      live: Array.from({ length: 198 }, (_, i) => `/p/${i}/`),
    });

    expect(gap.agreement).toBe(99);
    expect(gap.verdict).not.toMatch(/did not happen/i);
    expect(gap.verdict).toMatch(/not evidence that it shipped/i);
  });

  it("says so plainly when everything matches", () => {
    const gap = findDeployGap({ expected: ["/a/", "/b/"], live: ["/a/", "/b/"] });

    expect(gap.missing).toEqual([]);
    expect(gap.stale).toEqual([]);
    expect(gap.agreement).toBe(100);
    expect(gap.verdict).toMatch(/exactly what this checkout publishes/i);
  });
});

describe("the other direction", () => {
  it("reports a live page that is no longer in the sitemap", () => {
    /**
     * Deleted from source and still served. It keeps collecting links and
     * impressions and is invisible to every local check — reporting only the
     * missing direction is how a removed section lives on for a year.
     */
    const gap = findDeployGap({
      expected: ["/a/"],
      live: ["/a/", "/old-section/"],
    });

    expect(gap.stale).toEqual(["/old-section/"]);
    expect(gap.missing).toEqual([]);
  });

  it("does not let stale pages drag down the deploy's score", () => {
    // A deploy that shipped everything AND serves fifty stale pages has
    // deployed correctly and has a separate cleanup problem. Folding them into
    // one number makes a good deploy look partial and trains people to ignore
    // the figure.
    const gap = findDeployGap({
      expected: ["/a/", "/b/"],
      live: ["/a/", "/b/", ...Array.from({ length: 50 }, (_, i) => `/old/${i}/`)],
    });

    expect(gap.agreement).toBe(100);
    expect(gap.stale).toHaveLength(50);
    expect(gap.verdict).toMatch(/Everything is deployed/i);
  });
});

describe("spelling differences are not a gap", () => {
  it("does not report every page as both missing and stale over a trailing slash", () => {
    /**
     * The sitemap writes `/uae/dubai/` and the server answers `/uae/dubai`.
     * Without folding them, this reports the entire site as missing AND the
     * entire site as stale — a result so obviously wrong that the report gets
     * switched off, which is worse than not having it.
     */
    const gap = findDeployGap({
      expected: ["/uae/dubai/", "/uae/abu-dhabi/"],
      live: ["/uae/dubai", "/uae/abu-dhabi"],
    });

    expect(gap.missing).toEqual([]);
    expect(gap.stale).toEqual([]);
    expect(gap.agreement).toBe(100);
  });

  it("matches an absolute live URL against a relative sitemap entry", () => {
    const gap = findDeployGap({
      expected: ["/blog/x/"],
      live: ["https://www.ibgram.com/blog/x/"],
    });

    expect(gap.missing).toEqual([]);
  });

  it("ignores a query string on either side", () => {
    const gap = findDeployGap({ expected: ["/a/"], live: ["/a/?utm_source=sitemap"] });
    expect(gap.missing).toEqual([]);
  });
});

describe("deliberate exceptions", () => {
  it("ignores a path listed as live-only on purpose", () => {
    // A legacy redirect target, for instance — live forever, never in the
    // sitemap, and reporting it every run teaches people to skim the list.
    const gap = findDeployGap({
      expected: ["/a/"],
      live: ["/a/", "/legacy-landing/"],
      ignore: ["/legacy-landing/"],
    });

    expect(gap.stale).toEqual([]);
  });

  it("keeps an ignored path out of the agreement figure", () => {
    const gap = findDeployGap({
      expected: ["/a/", "/draft-only/"],
      live: ["/a/"],
      ignore: ["/draft-only/"],
    });

    expect(gap.expected).toBe(1);
    expect(gap.agreement).toBe(100);
    expect(gap.missing).toEqual([]);
  });
});

describe("edge cases that must not throw", () => {
  it("handles both sides empty without dividing by zero", () => {
    const gap = findDeployGap({ expected: [], live: [] });
    expect(gap.agreement).toBe(100);
    expect(gap.verdict).toMatch(/Nothing to compare/i);
  });

  it("handles a live site that serves nothing", () => {
    const gap = findDeployGap({ expected: ["/a/"], live: [] });
    expect(gap.agreement).toBe(0);
    expect(gap.missing).toEqual(["/a/"]);
  });

  it("de-duplicates a sitemap that lists the same page twice", () => {
    const gap = findDeployGap({ expected: ["/a/", "/a", "/A/"], live: ["/a/"] });
    expect(gap.expected).toBe(1);
    expect(gap.agreement).toBe(100);
  });

  it("drops entries that are not internal paths at all", () => {
    const gap = findDeployGap({
      expected: ["/a/", "mailto:x@y.com", "https://google.com/"],
      live: ["/a/"],
    });
    expect(gap.expected).toBe(1);
    expect(gap.missing).toEqual([]);
  });
});

describe("grouping and severity", () => {
  it("groups a gap by content set, so one deploy is named", () => {
    const grouped = gapBySet(["/blog/a/", "/blog/b/", "/uae/x/"]);

    expect(grouped[0]).toEqual({ set: "blog", count: 2 });
    expect(grouped[1]).toEqual({ set: "uae", count: 1 });
  });

  it("treats a large gap as serious", () => {
    const gap = findDeployGap({
      expected: Array.from({ length: 118 }, (_, i) => `/blog/${i}/`),
      live: [],
    });
    expect(isSeriousGap(gap)).toBe(true);
  });

  it("judges severity on the TRUE count, not the capped display list", () => {
    /**
     * `missing` is truncated so a page can render it. Reading its length to
     * decide severity means a small `limit` turns a gap of thousands into a
     * gap of a few, and the report says "not serious" about a deploy that
     * never happened.
     */
    const gap = findDeployGap({
      expected: Array.from({ length: 400 }, (_, i) => `/p/${i}/`),
      live: Array.from({ length: 100 }, (_, i) => `/p/${i}/`),
      limit: 3,
    });

    expect(gap.missing).toHaveLength(3);
    expect(gap.missingTotal).toBe(300);
    expect(isSeriousGap(gap), "a 300-page gap was dismissed because the list was capped").toBe(true);
  });

  it("treats a perfect deploy as not serious", () => {
    const gap = findDeployGap({ expected: ["/a/"], live: ["/a/"] });
    expect(isSeriousGap(gap)).toBe(false);
  });

  it("treats a couple of stragglers on a big site as not serious", () => {
    // Two paths out of 500 is a race between a sitemap regeneration and a
    // deploy, not an incident.
    const gap = findDeployGap({
      expected: Array.from({ length: 500 }, (_, i) => `/p/${i}/`),
      live: Array.from({ length: 498 }, (_, i) => `/p/${i}/`),
    });

    expect(gap.agreement).toBe(100);
    expect(isSeriousGap(gap)).toBe(false);
  });
});
