import { describe, expect, it } from "vitest";

import { readSuite, sectionExtended, subtopicsInTier } from "../suite-tree";
import { courseTopics, outlineFrom, scopeOf, type ProductLike, type TopicSource } from "../topics-covered";
import type { ProductDetails } from "../types";
import { subtopicFlagErrors, validateImport, type ImportQuestion } from "../validate";

/*
 * Sub-topics (and their ultras) can be Extended-only (MYP maths) or HL only (DP)
 * inside a topic open to both tiers: Standard / SL holders and pages leave them out.
 */

const content = {
  branches: [
    {
      slug: "algebra",
      title: "Algebra",
      topics: [
        {
          slug: "quadratics",
          title: "Quadratics",
          year: 5,
          subtopics: [
            { slug: "factorising", title: "Solving by factorising", ultras: [{ slug: "monic", title: "Monic" }, { slug: "non-monic", title: "Non-monic", extended: true }] },
            { slug: "completing-the-square", title: "Completing the square", extended: true, ultras: [{ slug: "vertex", title: "Vertex form" }] },
          ],
        },
        {
          slug: "functions",
          title: "Functions",
          year: 5,
          extended: true,
          subtopics: [{ slug: "inverse", title: "Inverse functions", extended: true, ultras: [] }],
        },
        { slug: "sequences", title: "Sequences", year: 4, subtopics: [{ slug: "linear", title: "Linear sequences", ultras: [] }] },
      ],
    },
  ],
};

describe("suite tree: sub-topic tier flags", () => {
  const suite = readSuite(content);
  const [quadratics, , sequences] = suite.branches[0].topics;

  it("reads extended on sub-topics and ultras, false when left out", () => {
    expect(quadratics.subtopics.map((s) => [s.slug, s.extended])).toEqual([
      ["factorising", false],
      ["completing-the-square", true],
    ]);
    expect(quadratics.subtopics[0].ultras.map((u) => [u.slug, u.extended])).toEqual([
      ["monic", false],
      ["non-monic", true],
    ]);
    expect(sequences.subtopics[0].extended).toBe(false);
  });

  it("reads only true as Extended", () => {
    const odd = readSuite({ branches: [{ slug: "b", title: "B", topics: [{ slug: "t", title: "T", subtopics: [{ slug: "s", title: "S", extended: "yes", ultras: [{ slug: "u", title: "U", extended: 1 }] }] }] }] });
    const sub = odd.branches[0].topics[0].subtopics[0];
    expect(sub.extended).toBe(false);
    expect(sub.ultras[0].extended).toBe(false);
  });

  it("Standard holders lose Extended sub-topics, their ultras and Extended ultras", () => {
    const standard = subtopicsInTier(quadratics.subtopics, false);
    expect(standard.map((s) => s.slug)).toEqual(["factorising"]);
    expect(standard[0].ultras.map((u) => u.slug)).toEqual(["monic"]);
  });

  it("Extended holders keep everything", () => {
    const extended = subtopicsInTier(quadratics.subtopics, true);
    expect(extended.map((s) => s.slug)).toEqual(["factorising", "completing-the-square"]);
    expect(extended[0].ultras.map((u) => u.slug)).toEqual(["monic", "non-monic"]);
    expect(extended[1].ultras.map((u) => u.slug)).toEqual(["vertex"]);
  });

  it("a tree with no flags is unchanged for Standard holders", () => {
    expect(subtopicsInTier(sequences.subtopics, false)).toEqual(sequences.subtopics);
  });

  it("knows when a mastery section is Extended-only (an ultra inherits its sub-topic)", () => {
    expect(sectionExtended(quadratics, "completing-the-square")).toBe(true);
    expect(sectionExtended(quadratics, "completing-the-square/vertex")).toBe(true);
    expect(sectionExtended(quadratics, "factorising/non-monic")).toBe(true);
    expect(sectionExtended(quadratics, "factorising/monic")).toBe(false);
    expect(sectionExtended(quadratics, "factorising")).toBe(false);
    expect(sectionExtended(quadratics, null)).toBe(false);
    expect(sectionExtended(quadratics, "nope")).toBe(false);
  });
});

