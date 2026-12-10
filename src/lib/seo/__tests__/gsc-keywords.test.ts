import { describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";

vi.mock("@/lib/seo/gsc-queries.json", () => ({
  default: {
    "/ib-tutors/": ["ib tutor", "ib tutors near me"],
    "/busy/": Array.from({ length: 10 }, (_, index) => `query ${index + 1}`),
  },
}));

import { withGscKeywords } from "../gsc-keywords";

const page = (canonical: string | URL, keywords?: Metadata["keywords"]): Metadata => ({
  title: "IB Tutors",
  keywords,
  alternates: { canonical },
});

describe("withGscKeywords", () => {
  it("puts the Search Console queries first, then the page's own keywords", () => {
    const result = withGscKeywords(page("/ib-tutors/", ["IB home tutor", "IB DP tutor"]));
    expect(result.keywords).toEqual(["ib tutor", "ib tutors near me", "IB home tutor", "IB DP tutor"]);
    expect(result.title).toBe("IB Tutors");
  });

  it("drops a page keyword that repeats a query, whatever its case", () => {
    const result = withGscKeywords(page("/ib-tutors/", ["IB Tutor", " ib tutors NEAR me ", "IB home tutor", "ib home tutor"]));
    expect(result.keywords).toEqual(["ib tutor", "ib tutors near me", "IB home tutor"]);
  });

  it("accepts the page's keywords as one comma-separated string, or none at all", () => {
    expect(withGscKeywords(page("/ib-tutors/", "IB tutor, IB home tutor")).keywords).toEqual([
      "ib tutor",
      "ib tutors near me",
      "IB home tutor",
    ]);
    expect(withGscKeywords(page("/ib-tutors/", null)).keywords).toEqual(["ib tutor", "ib tutors near me"]);
  });

  it("finds the page from an absolute canonical, a relative one or a URL object", () => {
    const expected = ["ib tutor", "ib tutors near me"];
    expect(withGscKeywords(page("https://www.ibgram.com/ib-tutors/")).keywords).toEqual(expected);
    expect(withGscKeywords(page("/ib-tutors")).keywords).toEqual(expected);
    expect(withGscKeywords(page("/IB-Tutors/?utm_source=x")).keywords).toEqual(expected);
    expect(withGscKeywords(page(new URL("https://www.ibgram.com/ib-tutors/"))).keywords).toEqual(expected);
    expect(withGscKeywords({ alternates: { canonical: { url: "/ib-tutors/" } } }).keywords).toEqual(expected);
  });

  it("uses an explicit path when the metadata has no canonical, and prefers it when it has one", () => {
    expect(withGscKeywords({ title: "IB Tutors" }, "/ib-tutors/").keywords).toEqual(["ib tutor", "ib tutors near me"]);
    expect(withGscKeywords(page("/elsewhere/"), "/ib-tutors/").keywords).toEqual(["ib tutor", "ib tutors near me"]);
  });

  it("stops at 20 keywords", () => {
    const own = Array.from({ length: 30 }, (_, index) => `own ${index + 1}`);
    const { keywords } = withGscKeywords(page("/busy/", own));
    expect(keywords).toHaveLength(20);
    expect(keywords?.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, index) => `query ${index + 1}`));
    expect(keywords?.[19]).toBe("own 10");
  });

  it("returns the same object when the page has no queries or cannot be identified", () => {
    const unknown = page("/no-data/", ["IB tutor"]);
    expect(withGscKeywords(unknown)).toBe(unknown);
    const pathless: Metadata = { title: "IB Tutors", keywords: ["IB tutor"] };
    expect(withGscKeywords(pathless)).toBe(pathless);
  });
});
