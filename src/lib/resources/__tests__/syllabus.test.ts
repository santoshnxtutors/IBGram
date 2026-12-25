import { describe, expect, it } from "vitest";

import { addsLine, explorerOf, glanceTiles, splitNumber } from "../syllabus";
import { courseTopics, outlineFrom, scopeOf, type CourseTopics, type ProductLike, type TopicSource } from "../topics-covered";
import type { ProductDetails } from "../types";

const product = (slug: string, programme: string, details: ProductDetails, title = slug): ProductLike => ({ slug, kind: "suite", title, programme, details });

/* ── MYP maths over two years, sold as Extended and Standard ───────── */

const myp: TopicSource = {
  ...outlineFrom({
    branches: [
      {
        slug: "number",
        title: "Number",
        topics: [
          { slug: "standard-form", title: "Standard form", year: 4, subtopics: [{ slug: "writing", title: "Writing", ultras: [] }] },
          { slug: "surds", title: "Surds", year: 5, extended: true, subtopics: [{ slug: "simplifying", title: "Simplifying surds", ultras: [] }] },
        ],
      },
      {
        slug: "algebra",
        title: "Algebra",
        topics: [
          { slug: "sequences", title: "Sequences", year: 4, subtopics: [] },
          {
            slug: "quadratics",
            title: "Quadratics",
            year: 5,
            subtopics: [
              { slug: "factorising", title: "Factorising", ultras: [] },
              { slug: "discriminant", title: "The discriminant", extended: true, ultras: [] },
            ],
          },
        ],
      },
    ],
    mocks: [{ key: "mock-1", title: "Mock 1", year: 5, tier: null, minutes: 120, summary: "" }],
  }),
  practice: [
    { topic: "number/standard-form", year: 4, extended: false, paper: null, mode: "bank", count: 30 },
    { topic: "number/standard-form", year: 4, extended: false, paper: null, mode: "ladder", count: 10 },
    { topic: "number/standard-form", year: 4, extended: false, paper: null, mode: "mastery", section: "writing", count: 6 },
    { topic: "number/surds", year: 5, extended: true, paper: null, mode: "bank", count: 20 },
    { topic: "number/surds", year: 5, extended: true, paper: null, mode: "mastery", section: "simplifying", count: 6 },
    { topic: "algebra/sequences", year: 4, extended: false, paper: null, count: 12 },
    { topic: "algebra/quadratics", year: 5, extended: false, paper: null, mode: "ladder", count: 15 },
    { topic: "algebra/quadratics", year: 5, extended: false, paper: null, mode: "mastery", section: "factorising", count: 6 },
    { topic: "algebra/quadratics", year: 5, extended: true, paper: null, mode: "mastery", section: "discriminant", count: 6 },
  ],
};
const mypAll = [
  product("myp-extended-maths-4-5", "MYP", { years: [4, 5] }, "MYP 4–5 Extended Mathematics"),
  product("myp-standard-maths-4-5", "MYP", { pool: "myp-extended-maths-4-5", tier: "standard", years: [4, 5] }, "MYP 4–5 Standard Mathematics"),
  product("myp-extended-maths-4", "MYP", { pool: "myp-extended-maths-4-5", years: [4] }),
];
const course = (slug: string, all = mypAll): CourseTopics => {
  const p = all.find((x) => x.slug === slug)!;
  return courseTopics(myp, scopeOf(p, all), p);
};

describe("courseTopics: at-a-glance counts", () => {
  it("counts ladders by topic, mastery sets by sub-topic family, and what Standard does not open", () => {
    const ext = course("myp-extended-maths-4-5");
    expect([ext.topics, ext.questions, ext.ladders, ext.sets, ext.mocks, ext.paper3]).toEqual([4, 111, 2, 4, 1, 0]);
    const lines = ext.branches.flatMap((b) => b.topics);
    expect(lines.map((t) => [t.title, t.added])).toEqual([
      ["Standard form", 0],
      ["Surds", 26],
      ["Sequences", 0],
      ["Quadratics", 6],
    ]);
  });

  it("Standard leaves out the Extended-only topic, sub-topic and their mastery sets", () => {
    const std = course("myp-standard-maths-4-5");
    expect([std.topics, std.questions, std.ladders, std.sets]).toEqual([3, 79, 2, 2]);
    expect(std.branches.flatMap((b) => b.topics).every((t) => t.added === 0)).toBe(true);
  });
});

describe("glanceTiles", () => {
  it("drops a tile whose count is 0 (no Paper 3 outside DP HL)", () => {
    expect(glanceTiles([course("myp-extended-maths-4-5")]).map((t) => [t.label, t.value])).toEqual([
      ["Topics", 4],
      ["Practice questions", 111],
      ["Ladders", 2],
      ["360° mastery sets", 4],
      ["Mock papers", 1],
    ]);
  });

  it("sums the courses of a bundle", () => {
    const tiles = glanceTiles([course("myp-extended-maths-4-5"), course("myp-standard-maths-4-5")]);
    expect(tiles.find((t) => t.key === "questions")?.value).toBe(190);
  });

  it("nothing at all for no courses", () => {
    expect(glanceTiles([])).toEqual([]);
  });
});

