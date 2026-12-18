import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { scopesOpening } from "../access";
import { upgradedPrice } from "../upgrade";
import { standsAlone } from "../types";
import { validateImport } from "../validate";

const bundle = (includes: unknown) => ({
  format: "ibgram-resources/1",
  product: {
    slug: "myp-sciences-4-5",
    kind: "bundle",
    programme: "MYP",
    subject: "Sciences",
    title: "MYP 4 and 5 Sciences",
    summary: "Three courses in one purchase.",
    description: "Biology, Chemistry and Physics for MYP 4 and 5, in one purchase.",
    details: { includes },
    priceInr: 1,
    priceUsd: 299,
    accessDays: 730,
  },
  questions: [],
});

describe("bundles", () => {
  it("needs two or more other products, each once", () => {
    expect(validateImport(bundle(["myp-biology-4-5", "myp-physics-4-5"])).errors).toEqual([]);
    for (const bad of [undefined, ["myp-biology-4-5"], ["myp-biology-4-5", "myp-biology-4-5"], ["myp-biology-4-5", "myp-sciences-4-5"], ["Bad Slug", "x"]]) {
      expect(validateImport(bundle(bad)).errors.join(" ")).toMatch(/details\.includes/);
    }
  });

  it("opens a product through every bundle that lists it, besides its own grant and the pass", () => {
    const map = new Map([
      ["myp-sciences-4-5", ["myp-biology-4-5", "myp-physics-4-5"]],
      ["myp-complete-4-5", ["myp-extended-maths-4-5", "myp-biology-4-5"]],
    ]);
    expect(scopesOpening({ slug: "myp-biology-4-5", kind: "suite" }, map).sort()).toEqual(
      ["all", "product:myp-biology-4-5", "product:myp-complete-4-5", "product:myp-sciences-4-5"].sort(),
    );
    expect(scopesOpening({ slug: "myp-chemistry-4-5", kind: "suite" }, map)).toEqual(["all", "product:myp-chemistry-4-5"]);
  });
});

describe("Standard to Extended upgrade", () => {
  it("charges the difference, and the full price with no upgrade", () => {
    const extended = { slug: "myp-extended-maths-4-5", priceUsd: 139 };
    expect(upgradedPrice(extended, { fromSlug: "myp-standard-maths-4-5", fromTitle: "Standard", creditUsd: 109, until: null }).priceUsd).toBe(30);
    expect(upgradedPrice(extended, null).priceUsd).toBe(139);
  });
});

describe("pass worth", () => {
  it("counts each stand-alone product once: no pass, no bundles, no year or Standard slices of a course", () => {
    const shelf = [
      { slug: "all-access-pass", kind: "pass", details: {} },
      { slug: "myp-sciences-4-5", kind: "bundle", details: { includes: ["myp-biology-4-5"] } },
      { slug: "myp-biology-4", kind: "suite", details: { pool: "myp-biology-4-5", years: [4] } },
      { slug: "myp-standard-maths-4-5", kind: "suite", details: { pool: "myp-extended-maths-4-5", tier: "standard" } },
      { slug: "myp-biology-4-5", kind: "suite", details: { years: [4, 5] } },
      { slug: "ib-maths-ia-toolkit", kind: "toolkit", details: {} },
    ];
    expect(shelf.filter(standsAlone).map((p) => p.slug)).toEqual(["myp-biology-4-5", "ib-maths-ia-toolkit"]);
  });

  it("takes cent prices that floating point cannot hold exactly, and still refuses fractions of a cent", () => {
    const priced = (priceUsd: number) => {
      const file = bundle(["myp-biology-4-5", "myp-physics-4-5"]);
      return validateImport({ ...file, product: { ...file.product, priceUsd } }).errors;
    };
    for (const ok of [19.99, 9.95, 4.35, 2.12, 139]) expect(priced(ok)).toEqual([]);
    expect(priced(19.999).join(" ")).toMatch(/priceUsd/);
    // Positive but under a cent rounds to $0.00: refused, like zero, negatives and NaN.
    for (const bad of [1e-9, 0.004, 0, -1, Number.NaN]) expect(priced(bad).join(" ")).toMatch(/priceUsd/);
  });
});
