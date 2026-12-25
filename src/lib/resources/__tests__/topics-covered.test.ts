import { describe, expect, it } from "vitest";

import { courseTopics, coursesOf, outlineFrom, scopeOf, topicsCovered, topicsLine, type ProductLike, type TopicSource } from "../topics-covered";
import type { ProductDetails } from "../types";

const product = (slug: string, kind: string, programme: string, details: ProductDetails, title = slug): ProductLike => ({ slug, kind, title, programme, details });

/* ── MYP maths: one pool, sold by year and by tier ─────────────────── */

const mypContent = {
  branches: [
    {
      slug: "number",
      title: "Number",
      topics: [
        { slug: "standard-form", title: "Standard form", year: 4, subtopics: [{ slug: "writing", title: "Writing numbers in standard form", ultras: [] }] },
        { slug: "surds", title: "Surds", year: 5, extended: true, subtopics: [{ slug: "simplifying", title: "Simplifying surds", ultras: [] }] },
        { slug: "empty", title: "Not written yet", year: 4, subtopics: [] },
      ],
    },
    {
      slug: "algebra",
      title: "Algebra",
      topics: [
        { slug: "sequences", title: "Sequences", year: 4, subtopics: [] },
        { slug: "quadratics", title: "Quadratics", year: 5, subtopics: [] },
      ],
    },
  ],
  mocks: [
    { key: "mock-1", title: "Mock 1", year: 5, tier: "extended", minutes: 120, summary: "" },
    { key: "mock-2", title: "Mock 2", year: 5, tier: "standard", minutes: 120, summary: "" },
    { key: "mock-3", title: "Mock 3", year: 4, minutes: 120, summary: "" },
  ],
};

const myp: TopicSource = {
  ...outlineFrom(mypContent),
  practice: [
    { topic: "number/standard-form", year: 4, extended: false, paper: null, count: 40 },
    { topic: "number/surds", year: 5, extended: true, paper: null, count: 30 },
    { topic: "algebra/sequences", year: 4, extended: false, paper: null, count: 20 },
    { topic: "algebra/quadratics", year: 5, extended: false, paper: null, count: 50 },
    // An Extended-only question inside a topic open to both tiers.
    { topic: "algebra/quadratics", year: 5, extended: true, paper: null, count: 7 },
  ],
};

const mypAll: ProductLike[] = [
  product("myp-extended-maths-4-5", "suite", "MYP", { years: [4, 5] }, "MYP 4–5 Extended Mathematics"),
  product("myp-extended-maths-4", "suite", "MYP", { pool: "myp-extended-maths-4-5", years: [4] }),
  product("myp-extended-maths-5", "suite", "MYP", { pool: "myp-extended-maths-4-5", years: [5] }),
  product("myp-standard-maths-4-5", "suite", "MYP", { pool: "myp-extended-maths-4-5", tier: "standard", years: [4, 5] }, "MYP 4–5 Standard Mathematics"),
  product("myp-biology-4-5", "suite", "MYP", { years: [4, 5] }, "MYP 4–5 Biology"),
];
const by = (slug: string) => mypAll.find((p) => p.slug === slug)!;

