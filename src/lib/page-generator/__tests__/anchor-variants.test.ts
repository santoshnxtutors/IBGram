import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { GeneratedSeoPage, SeoGeneratorInput } from "../types";

// No database, ever: the .env DATABASE_URL is production.
const db = vi.hoisted(() => ({
  anchorTextVariant: { findMany: vi.fn(async () => [] as unknown[]) },
  keywordCluster: { findMany: vi.fn(async () => [] as unknown[]) },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/ai/config", () => ({
  aiSettings: async () => ({ provider: "openai", model: "none", key: null, enabled: false }),
}));

import {
  applyAnchorVariants,
  buildInternalLinksForGeneratedPage,
  buildInternalLinksForInput,
  getRelatedGeneratedPageSuggestions,
  normaliseTargetPath,
  pickAnchorVariant,
  type AnchorVariants,
} from "../internal-link-engine";
import { loadKeywordVocabulary, resetKeywordVocabulary, withClusterKeywords } from "../keyword-vocabulary";
import { generateSeoPage } from "../page-generator";

const input: SeoGeneratorInput = {
  pageType: "sector",
  cityName: "Gurugram",
  citySlug: "gurugram",
  parentLocation: "Gurugram",
  microLocationName: "Sector 56",
  microLocationType: "sector",
  primaryKeyword: "IB tutors in Sector 56 Gurugram",
  secondaryKeywords: ["IB home tutors Sector 56"],
  serviceFocus: "IB tutors",
  programmes: ["PYP", "MYP", "DP"],
  subjects: ["Math AA", "Math AI", "Physics", "Chemistry", "Economics", "English"],
  tutoringModes: ["home", "online", "hybrid"],
  premiumAreas: ["Golf Course Road", "DLF Phase 5"],
  nearbyAreas: ["Sector 55", "Sector 57", "Sushant Lok"],
  nearbyCities: ["Delhi"],
  schoolsMentioned: ["Scottish High International School"],
  ctaFocus: "Book a free academic consultation",
  publishMode: "publish",
  indexPreference: "auto",
};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

// The snapshots in __snapshots__ were written by the code BEFORE variants
// existed; these tests prove an empty table still produces those bytes.
describe("no anchor variants: output is what it was before variants existed", () => {
  it("buildInternalLinksForInput", () => {
    expect(buildInternalLinksForInput(input, "IBG_TEST")).toMatchSnapshot();
    const empty: AnchorVariants = new Map();
    expect(JSON.stringify(buildInternalLinksForInput(input, "IBG_TEST", empty))).toBe(
      JSON.stringify(buildInternalLinksForInput(input, "IBG_TEST")),
    );
  });

  it("getRelatedGeneratedPageSuggestions", () => {
    expect(getRelatedGeneratedPageSuggestions(input, "IBG_TEST")).toMatchSnapshot();
  });

  it("buildInternalLinksForGeneratedPage", () => {
    const other = {
      pageId: "IBG_OTHER",
      status: "published",
      indexFlag: "index",
      canonicalUrl: "https://www.ibgram.com/ib-tutors/gurugram/sectors/sector-57/",
      breadcrumbTitle: "IB Tutors in Sector 57",
      primaryKeyword: "IB tutors in Sector 57",
      citySlug: "gurugram",
    } as GeneratedSeoPage;
    const page = { ...input, pageId: "IBG_TEST", finalCta: input.ctaFocus } as unknown as GeneratedSeoPage;
    expect(buildInternalLinksForGeneratedPage(page, [other])).toMatchSnapshot();
  });

  it("generateSeoPage (deterministic draft)", async () => {
    resetKeywordVocabulary();
    expect(await generateSeoPage(input)).toMatchSnapshot();
  });

  it("generateSeoPage with the tables missing (P2021) is the same draft", async () => {
    resetKeywordVocabulary();
    const baseline = JSON.stringify(await generateSeoPage(input));
    resetKeywordVocabulary();
    const missing = Object.assign(new Error("table does not exist"), { code: "P2021" });
    db.anchorTextVariant.findMany.mockRejectedValueOnce(missing);
    db.keywordCluster.findMany.mockRejectedValueOnce(missing);
    expect(JSON.stringify(await generateSeoPage(input))).toBe(baseline);
    resetKeywordVocabulary();
  });
});

