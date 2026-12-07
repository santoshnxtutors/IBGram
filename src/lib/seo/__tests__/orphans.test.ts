import { describe, expect, it } from "vitest";

import { findOrphans, normalisePath, worstSet } from "../orphans";

/**
 * The orphan detector finds zero-inbound-link pages and ignores intentionally
 * excluded ones.
 *
 * Named by the Phase 9 plan. It matters because it is the actual diagnosis for
 * this site's indexing problem: Search Console reports thousands of URLs as
 * "Discovered – currently not indexed", the sitemap is clean and the server
 * answers 200 — and the pages that go unindexed are the ones **nothing links
 * to**. Google found them in a sitemap, saw nothing else pointing at them, and
 * spent its crawl budget elsewhere.
 */

describe("normalising a path", () => {
  it("treats the two trailing-slash spellings as one page", () => {
    /**
     * The failure that would make this whole report useless rather than merely
     * wrong: this site's sitemap uses a trailing slash and its internal links
     * frequently do not. Without folding them, almost every page looks like an
     * orphan and the number means nothing.
     */
    expect(normalisePath("/uae/dubai")).toBe(normalisePath("/uae/dubai/"));
  });

  it("strips our own origin, so an absolute self-link still counts", () => {
    // A page linked only by its absolute URL is not an orphan, and reporting
    // it as one sends somebody adding links that already exist.
    expect(normalisePath("https://www.ibgram.com/uae/dubai/")).toBe("/uae/dubai/");
  });

  it("drops the query and the fragment", () => {
    expect(normalisePath("/blog/post/?utm_source=x")).toBe("/blog/post/");
    expect(normalisePath("/blog/post/#section")).toBe("/blog/post/");
  });

  it("refuses anything that is not an inbound link to one of our pages", () => {
    for (const junk of [
      "https://google.com/",
      "mailto:hi@example.com",
      "tel:+911234567890",
      "#top",
      "",
      "   ",
      null,
      undefined,
    ]) {
      expect(normalisePath(junk as string), `${junk} was treated as a link`).toBeNull();
    }
  });

  it("folds case, because a URL is not case-sensitive to a crawler here", () => {
    expect(normalisePath("/UAE/Dubai/")).toBe("/uae/dubai/");
  });
});

describe("finding orphans", () => {
  it("reports a sitemap page nothing links to", () => {
    const report = findOrphans({
      sitemap: ["/a/", "/b/", "/c/"],
      // A page that links OUT is not thereby linked TO. /a/ needs its own
      // inbound link or it is an orphan too — which the first version of this
      // fixture got wrong.
      links: [
        { from: "/hub/", hrefs: ["/a/"] },
        { from: "/a/", hrefs: ["/b/"] },
      ],
    });

    expect(report.orphans).toEqual(["/c/"]);
    expect(report.total).toBe(3);
  });

  it("does NOT let a page rescue itself with a self-link", () => {
    /**
     * Every template emits its own URL somewhere — a canonical tag, a
     * breadcrumb, a language switcher. Counting those would report zero
     * orphans on a site made entirely of them, which is the most confident
     * possible way to be wrong.
     */
    const report = findOrphans({
      sitemap: ["/lonely/"],
      links: [{ from: "/lonely/", hrefs: ["/lonely/", "/lonely"] }],
    });

    expect(report.orphans).toEqual(["/lonely/"]);
  });

  it("counts a link that differs only by trailing slash", () => {
    const report = findOrphans({
      sitemap: ["/uae/dubai/"],
      links: [{ from: "/uae/", hrefs: ["/uae/dubai"] }],
    });

    expect(report.orphans).toEqual([]);
  });

  it("ignores intentionally excluded pages", () => {
    // Named by the plan. A thank-you page or a legal notice is deliberately
    // unlinked, and reporting it every run teaches people to ignore the list.
    const report = findOrphans({
      sitemap: ["/a/", "/thank-you/"],
      links: [],
      excluded: ["/thank-you/"],
    });

    expect(report.orphans).toEqual(["/a/"]);
    // The excluded page is also out of the totals, so the percentages are
    // about pages somebody could actually fix.
    expect(report.total).toBe(2);
    expect(report.bySet.find((s) => s.set === "thank-you")).toBeUndefined();
  });

  it("matches an exclusion written in a different spelling", () => {
    const report = findOrphans({
      sitemap: ["/thank-you/"],
      links: [],
      excluded: ["https://www.ibgram.com/Thank-You"],
    });

    expect(report.orphans).toEqual([]);
  });

  it("ignores links to pages that are not in the sitemap", () => {
    // An inbound link to a page we do not publish says nothing about orphans.
    const report = findOrphans({
      sitemap: ["/a/"],
      links: [{ from: "/x/", hrefs: ["/not-in-sitemap/"] }],
    });

    expect(report.orphans).toEqual(["/a/"]);
  });

  it("reports nothing when everything is linked", () => {
    const report = findOrphans({
      sitemap: ["/a/", "/b/"],
      links: [
        { from: "/b/", hrefs: ["/a/"] },
        { from: "/a/", hrefs: ["/b/"] },
      ],
    });

    expect(report.orphans).toEqual([]);
  });

  it("survives an empty sitemap without dividing by zero", () => {
    const report = findOrphans({ sitemap: [], links: [] });
    expect(report.orphans).toEqual([]);
    expect(report.total).toBe(0);
    expect(report.bySet).toEqual([]);
  });

  it("de-duplicates a sitemap that lists the same page twice", () => {
    const report = findOrphans({ sitemap: ["/a/", "/a", "/A/"], links: [] });
    expect(report.total).toBe(1);
    expect(report.orphans).toEqual(["/a/"]);
  });
});

