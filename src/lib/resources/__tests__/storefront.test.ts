import { describe, expect, it } from "vitest";

import type { PriceView } from "../money";
import { dpCourses, mypOffers, mypPick, packSaving, stepUp } from "../storefront";
import type { CatalogueItem, ProductDetails } from "../types";

const NOW = new Date("2026-12-27T00:00:00Z");
const item = (slug: string, over: Partial<CatalogueItem> & { details?: ProductDetails } = {}): CatalogueItem =>
  ({ id: slug, slug, kind: "suite", programme: "MYP", subject: null, level: null, code: null, title: slug, summary: "", description: "", priceInr: 0, priceUsd: 1, accessDays: 730, position: 0, questionCount: 0, details: {}, ...over }) as CatalogueItem;

const course = (slug: string, subject: string, details: ProductDetails) => item(slug, { subject, details });
const bundle = (slug: string, details: ProductDetails) => item(slug, { kind: "bundle", details });
const both = { years: [4, 5] };
const shelf = [
  course("ext", "Mathematics", { ...both, tier: "extended" }),
  course("std", "Mathematics", { ...both, tier: "standard", pool: "ext" }),
  course("bio", "Biology", both),
  course("chem", "Chemistry", both),
  bundle("sciences", { ...both, includes: ["bio", "chem"] }),
  bundle("all-ext", { ...both, includes: ["ext", "bio", "chem"] }),
  bundle("all-std", { ...both, includes: ["std", "bio", "chem"] }),
  bundle("exam-ext", { ...both, includes: ["ext", "bio", "chem"], accessUntil: "2027-05-31" }),
  bundle("exam-old", { ...both, includes: ["std", "bio", "chem"], accessUntil: "2026-05-31" }),
  course("ext-4", "Mathematics", { years: [4], tier: "extended", pool: "ext" }),
  item("family", { kind: "bundle", programme: "MYP", details: { family: true, includes: ["ext", "bio"] } as ProductDetails }),
];
const rows = [
  { productId: "ext", year: 4, extended: false, count: 10 },
  { productId: "ext", year: 5, extended: false, count: 20 },
  { productId: "ext", year: 5, extended: true, count: 5 },
  { productId: "bio", year: null, extended: false, count: 7 },
  { productId: "chem", year: null, extended: false, count: 3 },
];
const usd = (amounts: Record<string, number>) => Object.fromEntries(Object.entries(amounts).map(([slug, amount]) => [slug, { USD: { currency: "USD", amount, label: `$${amount}` } as PriceView }]));

describe("MYP offers", () => {
  const offers = mypOffers(shelf, rows, NOW);
  const slugs = (span: "both" | "exam" | "4" | "5", level: "extended" | "standard") => {
    const { pack, rest } = mypPick(offers, { span, level });
    return [pack?.slug ?? null, ...rest.map((offer) => offer.slug)];
  };

  it("leads each pair of answers to the fullest pack, then the parts, never the other maths level", () => {
    expect(slugs("both", "extended")).toEqual(["all-ext", "sciences", "ext", "bio", "chem"]);
    expect(slugs("both", "standard")).toEqual(["all-std", "sciences", "std", "bio", "chem"]);
    expect(slugs("4", "extended")).toEqual([null, "ext-4"]);
  });

  it("shows an exam pass only for its own answer and only until its date", () => {
    expect(slugs("exam", "extended")).toEqual(["exam-ext"]);
    expect(slugs("exam", "standard")).toEqual([null]);
  });

  it("reaches every product on sale but the Family Pass through some pair of answers", () => {
    const reached = new Set((["both", "exam", "4", "5"] as const).flatMap((span) => (["extended", "standard"] as const).flatMap((level) => slugs(span, level))));
    for (const offer of offers) expect(reached).toContain(offer.slug);
    expect(offers.map((offer) => offer.slug)).not.toContain("family");
  });

  it("counts what each one opens: Standard without the Extended questions, a pack as the sum of its courses", () => {
    const of = (slug: string) => offers.find((offer) => offer.slug === slug)!;
    expect(of("ext").questions).toBe(35);
    expect(of("std").questions).toBe(30);
    expect(of("ext-4").questions).toBe(10);
    expect(of("all-ext").questions).toBe(45);
    expect(of("all-std").subjects.map((s) => s.name)).toEqual(["Standard Maths", "Biology", "Chemistry"]);
  });

  it("claims a saving only when every part has a price, for the same time, and something is saved", () => {
    const of = (slug: string) => offers.find((offer) => offer.slug === slug)!;
    const prices = usd({ "all-ext": 300, ext: 139, bio: 139, chem: 139, "exam-ext": 200, sciences: 278 });
    expect(packSaving(of("all-ext"), prices, "USD")).toEqual({ amount: 117, apart: 417 });
    expect(packSaving(of("sciences"), prices, "USD")).toBeNull();
    expect(packSaving(of("exam-ext"), prices, "USD")).toBeNull();
    expect(packSaving(of("all-ext"), prices, "INR")).toBeNull();
    expect(packSaving(of("all-ext"), usd({ "all-ext": 300, ext: 139, bio: 139 }), "USD")).toBeNull();
  });

  it("says how little more the full pack costs, and nothing when the step is large", () => {
    const of = (slug: string) => offers.find((offer) => offer.slug === slug)!;
    expect(stepUp(of("sciences"), of("all-ext"), usd({ sciences: 299, "all-ext": 329 }), "USD")).toBe(30);
    expect(stepUp(of("sciences"), of("all-std"), usd({ sciences: 299, "all-std": 299 }), "USD")).toBe(0);
    expect(stepUp(of("sciences"), of("all-ext"), usd({ sciences: 200, "all-ext": 329 }), "USD")).toBeNull();
    expect(stepUp(of("bio"), of("all-ext"), usd({ bio: 320, "all-ext": 329 }), "USD")).toBeNull();
  });
});

describe("DP courses", () => {
  it("shows a course once, its ways in the set order, passes past their date dropped", () => {
    const dp = (slug: string, option: string, over: Partial<CatalogueItem> = {}, details: object = {}) =>
      item(slug, { programme: "IB DP", subject: "Mathematics", code: "AA", ...over, details: { choice: { course: "aa", option, ...(option === "full" && { name: "IB Maths AA" }) }, ...details } as ProductDetails });
    const items = [
      dp("trial", "trial", { kind: "bundle" }, { includes: ["hl"] }),
      dp("sl", "sl", {}, { tier: "standard", pool: "hl" }),
      dp("old", "exam", { kind: "bundle" }, { includes: ["hl"], accessUntil: "2026-05-31" }),
      dp("exam", "exam", { kind: "bundle" }, { includes: ["hl", "sl"], accessUntil: "2027-05-31" }),
      dp("hl", "full"),
    ];
    const [aa, ...none] = dpCourses(items, [{ productId: "hl", year: null, extended: true, count: 50 }, { productId: "hl", year: null, extended: false, count: 40 }], NOW);
    expect(none).toEqual([]);
    expect(aa.name).toBe("IB Maths AA");
    expect(aa.offers.map((offer) => offer.slug)).toEqual(["hl", "sl", "exam", "trial"]);
    expect(aa.offers[2].questions).toBe(aa.offers[0].questions);
  });
});