const POOL = [
  { id: "b", anchorText: "IB tutors in Gurugram", weight: 1 },
  { id: "a", anchorText: "Gurugram IB tutoring", weight: 1 },
  { id: "c", anchorText: "find an IB tutor in Gurugram", weight: 2 },
];

describe("anchor variant rotation", () => {
  it("is deterministic: the same page always gets the same anchor, whatever the row order", () => {
    const first = pickAnchorVariant(POOL, "IBG_PAGE_1", "/ib-tutors/gurugram/");
    for (let run = 0; run < 5; run += 1) {
      expect(pickAnchorVariant([...POOL].reverse(), "IBG_PAGE_1", "/IB-Tutors/Gurugram")).toBe(first);
    }
  });

  it("rotates across variants over many source pages, roughly by weight", () => {
    const counts = new Map<string, number>();
    for (let page = 0; page < 2000; page += 1) {
      const anchor = pickAnchorVariant(POOL, `IBG_PAGE_${page}`, "/ib-tutors/gurugram/")!;
      counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
    }
    expect(counts.size).toBe(3);
    // Weight 2 of 4 → about half.
    expect(counts.get("find an IB tutor in Gurugram")!).toBeGreaterThan(800);
    expect(counts.get("find an IB tutor in Gurugram")!).toBeLessThan(1200);
  });

  it("ignores zero weights and returns null for an all-zero pool", () => {
    expect(pickAnchorVariant([{ id: "x", anchorText: "never", weight: 0 }], "P", "/a/")).toBeNull();
    expect(pickAnchorVariant([{ id: "x", anchorText: "never", weight: 0 }, { id: "y", anchorText: "only", weight: 3 }], "P", "/a/")).toBe("only");
  });

  it("only changes links whose target has variants", () => {
    const variants: AnchorVariants = new Map([[normaliseTargetPath("/ib-tutors/gurugram/"), POOL]]);
    const before = buildInternalLinksForInput(input, "IBG_TEST");
    const after = buildInternalLinksForInput(input, "IBG_TEST", variants);
    expect(after.map((link) => link.targetUrl)).toEqual(before.map((link) => link.targetUrl));
    after.forEach((link, index) => {
      if (normaliseTargetPath(link.targetUrl) === "/ib-tutors/gurugram") {
        expect(POOL.map((variant) => variant.anchorText)).toContain(link.anchorText);
      } else {
        expect(link).toEqual(before[index]);
      }
    });
    expect(applyAnchorVariants(before, new Map())).toBe(before);
  });

  it("the loader keys active variants by normalised path and the generator uses them", async () => {
    resetKeywordVocabulary();
    db.anchorTextVariant.findMany.mockResolvedValueOnce([
      { id: "v1", anchorText: "IB coaching in Gurugram", targetPath: "/IB-tutors/gurugram", weight: 1 },
    ]);
    db.keywordCluster.findMany.mockResolvedValueOnce([
      { primaryKeyword: "ib tutors in  sector 56 gurugram", keywords: ["IB home tutors Sector 56", "IB DP tutor Sector 56"] },
    ]);
    const vocabulary = await loadKeywordVocabulary();
    expect([...vocabulary.anchors.keys()]).toEqual(["/ib-tutors/gurugram"]);

    const result = await generateSeoPage(input);
    const city = result.page.internalLinks.find((link) => link.targetUrl === "/ib-tutors/gurugram/");
    expect(city?.anchorText).toBe("IB coaching in Gurugram");
    // Cluster keywords are appended once, after the caller's, without duplicates.
    expect(result.page.secondaryKeywords).toEqual(["IB home tutors Sector 56", "IB DP tutor Sector 56"]);
    resetKeywordVocabulary();
  });

  it("withClusterKeywords returns the same input when no cluster matches", () => {
    expect(withClusterKeywords(input, new Map())).toBe(input);
    expect(withClusterKeywords(input, new Map([["something else", ["x"]]]))).toBe(input);
  });
});
