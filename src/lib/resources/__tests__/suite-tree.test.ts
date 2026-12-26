import { describe, expect, it } from "vitest";
import { findTopic, inYears, mockInTier, mockLower, mockOpen, readSuite, skillLeavesOf, topicsOf, yearsLabel } from "../suite-tree";

const raw = {
  branches: [
    {
      slug: "algebra",
      title: "Algebra",
      topics: [
        { slug: "quadratics", title: "Quadratics", year: 5, extended: true, subtopics: [{ slug: "solving", title: "Solving", ultras: [{ slug: "by-factorising", title: "By factorising" }, { slug: "BAD SLUG", title: "x" }] }] },
        { slug: "linear-equations", title: "Linear equations", year: 4, subtopics: [] },
        { slug: "bad", title: "" },
      ],
    },
    { slug: "Number", title: "Bad branch" },
  ],
  skills: [{ slug: "manipulation", title: "Algebraic manipulation", subs: [{ slug: "factorising", title: "Factorising", leaves: [{ slug: "monic", title: "Monic trinomials" }] }] }],
  mocks: [{ key: "mock-1", title: "Mock 1", year: 5, minutes: 120, summary: "Full paper" }, { key: "mock-2", title: "Mock 2", minutes: 9999 }],
};

describe("suite tree", () => {
  const suite = readSuite(raw);

  it("keeps good nodes and drops bad ones", () => {
    expect(suite.branches.map((b) => b.slug)).toEqual(["algebra"]);
    expect(topicsOf(suite).map((t) => t.path)).toEqual(["algebra/quadratics", "algebra/linear-equations"]);
    expect(suite.branches[0].topics[0].subtopics[0].ultras.map((u) => u.slug)).toEqual(["by-factorising"]);
    expect(suite.mocks[1].minutes).toBe(120);
    expect(suite.mocks[1].year).toBeNull();
  });

  it("keeps a mock description of up to 400 characters", () => {
    const of = (summary: string) => readSuite({ ...raw, mocks: [{ key: "mock-1", title: "Mock 1", summary }] }).mocks[0].summary;
    expect(of("a".repeat(372))).toHaveLength(372);
    expect(of("a".repeat(400))).toHaveLength(400);
  });

  it("finds topics and skills by path", () => {
    expect(findTopic(suite, "algebra/quadratics")?.topic.year).toBe(5);
    expect(findTopic(suite, "algebra/nope")).toBeNull();
    expect(skillLeavesOf(suite).map((l) => l.path)).toEqual(["manipulation/factorising/monic"]);
  });

  it("never throws on junk", () => {
    expect(readSuite(null)).toEqual({ branches: [], skills: [], mocks: [] });
    expect(readSuite("x").branches).toEqual([]);
  });

  it("gates by year", () => {
    expect(inYears(4, [4])).toBe(true);
    expect(inYears(5, [4])).toBe(false);
    expect(inYears(null, [5])).toBe(true);
    expect(inYears(null, [])).toBe(false);
    expect(yearsLabel([5, 4])).toBe("MYP 4–5");
    expect(yearsLabel([4])).toBe("MYP 4");
  });
});

describe("a higher tier includes the lower tier's mocks", () => {
  it("opens every paper to Extended / HL and keeps Standard / SL to their own and the shared ones", () => {
    expect([mockOpen("standard", true), mockOpen("extended", true), mockOpen(null, true)]).toEqual([true, true, true]);
    expect([mockOpen("standard", false), mockOpen("extended", false), mockOpen(null, false)]).toEqual([true, false, true]);
  });
  it("marks only a lower-tier paper seen by a higher-tier holder as extra practice", () => {
    expect([mockLower("standard", true), mockLower("extended", true), mockLower(null, true)]).toEqual([true, false, false]);
    expect([mockLower("standard", false), mockLower("extended", false), mockLower(null, false)]).toEqual([false, false, false]);
  });
  it("leaves the tier's own list (public counts) as it was", () => {
    expect([mockInTier("standard", true), mockInTier("extended", true), mockInTier(null, true)]).toEqual([false, true, true]);
  });
});
