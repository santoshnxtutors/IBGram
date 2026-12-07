import { describe, expect, it } from "vitest";

import {
  getAffectedPathsForBlog,
  getAffectedPathsForFaq,
  getAffectedPathsForHomepage,
  getAffectedPathsForPage,
  getAffectedPathsForTutor,
  normalizeRevalidationPath,
} from "../affected-paths";
import { CACHE_TAGS } from "../cache-tags";

describe("affected cache paths", () => {
  it("normalizes site paths and strips origins", () => {
    expect(normalizeRevalidationPath("https://www.ibgram.com/blog/test?x=1")).toBe("/blog/test/");
    expect(normalizeRevalidationPath("/")).toBe("/");
  });

  it("includes the homepage for homepage updates", () => {
    const targets = getAffectedPathsForHomepage();
    expect(targets.paths).toContain("/");
    expect(targets.tags).toContain(CACHE_TAGS.homepage);
  });

  it("includes public page path and sitemap for page updates", () => {
    const targets = getAffectedPathsForPage({
      canonicalUrl: "https://www.ibgram.com/ib-tutors/gurugram/sectors/sector-56/",
      status: "published",
      indexFlag: "index",
    });
    expect(targets.paths).toContain("/ib-tutors/gurugram/sectors/sector-56/");
    expect(targets.paths).toContain("/ib-tutors/gurugram/");
    expect(targets.paths).toContain("/sitemap.xml");
    expect(targets.tags).toContain(CACHE_TAGS.generatedPages);
  });

  it("includes blog list, detail, home surfaces, and sitemap for blog updates", () => {
    const targets = getAffectedPathsForBlog({ slug: "ib-math-guide" });
    expect(targets.paths).toEqual(expect.arrayContaining(["/blog/", "/blog/ib-math-guide/", "/", "/igcse/", "/sitemap.xml"]));
    expect(targets.tags).toContain(CACHE_TAGS.blog);
  });

  it("refreshes a tutor's own pages now and every tutor listing by tag, without hard-expiring route families", () => {
    const targets = getAffectedPathsForTutor({
      id: "t1",
      slug: "sarah-m",
      primaryCitySlug: "Gurugram",
      areas: ["Golf Course Road"],
      ibSubjects: ["Math AA"],
      igcseSubjects: ["Physics"],
      curriculums: ["IB", "IGCSE"],
    });
    expect(targets.paths).toEqual(
      expect.arrayContaining(["/tutor-profile/sarah-m/", "/tutor-profile/t1/", "/tutors/", "/"]),
    );
    expect(targets.tags).toEqual(
      expect.arrayContaining(["cms:tutor:t1", "cms:tutor:sarah-m", CACHE_TAGS.tutors, CACHE_TAGS.tutorVisibility, CACHE_TAGS.sitemap]),
    );
    // Location and course pages read no tutor rows; expiring them re-rendered ~1,450 pages per save.
    expect(targets.paths.some((path) => /^\/(ib-tutors|igcse-tutors|courses)\//.test(path))).toBe(false);
    expect(targets).not.toHaveProperty("routePatterns");
  });

  it("includes page-specific FAQ paths", () => {
    const targets = getAffectedPathsForFaq({ pageId: "/ib-tutors/gurugram/", citySlug: "Gurugram" });
    expect(targets.paths).toEqual(expect.arrayContaining(["/", "/ib-tutors/gurugram/", "/igcse-tutors/gurugram/"]));
    expect(targets.tags).toContain(CACHE_TAGS.publicFaqs);
  });
});