describe("grouping by set", () => {
  it("groups by first path segment so one template fix is visible", () => {
    /**
     * A flat list of four thousand orphans is not actionable. "/uae/ is 94%
     * orphaned" is — it says one template stopped emitting its links, and
     * fixing that template fixes every page under it at once.
     */
    const report = findOrphans({
      sitemap: ["/uae/a/", "/uae/b/", "/uae/c/", "/blog/x/", "/blog/y/"],
      links: [{ from: "/home/", hrefs: ["/blog/x/", "/blog/y/"] }],
    });

    const uae = report.bySet.find((s) => s.set === "uae")!;
    expect(uae.total).toBe(3);
    expect(uae.orphans).toBe(3);
    expect(uae.percent).toBe(100);

    const blog = report.bySet.find((s) => s.set === "blog")!;
    expect(blog.orphans).toBe(0);
    expect(blog.percent).toBe(0);
  });

  it("calls a root-level page '(root)' rather than an empty string", () => {
    const report = findOrphans({ sitemap: ["/"], links: [] });
    expect(report.bySet[0]!.set).toBe("(root)");
  });
});

describe("which set to fix first", () => {
  it("ranks by percentage, not by count", () => {
    /**
     * A set of 3,000 pages with 40 orphans is healthier than a set of 50 with
     * 45. Ranking by raw count puts the big healthy set first and hides the
     * broken one — which is how a template that emits no links at all goes
     * unnoticed for a month.
     */
    const report = findOrphans({
      sitemap: [
        ...Array.from({ length: 50 }, (_, i) => `/small/${i}/`),
        ...Array.from({ length: 300 }, (_, i) => `/big/${i}/`),
      ],
      links: [
        // 5 of 50 small linked  -> 45 orphans, 90%
        // 200 of 300 big linked  -> 100 orphans, 33%
        // `big` therefore has MORE orphans and is the healthier set, which is
        // the whole point of ranking by percentage.
        { from: "/hub/", hrefs: Array.from({ length: 5 }, (_, i) => `/small/${i}/`) },
        { from: "/hub2/", hrefs: Array.from({ length: 200 }, (_, i) => `/big/${i}/`) },
      ],
    });

    const worst = worstSet(report)!;
    expect(worst.set).toBe("small");
    expect(worst.percent).toBe(90);

    // `big` has more orphans in absolute terms, and is NOT the one to fix.
    expect(report.bySet.find((s) => s.set === "big")!.orphans).toBeGreaterThan(worst.orphans);
  });

  it("ignores a set too small to draw a conclusion from", () => {
    const report = findOrphans({ sitemap: ["/tiny/a/"], links: [] });
    expect(worstSet(report, 20)).toBeNull();
  });

  it("returns null when nothing is orphaned", () => {
    const report = findOrphans({
      sitemap: Array.from({ length: 30 }, (_, i) => `/set/${i}/`),
      links: [{ from: "/hub/", hrefs: Array.from({ length: 30 }, (_, i) => `/set/${i}/`) }],
    });
    expect(worstSet(report)).toBeNull();
  });
});