describe("splitNumber", () => {
  it("takes a syllabus number off the front of a title", () => {
    expect(splitNumber("5.12 First principles")).toEqual({ number: "5.12", name: "First principles" });
    expect(splitNumber("3.1 3D distance, midpoint and angles")).toEqual({ number: "3.1", name: "3D distance, midpoint and angles" });
  });

  it("leaves a plain title alone", () => {
    expect(splitNumber("Quadratics")).toEqual({ number: null, name: "Quadratics" });
    expect(splitNumber("3D shapes")).toEqual({ number: null, name: "3D shapes" });
    expect(splitNumber("2024 data")).toEqual({ number: null, name: "2024 data" });
  });
});

describe("explorerOf: numbering", () => {
  it("MYP over two years: year groups, branch numbers by place, topic numbers running on across years", () => {
    const ex = explorerOf(course("myp-extended-maths-4-5"));
    expect(ex.groups.map((g) => g.label)).toEqual(["MYP 4", "MYP 5"]);
    expect(ex.groups.map((g) => g.branches.map((b) => [b.number, b.title, b.topics.map((t) => `${t.number} ${t.name}`)]))).toEqual([
      [
        ["1", "Number", ["1.1 Standard form"]],
        ["2", "Algebra", ["2.1 Sequences"]],
      ],
      [
        ["1", "Number", ["1.2 Surds"]],
        ["2", "Algebra", ["2.2 Quadratics"]],
      ],
    ]);
    expect(ex.groups.map((g) => [g.topics, g.count])).toEqual([
      [2, 58],
      [2, 53],
    ]);
  });

  it("a single year is not split", () => {
    const ex = explorerOf(course("myp-extended-maths-4"));
    expect(ex.groups).toHaveLength(1);
    expect(ex.groups[0].label).toBeNull();
    expect(ex.groups[0].branches.flatMap((b) => b.topics.map((t) => t.number))).toEqual(["1.1", "2.1"]);
  });

  it("DP keeps the syllabus numbers in its titles", () => {
    const dp: TopicSource = {
      ...outlineFrom({
        branches: [
          { slug: "number", title: "Number and algebra", topics: [{ slug: "a", title: "1.1 Scientific notation", subtopics: [] }, { slug: "b", title: "1.15 Proof", extended: true, subtopics: [] }] },
          { slug: "calculus", title: "Calculus", topics: [{ slug: "c", title: "5.1 Limits", subtopics: [] }] },
        ],
      }),
      practice: [
        { topic: "number/a", year: null, extended: false, paper: "P1", count: 10 },
        { topic: "number/b", year: null, extended: true, paper: "P1", count: 5 },
        { topic: "calculus/c", year: null, extended: false, paper: "P3", count: 3 },
      ],
    };
    const all = [product("dp-maths-aa-hl", "IB DP", { years: [1, 2] }), product("dp-maths-aa-sl", "IB DP", { pool: "dp-maths-aa-hl", tier: "standard", years: [1, 2] })];
    const hl = courseTopics(dp, scopeOf(all[0], all), all[0]);
    expect(hl.paper3).toBe(3);
    const ex = explorerOf(hl);
    expect(ex.groups[0].label).toBeNull();
    expect(ex.groups[0].branches.map((b) => [b.number, b.topics.map((t) => [t.number, t.name])])).toEqual([
      [
        "1",
        [
          ["1.1", "Scientific notation"],
          ["1.15", "Proof"],
        ],
      ],
      ["5", [["5.1", "Limits"]]],
    ]);
    // HL adds the AHL topic and, in shared topics, Paper 3.
    expect(ex.adds).toEqual({ tier: "HL", lower: "SL", topics: 1, subtopics: 0, questions: 8 });
    const sl = courseTopics(dp, scopeOf(all[1], all), all[1]);
    expect(sl.paper3).toBe(0);
    expect(explorerOf(sl).adds).toBeNull();
  });
});

describe("explorerOf: what the higher tier adds", () => {
  it("flags whole topics and topics with tagged sub-topics, and sums them", () => {
    const ex = explorerOf(course("myp-extended-maths-4-5"));
    const flags = ex.groups.flatMap((g) => g.branches.flatMap((b) => b.topics.map((t) => [t.name, t.adds])));
    expect(flags).toEqual([
      ["Standard form", null],
      ["Sequences", null],
      ["Surds", "all"],
      ["Quadratics", "some"],
    ]);
    expect(ex.adds).toEqual({ tier: "Extended", lower: "Standard", topics: 1, subtopics: 1, questions: 32 });
    expect(ex.groups[0].adds).toEqual({ topics: 0, subtopics: 0 });
    expect(ex.groups[1].branches.map((b) => b.adds)).toEqual([
      { topics: 1, subtopics: 0 },
      { topics: 0, subtopics: 1 },
    ]);
  });

  it("no toggle on Standard, nor without a Standard sibling", () => {
    expect(explorerOf(course("myp-standard-maths-4-5")).adds).toBeNull();
    const alone = mypAll.filter((p) => p.slug !== "myp-standard-maths-4-5");
    const ex = explorerOf(course("myp-extended-maths-4-5", alone));
    expect(ex.adds).toBeNull();
    expect(ex.groups.flatMap((g) => g.branches.flatMap((b) => b.topics)).every((t) => t.adds === null)).toBe(true);
  });

  it("says it in words", () => {
    expect(addsLine({ topics: 6, subtopics: 9 })).toBe("6 topics and 9 sub-topics");
    expect(addsLine({ topics: 1, subtopics: 0 })).toBe("1 topic");
    expect(addsLine({ topics: 0, subtopics: 1 })).toBe("1 sub-topic");
  });
});
