import { describe, expect, it } from "vitest";

import { findDuplicates, normaliseValue } from "../duplicates";

describe("normaliseValue", () => {
  it("collapses the spellings that are the same title to a reader", () => {
    expect(normaliseValue("IB Tutor in Dubai  | IB Gram")).toBe("ib tutor in dubai | ib gram");
    expect(normaliseValue("IB tutor in Dubai | IB Gram")).toBe("ib tutor in dubai | ib gram");
  });

  it("drops a trailing separator left by a template", () => {
    expect(normaliseValue("IB Tutor in Dubai |")).toBe("ib tutor in dubai");
    expect(normaliseValue("IB Tutor in Dubai -")).toBe("ib tutor in dubai");
  });

  it("treats blank and missing as nothing", () => {
    expect(normaliseValue("   ")).toBe("");
    expect(normaliseValue(null)).toBe("");
    expect(normaliseValue(undefined)).toBe("");
  });
});

describe("findDuplicates", () => {
  it("passes a set of distinct pages", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a/", title: "A", description: "a desc", h1: "A h1" },
        { path: "/b/", title: "B", description: "b desc", h1: "B h1" },
      ],
    });
    expect(report.groups).toEqual([]);
    expect(report.pages).toBe(2);
    expect(report.verdict).toContain("distinct");
  });

  it("groups two pages whose titles differ only in case and spacing", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a/", title: "IB Tutor in Dubai  | IB Gram" },
        { path: "/b/", title: "ib tutor in dubai | IB Gram" },
      ],
      fields: ["title"],
    });
    expect(report.total).toBe(1);
    expect(report.groups[0]!.count).toBe(2);
    expect(report.groups[0]!.paths).toEqual(["/a/", "/b/"]);
  });

  // Forty pages with no description are a MISSING-description defect, and
  // folding them in here produces one huge group that buries every real one.
  it("never groups blanks together", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a/", description: "" },
        { path: "/b/", description: null },
        { path: "/c/", description: "   " },
      ],
      fields: ["description"],
    });
    expect(report.groups).toEqual([]);
    expect(report.blankByField.description).toBe(3);
  });

  it("names the content set, because one set means one template", () => {
    const report = findDuplicates({
      pages: [
        { path: "/uae/dubai/", h1: "IB and IGCSE Tutors" },
        { path: "/uae/sharjah/", h1: "IB and IGCSE Tutors" },
        { path: "/uae/ajman/", h1: "IB and IGCSE Tutors" },
      ],
      fields: ["h1"],
    });
    expect(report.groups[0]!.sets).toEqual(["uae"]);
    expect(report.verdict).toContain("/uae/");
    expect(report.verdict).toContain("that is a template");
  });

  it("counts a page once however many fields it duplicates", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a/", title: "Same", description: "Same", h1: "Same" },
        { path: "/b/", title: "Same", description: "Same", h1: "Same" },
      ],
    });
    expect(report.total).toBe(3);
    expect(report.affectedPages).toBe(2);
    expect(report.byField).toEqual({ title: 1, description: 1, h1: 1 });
  });

  it("treats the two spellings of one URL as one page, not two duplicates", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a", title: "Same" },
        { path: "/a/", title: "Same" },
      ],
      fields: ["title"],
    });
    expect(report.groups).toEqual([]);
    expect(report.pages).toBe(1);
  });

  it("caps the paths inside a group and says that it did", () => {
    const pages = Array.from({ length: 12 }, (_, i) => ({ path: `/p${i}/`, title: "Same" }));
    const report = findDuplicates({ pages, fields: ["title"], pathsPerGroup: 3 });
    const group = report.groups[0]!;
    expect(group.count).toBe(12);
    expect(group.paths).toHaveLength(3);
    expect(group.pathsCapped).toBe(true);
  });

  it("caps the group list but never the counts", () => {
    const pages = Array.from({ length: 30 }, (_, i) => [
      { path: `/a${i}/`, title: `T${i}` },
      { path: `/b${i}/`, title: `T${i}` },
    ]).flat();
    const report = findDuplicates({ pages, fields: ["title"], limit: 5 });
    expect(report.groups).toHaveLength(5);
    expect(report.total).toBe(30);
    expect(report.capped).toBe(true);
  });

  it("puts the biggest group first", () => {
    const report = findDuplicates({
      pages: [
        { path: "/a/", title: "Pair" },
        { path: "/b/", title: "Pair" },
        { path: "/c/", title: "Trio" },
        { path: "/d/", title: "Trio" },
        { path: "/e/", title: "Trio" },
      ],
      fields: ["title"],
    });
    expect(report.groups[0]!.value).toBe("trio");
    expect(report.groups[0]!.count).toBe(3);
  });
});
