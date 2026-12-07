import { describe, expect, it } from "vitest";

import {
  MAX_KEYWORDS_PER_CLUSTER,
  intentLabel,
  isClusterIntent,
  keywordCollisions,
  pagesTargeting,
  parseKeywordList,
  slugifyCluster,
} from "../shared";

/**
 * The rules behind /admin/seo/keyword-clusters.
 *
 * The page this replaced computed its whole table from five hardcoded strings,
 * so none of this existed to be wrong. Each case below is a decision somebody
 * can disagree with, which is the only kind worth a test.
 */

describe("parseKeywordList", () => {
  it("splits on newlines and on commas, because both are how people paste", () => {
    expect(parseKeywordList("a\nb, c\n d ")).toEqual(["a", "b", "c", "d"]);
  });

  it("collapses inner whitespace, so one keyword cannot be stored twice", () => {
    expect(parseKeywordList("IB   Maths  tutor")).toEqual(["IB Maths tutor"]);
  });

  it("dedupes case-insensitively but keeps the first spelling", () => {
    expect(parseKeywordList("IB Maths\nib maths\nIB MATHS")).toEqual(["IB Maths"]);
  });

  it("drops empties rather than storing blank keywords", () => {
    expect(parseKeywordList("a,,\n\n,b")).toEqual(["a", "b"]);
    expect(parseKeywordList("")).toEqual([]);
    expect(parseKeywordList(null)).toEqual([]);
  });

  it("stops at the cap instead of storing an unbounded paste", () => {
    const pasted = Array.from({ length: MAX_KEYWORDS_PER_CLUSTER + 25 }, (_, i) => `kw${i}`).join("\n");
    expect(parseKeywordList(pasted)).toHaveLength(MAX_KEYWORDS_PER_CLUSTER);
  });
});

describe("slugifyCluster", () => {
  it("lowercases and hyphenates", () => {
    expect(slugifyCluster("IB Maths — Gurgaon")).toBe("ib-maths-gurgaon");
  });

  it("strips accents rather than dropping the letters", () => {
    expect(slugifyCluster("Café Français")).toBe("cafe-francais");
  });

  it("leaves no leading or trailing hyphen", () => {
    expect(slugifyCluster("  --IGCSE--  ")).toBe("igcse");
  });

  // The caller refuses "" and says why. A generated fallback like "cluster-7"
  // would be a name nobody could ever search for again.
  it("returns empty for input with nothing slug-shaped in it", () => {
    expect(slugifyCluster("———")).toBe("");
    expect(slugifyCluster("")).toBe("");
  });

  it("truncates without leaving a trailing hyphen at the cut", () => {
    const slug = slugifyCluster(`${"a".repeat(79)} tail`);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("pagesTargeting", () => {
  const counts = new Map([
    ["ib maths tutor", 40],
    ["ib maths aa tutor", 12],
    ["igcse physics tutor", 7],
  ]);

  it("adds the primary keyword and every secondary", () => {
    expect(
      pagesTargeting({ primaryKeyword: "IB Maths tutor", keywords: ["IB Maths AA tutor"] }, counts),
    ).toBe(52);
  });

  it("matches case-insensitively, because the column is free text", () => {
    expect(pagesTargeting({ primaryKeyword: "ib MATHS tutor", keywords: [] }, counts)).toBe(40);
  });

  // The bug a naive sum would ship: a cluster listing its own primary keyword
  // again among the secondaries would report twice the pages it has.
  it("counts a keyword once even when it appears twice on the cluster", () => {
    expect(
      pagesTargeting({ primaryKeyword: "IB Maths tutor", keywords: ["IB Maths tutor", "ib maths tutor"] }, counts),
    ).toBe(40);
  });

  it("is zero for a cluster nothing targets yet", () => {
    expect(pagesTargeting({ primaryKeyword: "IB Economics tutor", keywords: [] }, counts)).toBe(0);
  });
});

describe("keywordCollisions", () => {
  it("names both clusters when two chase one phrase", () => {
    const found = keywordCollisions([
      { id: "a", name: "Gurgaon Maths", primaryKeyword: "IB Maths tutor", keywords: [] },
      { id: "b", name: "Maths DP", primaryKeyword: "IB Maths Tutor", keywords: ["IB Physics tutor"] },
    ]);

    expect(found.get("a")?.[0]).toContain("ib maths tutor");
    expect(found.get("a")?.[0]).toContain("Maths DP");
    expect(found.get("b")?.[0]).toContain("Gurgaon Maths");
  });

  it("never reports a cluster as colliding with itself", () => {
    const found = keywordCollisions([
      { id: "a", name: "Solo", primaryKeyword: "IB Maths tutor", keywords: ["IB MATHS TUTOR", "ib maths tutor"] },
    ]);
    expect(found.size).toBe(0);
  });

  it("stays quiet when nothing overlaps", () => {
    const found = keywordCollisions([
      { id: "a", name: "Maths", primaryKeyword: "IB Maths tutor", keywords: ["IB Maths AA"] },
      { id: "b", name: "Physics", primaryKeyword: "IB Physics tutor", keywords: ["IB Physics HL"] },
    ]);
    expect(found.size).toBe(0);
  });
});

describe("intents", () => {
  it("accepts the listed values and refuses anything else", () => {
    expect(isClusterIntent("transactional")).toBe(true);
    expect(isClusterIntent("vibes")).toBe(false);
  });

  // `GeneratedPage.searchIntent` is free text, so a row can hold a value this
  // console never offered. Rendering it as itself beats hiding it.
  it("renders an unrecognised stored value rather than blanking it", () => {
    expect(intentLabel("comparison")).toBe("comparison");
    expect(intentLabel(null)).toBe("Not set");
    expect(intentLabel("local")).toBe("Local");
  });
});
