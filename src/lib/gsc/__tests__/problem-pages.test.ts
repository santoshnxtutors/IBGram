import { describe, expect, it } from "vitest";

import { intrinsicQuery, problemPages, queriesByPage, readIntent, segmentMix } from "../problem-pages";
import type { SearchRow } from "../scoring";

const row = (keys: string[], impressions: number, clicks: number, position: number): SearchRow => ({
  keys,
  impressions,
  clicks,
  position,
  ctr: impressions ? clicks / impressions : 0,
});

const SG = "https://www.ibgram.com/singapore/";
const AU = "https://www.ibgram.com/australia/";
const BLOG = "https://www.ibgram.com/blog/ib-exam-preparation-guide/";
const HOME = "https://www.ibgram.com/";

/** Shaped like the real December 2026 property: two country pages and a blog post sunk below 20. */
const PAGES = [
  row([HOME], 4000, 400, 5),
  row([SG], 2000, 2, 47),
  row([AU], 1400, 1, 31),
  row([BLOG], 1000, 3, 23.5),
  row(["https://www.ibgram.com/uae/thin/"], 4, 0, 60), // under 5 impressions: noise, not a problem
  row(["https://www.ibgram.com/uk/"], 600, 1, 19.9), // above 20: not on the list
];

const PAIRS = [
  row([SG, "ib tuition singapore"], 900, 1, 40),
  row([SG, "ib tutor"], 300, 0, 70),
  row([AU, "ib tutoring online"], 700, 0, 30),
  row([AU, "ib tutor australia"], 200, 1, 25),
  row([BLOG, "ib exams"], 600, 2, 20),
];

describe("problemPages — the gate", () => {
  const { rows, summary } = problemPages(PAGES, PAIRS);

  it("keeps position 20+ with 5+ impressions, impressions first", () => {
    expect(rows.map((r) => r.path)).toEqual(["/singapore/", "/australia/", "/blog/ib-exam-preparation-guide/"]);
  });

  it("pairs each page with its top queries by impressions", () => {
    expect(rows[0]?.queries.map((q) => q.query)).toEqual(["ib tuition singapore", "ib tutor"]);
    expect(rows[1]?.queries[0]?.query).toBe("ib tutoring online");
  });

  it("computes the site and problem figures the script printed", () => {
    // 4000*5 + 2000*47 + 1400*31 + 1000*23.5 + 4*60 + 600*19.9 = 193,080 over 9,004 impressions.
    expect(summary.siteImpressions).toBe(9004);
    expect(summary.sitePosition).toBeCloseTo(193_080 / 9004, 6);
    expect(summary.pages).toBe(3);
    expect(summary.problemImpressions).toBe(4400);
    expect(summary.problemShare).toBeCloseTo(4400 / 9004, 6);
    expect(summary.problemPosition).toBeCloseTo((94_000 + 43_400 + 23_500) / 4400, 6);
    // Moving the three problem pages to 8: (193,080 - 160,900 + 4,400*8) / 9,004.
    expect(summary.ifMovedTo8).toBeCloseTo((193_080 - 160_900 + 35_200) / 9004, 6);
    expect(summary.ifMovedTo12).toBeGreaterThan(summary.ifMovedTo8);
  });

  it("reports an empty property as zeros, not NaN", () => {
    const empty = problemPages([], []);
    expect(empty.rows).toEqual([]);
    expect(Object.values(empty.summary).every((value) => value === 0)).toBe(true);
  });
});

describe("readIntent — strengthen or re-anchor", () => {
  it("strengthens a page whose top query is on its own topic", () => {
    expect(readIntent("/blog/ib-exam-preparation-guide/", "ib exams")).toEqual({
      mode: "strengthen",
      rankingFor: "ib exams",
      targetQuery: "ib exams",
    });
  });

  it("re-anchors below the script's one-third word overlap, even with the right place", () => {
    // {ib, tuition, singapore} against {singapore}: 1/3 is under 0.34.
    expect(readIntent("/singapore/", "ib tuition singapore")).toMatchObject({ mode: "re-anchor", targetQuery: "IB tutor Singapore" });
  });

  it("re-anchors a geo page matched to a query with no place in it", () => {
    expect(readIntent("/australia/", "ib tutoring online")).toEqual({
      mode: "re-anchor",
      rankingFor: "ib tutoring online",
      targetQuery: "IB tutor Australia",
    });
  });

  it("re-anchors when the query names a different place", () => {
    expect(readIntent("/uae/dubai/ib-maths-tutor/", "ib maths tutor singapore").mode).toBe("re-anchor");
  });

  it("treats Gurugram and Gurgaon as one place", () => {
    expect(readIntent("/ib-tutors/gurugram/", "ib tutors gurgaon").mode).toBe("strengthen");
  });

  it("falls back to the URL's own query when Google anonymised every query", () => {
    expect(readIntent("/igcse/subject/physics/", null)).toEqual({
      mode: "re-anchor",
      rankingFor: null,
      targetQuery: "IGCSE Physics tutor",
    });
  });
});

describe("intrinsicQuery", () => {
  it("reads the query a URL deserves from its shape", () => {
    expect(intrinsicQuery("/australia/")).toBe("IB tutor Australia");
    expect(intrinsicQuery("/programmes/pyp/")).toBe("IB PYP tutor");
    expect(intrinsicQuery("/courses/ib/mathematics/")).toBe("IB Mathematics tutor");
    expect(intrinsicQuery("/ib-tutors/gurugram/sectors/sector-56/")).toBe("IB tutor in Gurugram");
    expect(intrinsicQuery("/mumbai/ib-maths-tutor/")).toBe("IB Maths Tutor");
  });

  it("does not crash on the home page", () => {
    expect(intrinsicQuery("/")).toBe("IB Gram");
  });
});

describe("queriesByPage", () => {
  it("keeps the top N per page by impressions and skips rows missing a key", () => {
    const grouped = queriesByPage([...PAIRS, row([SG], 5, 0, 1)], 1);
    expect(grouped.get(SG)).toEqual([{ query: "ib tuition singapore", impressions: 900, clicks: 1, position: 40 }]);
  });
});

describe("segmentMix — impressions by content set", () => {
  it("weights position by impressions and counts problem pages per set", () => {
    const segmentOf = (url: string) => (url.includes("/blog/") ? "Blog" : url === HOME ? "Home" : "Country");
    const segments = segmentMix(PAGES, segmentOf, new Set([SG, AU, BLOG]));
    const country = segments.find((s) => s.name === "Country")!;
    expect(segments.map((s) => s.name)).toEqual(["Country", "Home", "Blog"]);
    expect(country.pages).toBe(4);
    expect(country.impressions).toBe(4004);
    expect(country.position).toBeCloseTo((94_000 + 43_400 + 240 + 11_940) / 4004, 6);
    expect(country.problemPages).toBe(2);
    expect(segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 9);
  });
});