describe("courseTopics: MYP tiers and years", () => {
  it("Extended shows every topic with a question, Extended-only ones tagged", () => {
    const c = courseTopics(myp, scopeOf(by("myp-extended-maths-4-5"), mypAll), by("myp-extended-maths-4-5"));
    expect(c.branches.map((b) => b.title)).toEqual(["Number", "Algebra"]);
    expect(c.branches[0].topics.map((t) => [t.title, t.count, t.tag])).toEqual([
      ["Standard form", 40, null],
      ["Surds", 30, "Extended"],
    ]);
    expect(c.branches[1].topics.find((t) => t.title === "Quadratics")?.count).toBe(57);
    expect(c.topics).toBe(4);
    expect(c.questions).toBe(147);
    expect(c.mocks).toBe(2); // mock-1 (extended) and mock-3 (both); not the Standard paper
  });

  it("hides topics with no published question", () => {
    const c = courseTopics(myp, scopeOf(by("myp-extended-maths-4-5"), mypAll), by("myp-extended-maths-4-5"));
    expect(c.branches.flatMap((b) => b.topics.map((t) => t.title))).not.toContain("Not written yet");
  });

  it("Standard hides Extended-only topics and Extended-only questions", () => {
    const c = courseTopics(myp, scopeOf(by("myp-standard-maths-4-5"), mypAll), by("myp-standard-maths-4-5"));
    const titles = c.branches.flatMap((b) => b.topics.map((t) => t.title));
    expect(titles).not.toContain("Surds");
    expect(c.branches[1].topics.find((t) => t.title === "Quadratics")?.count).toBe(50);
    expect(c.questions).toBe(110);
    expect(c.branches.flatMap((b) => b.topics).every((t) => t.tag === null)).toBe(true);
    expect(c.mocks).toBe(2); // mock-2 (standard) and mock-3 (both)
  });

  it("a single-year product shows only that year's topics", () => {
    const four = courseTopics(myp, scopeOf(by("myp-extended-maths-4"), mypAll), by("myp-extended-maths-4"));
    expect(four.branches.flatMap((b) => b.topics.map((t) => t.title))).toEqual(["Standard form", "Sequences"]);
    expect(four.mocks).toBe(1);
    const five = courseTopics(myp, scopeOf(by("myp-extended-maths-5"), mypAll), by("myp-extended-maths-5"));
    expect(five.branches.flatMap((b) => b.topics.map((t) => t.title))).toEqual(["Surds", "Quadratics"]);
  });

  it("no Extended tag when the pool is not also sold as Standard (sciences)", () => {
    const alone = mypAll.filter((p) => p.slug !== "myp-standard-maths-4-5");
    expect(scopeOf(by("myp-extended-maths-4-5"), alone).tag).toBeNull();
  });
});

/* ── DP: HL holds SL; SL hides AHL and Paper 3 ─────────────────────── */

const dp: TopicSource = {
  ...outlineFrom({
    branches: [
      {
        slug: "calculus",
        title: "Calculus",
        topics: [
          { slug: "sl-5-1", title: "5.1 Limits", subtopics: [] },
          { slug: "ahl-5-12", title: "5.12 First principles", extended: true, subtopics: [] },
        ],
      },
    ],
    mocks: [
      { key: "sl-mock-1-p1", title: "SL 1 P1", minutes: 90, summary: "", tier: "standard" },
      { key: "hl-mock-1-p1", title: "HL 1 P1", minutes: 120, summary: "", tier: "extended" },
      { key: "hl-mock-1-p3", title: "HL 1 P3", minutes: 60, summary: "", tier: null },
    ],
  }),
  practice: [
    { topic: "calculus/sl-5-1", year: null, extended: false, paper: "P1", count: 25 },
    { topic: "calculus/sl-5-1", year: null, extended: false, paper: "P3", count: 4 },
    { topic: "calculus/ahl-5-12", year: null, extended: true, paper: "P2", count: 12 },
  ],
};
const dpAll: ProductLike[] = [
  product("dp-maths-aa-hl", "suite", "IB DP", { years: [1, 2], includes: ["dp-maths-aa-sl"] }, "IB Maths AA HL"),
  product("dp-maths-aa-sl", "suite", "IB DP", { pool: "dp-maths-aa-hl", tier: "standard", years: [1, 2] }, "IB Maths AA SL"),
  product("dp-maths-aa-exam-2027", "bundle", "IB DP", { includes: ["dp-maths-aa-hl", "dp-maths-aa-sl"], accessUntil: "2027-05-31" }),
];

describe("courseTopics: DP SL and HL", () => {
  it("HL shows AHL topics tagged HL only, Paper 3 counted", () => {
    const hl = dpAll[0];
    const c = courseTopics(dp, scopeOf(hl, dpAll), hl);
    expect(c.branches[0].topics.map((t) => [t.title, t.count, t.tag])).toEqual([
      ["5.1 Limits", 29, null],
      ["5.12 First principles", 12, "HL only"],
    ]);
    expect(c.mocks).toBe(2); // the HL paper and the shared P3; not the SL paper
  });

  it("SL hides AHL topics, Paper 3 questions and Paper 3 mocks", () => {
    const sl = dpAll[1];
    const c = courseTopics(dp, scopeOf(sl, dpAll), sl);
    expect(c.branches[0].topics.map((t) => [t.title, t.count])).toEqual([["5.1 Limits", 25]]);
    expect(c.mocks).toBe(1);
  });
});

