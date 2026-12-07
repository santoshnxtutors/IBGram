import { describe, expect, it } from "vitest";

import {
  EXACT_MATCH_CEILING,
  anchorKey,
  normaliseAnchor,
  overUsedVariants,
  percent,
  reconcileAnchors,
  rotationGroupKey,
  rotationShares,
  targetPathProblem,
} from "../shared";

/**
 * The rules behind /admin/seo/anchor-text.
 *
 * `AnchorTextVariant` had no screen at all, so the share arithmetic and the
 * declared-versus-live reconciliation are both new and both easy to get subtly
 * wrong in a way nobody notices until a number on the page is nonsense.
 */

const variant = (
  id: string,
  weight: number,
  extra: Partial<{ isActive: boolean; targetPath: string | null; keywordClusterId: string | null }> = {},
) => ({
  id,
  weight,
  isActive: extra.isActive ?? true,
  targetPath: extra.targetPath ?? "/a/",
  keywordClusterId: extra.keywordClusterId ?? null,
});

describe("normaliseAnchor", () => {
  it("collapses whitespace and trims, keeping the case the operator typed", () => {
    expect(normaliseAnchor("  IB   Maths  Tutors ")).toBe("IB Maths Tutors");
  });

  it("lowercases only for the comparison key", () => {
    expect(anchorKey(" IB  Maths ")).toBe("ib maths");
    expect(anchorKey(null)).toBe("");
  });
});

describe("rotationGroupKey", () => {
  // Over-optimisation is per DESTINATION. Two variants pointing at different
  // pages are not competing, so grouping them would invent a problem.
  it("groups by target path when there is one", () => {
    expect(rotationGroupKey({ targetPath: "/A/", keywordClusterId: "c1" })).toBe("path:/a/");
    expect(rotationGroupKey({ targetPath: "/b/", keywordClusterId: "c1" })).toBe("path:/b/");
  });

  it("falls back to the cluster when the path is unset", () => {
    expect(rotationGroupKey({ targetPath: null, keywordClusterId: "c1" })).toBe("cluster:c1");
    expect(rotationGroupKey({ targetPath: "  ", keywordClusterId: null })).toBe("cluster:none");
  });
});

describe("rotationShares", () => {
  it("divides each destination's weight among its own variants", () => {
    const shares = rotationShares([variant("a", 3), variant("b", 1), variant("c", 5, { targetPath: "/other/" })]);
    expect(shares.get("a")).toBeCloseTo(0.75);
    expect(shares.get("b")).toBeCloseTo(0.25);
    // Alone on its own destination, so 100% of it.
    expect(shares.get("c")).toBeCloseTo(1);
  });

  it("excludes inactive variants from the numerator AND the denominator", () => {
    const shares = rotationShares([variant("a", 1), variant("b", 1), variant("c", 2, { isActive: false })]);
    expect(shares.get("a")).toBeCloseTo(0.5);
    expect(shares.has("c")).toBe(false);
  });

  // The column is a plain Int with no check constraint, so these can be stored.
  it("gives a zero or negative weight no share, and does not divide by it", () => {
    const shares = rotationShares([variant("a", 4), variant("b", 0), variant("c", -9)]);
    expect(shares.get("a")).toBeCloseTo(1);
    expect(shares.get("b")).toBe(0);
    expect(shares.get("c")).toBe(0);
  });
});

describe("overUsedVariants", () => {
  it("flags a variant taking more than the ceiling of its destination", () => {
    const rows = [variant("heavy", 7), variant("light", 3)];
    expect(rotationShares(rows).get("heavy")).toBeGreaterThan(EXACT_MATCH_CEILING);
    expect([...overUsedVariants(rows)]).toEqual(["heavy"]);
  });

  // A destination with one variant is at 100% by arithmetic, not by anybody's
  // choice. Flagging it would mean shouting at every new destination on day one.
  it("never flags a destination that has only one variant", () => {
    expect(overUsedVariants([variant("solo", 1)]).size).toBe(0);
  });

  it("stays quiet on an even rotation", () => {
    const rows = [variant("a", 1), variant("b", 1), variant("c", 1)];
    expect(overUsedVariants(rows).size).toBe(0);
  });
});

describe("reconcileAnchors", () => {
  const live = [
    { anchorText: "IB tutors in Gurugram", count: 199 },
    { anchorText: "ib tutors in gurugram", count: 1 },
    { anchorText: "IB Physics tutor in Gurugram", count: 172 },
    { anchorText: "best tutors", count: 4 },
  ];

  it("matches a declared variant to live links case-insensitively, summing the spellings", () => {
    const { liveCountFor } = reconcileAnchors([{ anchorText: "IB  tutors in Gurugram" }], live);
    expect(liveCountFor.get("ib tutors in gurugram")).toBe(200);
  });

  it("counts a declared variant nothing links with as unused", () => {
    const { declaredUnused } = reconcileAnchors(
      [{ anchorText: "IB tutors in Gurugram" }, { anchorText: "A phrasing nobody uses" }],
      live,
    );
    expect(declaredUnused).toBe(1);
  });

  it("lists live anchors with no declared variant, heaviest first", () => {
    const { undeclared } = reconcileAnchors([{ anchorText: "IB tutors in Gurugram" }], live);
    expect(undeclared.map((row) => row.anchorText)).toEqual(["IB Physics tutor in Gurugram", "best tutors"]);
  });

  it("declares everything undeclared when nothing is declared at all", () => {
    const { undeclared, declaredUnused } = reconcileAnchors([], live);
    expect(undeclared).toHaveLength(4);
    expect(declaredUnused).toBe(0);
  });
});

describe("targetPathProblem", () => {
  it("accepts a site path and accepts blank", () => {
    expect(targetPathProblem("/gurgaon/ib-maths-tutor/")).toBeNull();
    expect(targetPathProblem("")).toBeNull();
    expect(targetPathProblem("   ")).toBeNull();
  });

  // An anchor variant is a phrasing for one of OUR pages. An absolute URL here
  // is a rotation pointing somewhere we do not control.
  it("refuses an absolute URL and says why", () => {
    expect(targetPathProblem("https://ibgram.com/x/")).toMatch(/starts with \//);
  });

  it("refuses a path with a space in it", () => {
    expect(targetPathProblem("/ib maths/")).toMatch(/spaces/);
  });
});

describe("percent", () => {
  it("rounds to whole percents for display", () => {
    expect(percent(0.666)).toBe("67%");
    expect(percent(0)).toBe("0%");
    expect(percent(1)).toBe("100%");
  });
});
