import { describe, expect, it } from "vitest";

import { findCanonicalConflicts } from "../canonical-conflicts";

describe("findCanonicalConflicts", () => {
  it("passes a site where every page points at itself", () => {
    const report = findCanonicalConflicts({
      claims: [
        { path: "/a/", canonical: "/a/" },
        { path: "/b/", canonical: "https://www.ibgram.com/b/" },
      ],
      known: ["/a/", "/b/"],
    });
    expect(report.conflicts).toEqual([]);
    expect(report.claims).toBe(2);
    expect(report.verdict).toContain("point at a live URL");
  });

  it("flags a canonical that names another host", () => {
    const report = findCanonicalConflicts({
      claims: [{ path: "/a/", canonical: "https://staging.example.com/a/" }],
    });
    expect(report.byKind["off-site"]).toBe(1);
    expect(report.conflicts[0]!.canonical).toBe("https://staging.example.com/a/");
  });

  it("flags a canonical pointing at a URL that redirects", () => {
    const report = findCanonicalConflicts({
      claims: [{ path: "/a/", canonical: "/old/" }],
      redirectSources: ["/old/"],
      known: ["/a/", "/new/"],
    });
    expect(report.byKind["to-redirect"]).toBe(1);
    // Checked before "missing", because naming the redirect is the actionable fact.
    expect(report.byKind["to-missing"]).toBe(0);
  });

  it("flags a canonical pointing at a URL no sitemap lists", () => {
    const report = findCanonicalConflicts({
      claims: [{ path: "/a/", canonical: "/gone/" }],
      known: ["/a/", "/b/"],
    });
    expect(report.byKind["to-missing"]).toBe(1);
  });

  // Running this check against an empty `known` would mark every canonical on
  // the site as a 404, which is a report nobody reads twice.
  it("skips the 404 check entirely when no live URL list is supplied", () => {
    const report = findCanonicalConflicts({ claims: [{ path: "/a/", canonical: "/gone/" }] });
    expect(report.byKind["to-missing"]).toBe(0);
    expect(report.conflicts).toEqual([]);
    expect(report.verdict).toContain("skipped");
  });

  it("never calls a self-canonical missing, even when the sitemap has not caught up", () => {
    const report = findCanonicalConflicts({
      claims: [{ path: "/fresh/", canonical: "/fresh/" }],
      known: ["/a/"],
    });
    expect(report.conflicts).toEqual([]);
  });

  it("groups pages that claim the same canonical", () => {
    const report = findCanonicalConflicts({
      claims: [
        { path: "/a/", canonical: "/a/" },
        { path: "/a-copy/", canonical: "/a/" },
      ],
      known: ["/a/"],
    });
    const shared = report.conflicts.find((c) => c.kind === "shared")!;
    expect(shared.pages).toEqual(["/a-copy/", "/a/"]);
    expect(shared.detail).toContain("fold into this URL");
  });

  // The dangerous shape: a template hardcoding one canonical across a set, so
  // none of the pages is the target and all of them ask to be dropped.
  it("says so when the shared canonical is none of the pages claiming it", () => {
    const report = findCanonicalConflicts({
      claims: [
        { path: "/uae/dubai/", canonical: "/uae/" },
        { path: "/uae/sharjah/", canonical: "/uae/" },
      ],
      known: ["/uae/", "/uae/dubai/", "/uae/sharjah/"],
    });
    const shared = report.conflicts.find((c) => c.kind === "shared")!;
    expect(shared.pages).toHaveLength(2);
    expect(shared.detail).toContain("none of them");
    expect(shared.sets).toEqual(["uae"]);
  });

  it("counts pages with no canonical separately instead of as a conflict", () => {
    const report = findCanonicalConflicts({
      claims: [
        { path: "/a/", canonical: null },
        { path: "/b/", canonical: "  " },
      ],
      known: ["/a/", "/b/"],
    });
    expect(report.withoutCanonical).toBe(2);
    expect(report.conflicts).toEqual([]);
  });

  it("orders off-site above every other kind", () => {
    const report = findCanonicalConflicts({
      claims: [
        { path: "/x/", canonical: "/x/" },
        { path: "/x-copy/", canonical: "/x/" },
        { path: "/y/", canonical: "https://elsewhere.example.com/y/" },
      ],
      known: ["/x/", "/y/"],
    });
    expect(report.conflicts[0]!.kind).toBe("off-site");
  });

  it("caps the list but never the counts", () => {
    const claims = Array.from({ length: 30 }, (_, i) => ({
      path: `/p${i}/`,
      canonical: `https://other.example.com/p${i}/`,
    }));
    const report = findCanonicalConflicts({ claims, limit: 10 });
    expect(report.conflicts).toHaveLength(10);
    expect(report.total).toBe(30);
    expect(report.capped).toBe(true);
  });
});