/* ── Bundles and passes ────────────────────────────────────────────── */

const bio: TopicSource = {
  ...outlineFrom({ branches: [{ slug: "cells", title: "Cells", topics: [{ slug: "microscopy", title: "Cells and microscopy", year: 4, subtopics: [] }] }] }),
  practice: [{ topic: "cells/microscopy", year: 4, extended: false, paper: null, count: 9 }],
};
const sources = { "myp-extended-maths-4-5": myp, "myp-biology-4-5": bio, "dp-maths-aa-hl": dp };

describe("topicsCovered: bundles and passes", () => {
  it("a bundle shows one block per course with its own counts", () => {
    const bundle = product("myp-complete-4-5", "bundle", "MYP", { includes: ["myp-extended-maths-4-5", "myp-biology-4-5"], years: [4, 5] });
    const out = topicsCovered(bundle, [...mypAll, bundle], sources);
    expect(out?.mode).toBe("courses");
    if (out?.mode !== "courses") throw new Error("expected courses");
    expect(out.compact).toBe(false);
    expect(out.courses.map((c) => [c.slug, c.topics, c.questions])).toEqual([
      ["myp-extended-maths-4-5", 4, 147],
      ["myp-biology-4-5", 1, 9],
    ]);
    expect(topicsLine(out.courses)).toBe("5 topics · 156 practice questions, plus 2 mock papers");
  });

  it("a Standard bundle counts Standard maths only", () => {
    const bundle = product("myp-standard-maths-biology-4-5", "bundle", "MYP", { includes: ["myp-standard-maths-4-5", "myp-biology-4-5"] });
    const out = topicsCovered(bundle, [...mypAll, bundle], sources);
    if (out?.mode !== "courses") throw new Error("expected courses");
    expect(out.courses[0].questions).toBe(110);
  });

  it("a DP exam pass lists HL once (HL already holds SL)", () => {
    expect(coursesOf(dpAll[2], dpAll).map((p) => p.slug)).toEqual(["dp-maths-aa-hl"]);
    const slOnly = product("dp-maths-aa-sl-exam-2027", "bundle", "IB DP", { includes: ["dp-maths-aa-sl"] });
    const out = topicsCovered(slOnly, [...dpAll, slOnly], sources);
    if (out?.mode !== "courses") throw new Error("expected courses");
    expect(out.courses[0].questions).toBe(25);
  });

  it("the Family Pass is a compact list without duplicates", () => {
    const fam = product("family-pass", "bundle", "All", { family: true, includes: mypAll.map((p) => p.slug) });
    const out = topicsCovered(fam, [...mypAll, fam], sources);
    if (out?.mode !== "courses") throw new Error("expected courses");
    expect(out.compact).toBe(true);
    expect(out.courses.map((c) => c.slug)).toEqual(["myp-extended-maths-4-5", "myp-biology-4-5"]);
  });

  it("an all-access pass covers every suite once", () => {
    const pass = product("all-access", "pass", "All", {});
    const out = topicsCovered(pass, [...mypAll, ...dpAll, pass], sources);
    if (out?.mode !== "courses") throw new Error("expected courses");
    expect(out.courses.map((c) => c.slug)).toEqual(["myp-extended-maths-4-5", "myp-biology-4-5", "dp-maths-aa-hl"]);
  });

  it("other kinds, and suites with no tree, show nothing", () => {
    expect(topicsCovered(product("igcse-0580-mock-1", "mock", "IGCSE", {}), mypAll, sources)).toBeNull();
    expect(topicsCovered(product("igcse-physics", "suite", "IGCSE", {}), mypAll, sources)).toBeNull();
  });
});

describe("no free content", () => {
  it("carries topic names and counts, never question text", () => {
    const withText = {
      ...mypContent,
      branches: mypContent.branches.map((b) => ({ ...b, topics: b.topics.map((t) => ({ ...t, keyIdeas: "SECRET key idea", stem: "SECRET stem" })) })),
      answers: "SECRET answer",
    };
    const source: TopicSource = { ...outlineFrom(withText), practice: myp.practice };
    const out = topicsCovered(by("myp-extended-maths-4-5"), mypAll, { "myp-extended-maths-4-5": source });
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/SECRET|stem|answer|solution|keyIdeas/i);
    expect(json).toContain("Standard form");
  });
});
