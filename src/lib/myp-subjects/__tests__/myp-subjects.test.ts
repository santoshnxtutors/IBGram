import { describe, expect, it } from "vitest";
import { getMypSubjectPage, getMypSubjectSitemapEntries, liveMypSubjectSlugs, mypSubjectCatalog, mypSubjectLinksFrom } from "@/lib/myp-subjects";
import { getIndiaKeywordPage, getIndiaKeywordSitemapEntries, indiaKeywordSlugs } from "@/lib/india-keywords";

// The Dec 2026 demand pages: 9 MYP subject tutor pages and /india/ib-fees/. A missing registry
// entry or a dropped extraPages row would 404 them silently, so pin them here.
describe("MYP subject tutor pages", () => {
  it("routes, sitemaps and hub-links every catalog entry", () => {
    expect(liveMypSubjectSlugs).toEqual(mypSubjectCatalog.map((entry) => entry.slug));
    expect(getMypSubjectSitemapEntries()).toHaveLength(9);
    expect(mypSubjectLinksFrom("IBG_PROGRAMMES_MYP").map((link) => link.targetUrl)).toEqual(getMypSubjectSitemapEntries().map((entry) => entry.url));
  });

  it.each(mypSubjectCatalog.map((entry) => entry.slug))("%s is indexable, self-canonical and links to every sibling", (slug) => {
    const page = getMypSubjectPage(slug)!;
    expect(page.canonicalUrl).toBe(`https://www.ibgram.com/programmes/myp/${slug}/`);
    expect(page.indexFlag).toBe("index");
    expect(page.metaTitle.length).toBeLessThanOrEqual(65);
    expect(page.metaDescription.length).toBeLessThanOrEqual(160);
    const targets = page.internalLinks.map((link) => link.targetUrl);
    expect(targets).not.toContain(page.canonicalUrl);
    expect(targets.filter((url) => url.includes("/programmes/myp/") && url !== "https://www.ibgram.com/programmes/myp/")).toHaveLength(8);
  });
});

describe("/india/ib-fees/", () => {
  it("is served and listed in the sitemap", () => {
    expect(getIndiaKeywordPage("ib-fees")?.canonicalUrl).toBe("https://www.ibgram.com/india/ib-fees/");
    expect(getIndiaKeywordSitemapEntries().map((entry) => entry.url)).toContain("https://www.ibgram.com/india/ib-fees/");
  });

  it("is linked from every fee-sensitive IB keyword page, not only from /india/", () => {
    const linkers = indiaKeywordSlugs.filter((slug) =>
      getIndiaKeywordPage(slug)?.internalLinks.some((link) => link.targetUrl === "https://www.ibgram.com/india/ib-fees/"),
    );
    expect(linkers).toEqual(expect.arrayContaining(["ib-private-tuition", "ib-tuition-classes", "ibdp-tuition"]));
    expect(linkers.length).toBeGreaterThanOrEqual(28);
  });
});
