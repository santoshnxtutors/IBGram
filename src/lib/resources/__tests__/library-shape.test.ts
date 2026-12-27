import { describe, expect, it } from "vitest";

import { byProgramme, opensAllOf, questionsOpenTo, splitRepeats, studyTotals, worthOffering } from "../library-shape";
import type { CatalogueItem, ProductDetails } from "../types";

const make = (slug: string, details: ProductDetails, kind = "suite", programme = "MYP"): CatalogueItem =>
  ({ id: `id-${slug}`, slug, kind, programme, title: slug, details, position: 0, subject: null, level: null }) as unknown as CatalogueItem;

const both = make("maths", { years: [4, 5] });
const four = make("maths-4", { years: [4], pool: "maths" });
const standard = make("maths-std", { years: [4, 5], pool: "maths", tier: "standard" });
const trial = make("maths-trial", { years: [4, 5], pool: "maths", trial: { course: "maths" } } as ProductDetails);
const pass = make("maths-exam", { years: [4, 5], pool: "maths", accessUntil: "2027-05-31" });
const biology = make("biology", { years: [4, 5] });
const bundle = make("both-bundle", { includes: ["maths", "biology"] }, "bundle");

// As sold: SL sits inside HL, so the library lists HL only, while the passes name both.
const higher = make("aa-hl", { years: [1, 2], includes: ["aa-sl"] }, "suite", "IB DP");
const aaPass = make("aa-exam", { includes: ["aa-hl", "aa-sl"], accessUntil: "2027-05-31" }, "bundle", "IB DP");
const aaSlPass = make("aa-sl-exam", { includes: ["aa-sl"], accessUntil: "2027-05-31" }, "bundle", "IB DP");

const JUNE = new Date("2027-06-01T00:00:00Z");
const DEC = new Date("2028-12-01T00:00:00Z");
const slugs = (list: { item: CatalogueItem }[]) => list.map((x) => x.item.slug);

describe("opensAllOf", () => {
  it("compares years and tier inside one course only", () => {
    expect(opensAllOf(both, four)).toBe(true);
    expect(opensAllOf(four, both)).toBe(false);
    expect(opensAllOf(both, standard)).toBe(true);
    expect(opensAllOf(standard, both)).toBe(false);
    expect(opensAllOf(both, biology)).toBe(false);
  });

  it("never lets a trial stand in for the course", () => {
    expect(opensAllOf(trial, both)).toBe(false);
    expect(opensAllOf(both, trial)).toBe(true);
  });
});

describe("splitRepeats", () => {
  it("keeps the full course and folds away every other way in, whatever order they come in", () => {
    const owned = [trial, pass, four, standard, bundle, both, biology].map((item) => ({ item, until: null }));
    for (const list of [owned, [...owned].reverse()]) {
      const { shown, repeats } = splitRepeats(list);
      expect(slugs(shown).sort()).toEqual(["biology", "maths"]);
      expect(shown.length + repeats.length).toBe(list.length);
    }
  });

  it("shows the full course while it lasts, then the smaller product that outlives it", () => {
    const smaller = { item: four, until: DEC };
    expect(slugs(splitRepeats([smaller, { item: both, until: JUNE }]).shown)).toEqual(["maths"]);
    expect(slugs(splitRepeats([smaller]).shown)).toEqual(["maths-4"]);
  });

  it("shows whichever of two equal ways in lasts longest", () => {
    expect(slugs(splitRepeats([{ item: both, until: JUNE }, { item: pass, until: DEC }]).shown)).toEqual(["maths-exam"]);
  });

  it("shows the only way in, even when it is a trial or an exam pass", () => {
    expect(slugs(splitRepeats([{ item: trial, until: JUNE }]).shown)).toEqual(["maths-trial"]);
    expect(slugs(splitRepeats([{ item: pass, until: JUNE }]).shown)).toEqual(["maths-exam"]);
  });

  it("keeps a bundle in view when one of its courses is not on the list", () => {
    expect(slugs(splitRepeats([{ item: bundle, until: null }, { item: both, until: null }]).shown)).toEqual(["both-bundle", "maths"]);
  });
});

describe("SL inside HL", () => {
  it("folds away passes that name both, and does not sell them to an HL holder", () => {
    const { shown, repeats } = splitRepeats([aaPass, higher, aaSlPass].map((item) => ({ item, until: null })));
    expect(slugs(shown)).toEqual(["aa-hl"]);
    expect(slugs(repeats)).toEqual(["aa-exam", "aa-sl-exam"]);
    expect(worthOffering([aaPass, aaSlPass, bundle], [{ item: higher, until: null }])).toEqual([bundle]);
  });
});

describe("worthOffering", () => {
  it("does not sell a smaller version of a course held in full, or a bundle of nothing new", () => {
    const owned = [{ item: both, until: null }, { item: biology, until: null }];
    expect(worthOffering([four, standard, bundle], owned)).toEqual([]);
  });

  it("still offers a bundle with something new, and the full course to an exam-pass or trial holder", () => {
    expect(worthOffering([bundle, standard, biology], [{ item: both, until: null }])).toEqual([bundle, biology]);
    expect(worthOffering([both], [{ item: pass, until: JUNE }])).toEqual([both]);
    expect(worthOffering([both], [{ item: trial, until: JUNE }])).toEqual([both]);
    expect(worthOffering([both], [{ item: standard, until: null }])).toEqual([both]);
  });

  it("always offers the Family Pass", () => {
    const family = make("family", { family: true, includes: ["maths"] }, "bundle");
    expect(worthOffering([family], [{ item: both, until: null }])).toEqual([family]);
  });
});

describe("questionsOpenTo", () => {
  const rows = [
    { productId: "p", year: null, extended: false, count: 100 },
    { productId: "p", year: 4, extended: false, count: 20 },
    { productId: "p", year: 5, extended: true, count: 3 },
    { productId: "other", year: null, extended: false, count: 999 },
  ];
  it("follows the years and the tier", () => {
    expect(questionsOpenTo(both, "p", rows)).toBe(123);
    expect(questionsOpenTo(four, "p", rows)).toBe(120);
    expect(questionsOpenTo(standard, "p", rows)).toBe(120);
  });
});

describe("studyTotals", () => {
  const work = (over = {}) => ({ tried: 10, got: 8, outOf: 20, week: 2, mistakes: 3, due: 1, ...over });
  it("adds courses up, counts a shared course once and names the one with most waiting", () => {
    const totals = studyTotals([
      { item: both, course: work() },
      { item: four, course: work() },
      { item: biology, course: work({ mistakes: 5, due: 0 }) },
    ]);
    expect(totals).toMatchObject({ tried: 20, got: 16, outOf: 40, mistakes: 8, due: 1, mistakesIn: { item: biology, count: 5 }, dueIn: { item: both, count: 1 } });
  });
  it("is null before any work", () => {
    expect(studyTotals([{ item: both, course: work({ tried: 0, due: 0 }) }])).toBeNull();
  });
});

it("groups by programme, first seen first", () => {
  const dp = make("aa", {}, "suite", "IB DP");
  expect(byProgramme([{ item: dp }, { item: both }, { item: biology }]).map((g) => [g.name, g.entries.length])).toEqual([["IB Diploma", 1], ["MYP", 2]]);
});