describe("Topics covered: sub-topic tier flags", () => {
  const product = (slug: string, programme: string, details: ProductDetails): ProductLike => ({ slug, kind: "suite", title: slug, programme, details });
  const source: TopicSource = {
    ...outlineFrom(content),
    practice: [
      { topic: "algebra/quadratics", year: 5, extended: false, paper: null, count: 40 },
      { topic: "algebra/quadratics", year: 5, extended: true, paper: null, count: 10 },
      { topic: "algebra/functions", year: 5, extended: true, paper: null, count: 20 },
      { topic: "algebra/sequences", year: 4, extended: false, paper: null, count: 30 },
    ],
  };
  const all = [product("myp-extended-maths-4-5", "MYP", { years: [4, 5] }), product("myp-standard-maths-4-5", "MYP", { pool: "myp-extended-maths-4-5", tier: "standard", years: [4, 5] })];
  const lines = (slug: string, products = all) => {
    const p = products.find((x) => x.slug === slug)!;
    return courseTopics(source, scopeOf(p, products), p).branches.flatMap((b) => b.topics);
  };

  it("Standard pages leave Extended sub-topics out", () => {
    const quadratics = lines("myp-standard-maths-4-5").find((t) => t.title === "Quadratics")!;
    expect(quadratics.subtopics).toEqual([{ title: "Solving by factorising", tag: null }]);
    expect(quadratics.count).toBe(40);
  });

  it("Extended pages tag Extended sub-topics, but not inside a topic already tagged", () => {
    const topics = lines("myp-extended-maths-4-5");
    expect(topics.find((t) => t.title === "Quadratics")!.subtopics).toEqual([
      { title: "Solving by factorising", tag: null },
      { title: "Completing the square", tag: "Extended" },
    ]);
    const functions = topics.find((t) => t.title === "Functions")!;
    expect(functions.tag).toBe("Extended");
    expect(functions.subtopics).toEqual([{ title: "Inverse functions", tag: null }]);
  });

  it("no tag when the pool has no Standard sibling", () => {
    const alone = all.filter((p) => p.slug === "myp-extended-maths-4-5");
    const quadratics = lines("myp-extended-maths-4-5", alone).find((t) => t.title === "Quadratics")!;
    expect(quadratics.subtopics.map((s) => s.tag)).toEqual([null, null]);
  });

  it("DP: HL-only sub-topics are tagged on HL and left out on SL", () => {
    const dp = [product("dp-maths-aa-hl", "IB DP", { years: [1, 2] }), product("dp-maths-aa-sl", "IB DP", { pool: "dp-maths-aa-hl", tier: "standard", years: [1, 2] })];
    const dpSource: TopicSource = {
      ...outlineFrom({ branches: [{ slug: "calculus", title: "Calculus", topics: [{ slug: "limits", title: "Limits", year: 1, subtopics: [{ slug: "basic", title: "Basic limits" }, { slug: "lhopital", title: "L'Hôpital's rule", extended: true }] }] }] }),
      practice: [{ topic: "calculus/limits", year: 1, extended: false, paper: null, count: 12 }],
    };
    const of = (slug: string) => {
      const p = dp.find((x) => x.slug === slug)!;
      return courseTopics(dpSource, scopeOf(p, dp), p).branches[0].topics[0].subtopics;
    };
    expect(of("dp-maths-aa-hl")).toEqual([
      { title: "Basic limits", tag: null },
      { title: "L'Hôpital's rule", tag: "HL only" },
    ]);
    expect(of("dp-maths-aa-sl")).toEqual([{ title: "Basic limits", tag: null }]);
  });
});

describe("validate: sub-topic tier flags", () => {
  it("accepts true, false or nothing on sub-topics and ultras", () => {
    expect(subtopicFlagErrors(content)).toEqual([]);
    expect(subtopicFlagErrors(null)).toEqual([]);
    expect(subtopicFlagErrors({ branches: [{ slug: "b", topics: [{ slug: "t", subtopics: [null, { slug: "s", extended: false, ultras: [null] }] }] }] })).toEqual([]);
  });

  it("rejects anything else", () => {
    const errs = subtopicFlagErrors({
      branches: [{ slug: "b", topics: [{ slug: "t", subtopics: [{ slug: "s", extended: "true", ultras: [{ slug: "u", extended: 1 }] }] }] }],
    });
    expect(errs).toEqual(["sub-topic b/t › s: extended is true or false", "ultra b/t › s/u: extended is true or false"]);
  });

  it("warns when a mastery question in an Extended sub-topic is not marked extended", () => {
    const suite = readSuite(content);
    const q = (code: string, section: string, extended?: boolean) =>
      ({ code, mode: "mastery", topic: "algebra/quadratics", section, extended, stem: "Solve.", parts: [] }) as unknown as ImportQuestion;
    const warnings = (questions: ImportQuestion[]) =>
      validateImport({ format: "ibgram-resources/1", product: { slug: "myp-extended-maths-4-5", kind: "suite" }, only: { topic: "algebra/quadratics" }, questions }, { suite, programme: "MYP" })
        .warnings.filter((w) => w.includes("Extended-only sub-topic"));
    expect(warnings([q("Q-1", "completing-the-square"), q("Q-2", "factorising/non-monic"), q("Q-3", "factorising/monic")])).toEqual([
      "algebra/quadratics: 2 mastery questions are in an Extended-only sub-topic but not marked extended",
    ]);
    expect(warnings([q("Q-1", "completing-the-square", true), q("Q-3", "factorising/monic")])).toEqual([]);
  });
});
