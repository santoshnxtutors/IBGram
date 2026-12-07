import { describe, expect, it } from "vitest";

import { findRedirectChains } from "../redirect-chains";

const rule = (source: string, destination: string, origin = "code") => ({ source, destination, origin });

describe("findRedirectChains", () => {
  it("says nothing about a redirect that lands in one hop", () => {
    const report = findRedirectChains({ rules: [rule("/a/", "/b/"), rule("/c/", "/d/")] });
    expect(report.chains).toEqual([]);
    expect(report.total).toBe(0);
    expect(report.rules).toBe(2);
    expect(report.verdict).toContain("land in one hop");
  });

  it("reports a two-hop chain with its full walk", () => {
    const report = findRedirectChains({ rules: [rule("/a/", "/b/"), rule("/b/", "/c/")] });
    expect(report.total).toBe(1);
    const chain = report.chains[0]!;
    expect(chain.kind).toBe("chain");
    expect(chain.start).toBe("/a/");
    expect(chain.hops).toEqual(["/a/", "/b/", "/c/"]);
    expect(chain.final).toBe("/c/");
    expect(chain.length).toBe(2);
  });

  // The whole reason this module exists. A loop is not a slow chain: nothing
  // ever answers, so the URL is gone.
  it("detects a two-node loop and reports no final destination", () => {
    const report = findRedirectChains({ rules: [rule("/a/", "/b/"), rule("/b/", "/a/")] });
    expect(report.loops).toBe(1);
    const loop = report.chains[0]!;
    expect(loop.kind).toBe("loop");
    expect(loop.final).toBeNull();
    expect(loop.hops).toEqual(["/a/", "/b/", "/a/"]);
    expect(report.verdict).toContain("loop");
  });

  it("detects a self-redirect, which is the one-rule version of a loop", () => {
    const report = findRedirectChains({ rules: [rule("/a/", "/a/")] });
    expect(report.loops).toBe(1);
    expect(report.chains[0]!.hops).toEqual(["/a/", "/a/"]);
    expect(report.chains[0]!.length).toBe(1);
  });

  it("reports a cycle once however many of its nodes are walked into", () => {
    const report = findRedirectChains({
      rules: [rule("/a/", "/b/"), rule("/b/", "/c/"), rule("/c/", "/a/")],
    });
    expect(report.loops).toBe(1);
    expect(report.total).toBe(1);
  });

  it("puts loops above chains however long the chains are", () => {
    const report = findRedirectChains({
      rules: [
        rule("/x1/", "/x2/"),
        rule("/x2/", "/x3/"),
        rule("/x3/", "/x4/"),
        rule("/x4/", "/x5/"),
        rule("/loop/", "/loop/"),
      ],
    });
    expect(report.chains[0]!.kind).toBe("loop");
    expect(report.longest).toBe(4);
  });

  it("normalises the two trailing-slash spellings so they are one URL", () => {
    // Without this every rule written without a slash looks like a dead end
    // and no chain is ever found.
    const report = findRedirectChains({ rules: [rule("/a", "/b"), rule("/b/", "/c/")] });
    expect(report.total).toBe(1);
    expect(report.chains[0]!.hops).toEqual(["/a/", "/b/", "/c/"]);
  });

  it("treats an off-site destination as the end of the walk, not a chain", () => {
    const report = findRedirectChains({
      rules: [rule("/a/", "https://partner.example.com/x/"), rule("/b/", "/a/")],
    });
    // /b/ -> /a/ is one hop and /a/ leaves the site, so nothing to report.
    expect(report.total).toBe(0);
  });

  it("skips pattern rules by name instead of guessing where they land", () => {
    const report = findRedirectChains({
      rules: [rule("/old/:slug*", "/new/:slug*"), rule("/a/", "/b/"), rule("/b/", "/c/")],
    });
    expect(report.skippedPatterns).toEqual(["/old/:slug*"]);
    expect(report.rules).toBe(2);
    expect(report.total).toBe(1);
  });

  it("names a source declared twice with different destinations", () => {
    const report = findRedirectChains({
      rules: [rule("/a/", "/b/", "code"), rule("/a/", "/z/", "database")],
    });
    expect(report.conflictingSources).toEqual([{ source: "/a/", destinations: ["/b/", "/z/"] }]);
    // First rule wins, as an ordered table applies.
    expect(report.rules).toBe(1);
  });

  it("caps the list but never the counts", () => {
    const rules = Array.from({ length: 20 }, (_, i) => [
      rule(`/s${i}/`, `/m${i}/`),
      rule(`/m${i}/`, `/e${i}/`),
    ]).flat();
    const report = findRedirectChains({ rules, limit: 5 });
    expect(report.chains).toHaveLength(5);
    expect(report.shown).toBe(5);
    expect(report.total).toBe(20);
    expect(report.capped).toBe(true);
  });

  it("records which rule tables a chain crossed", () => {
    const report = findRedirectChains({
      rules: [rule("/a/", "/b/", "code"), rule("/b/", "/c/", "database")],
    });
    expect(report.chains[0]!.origins).toEqual(["code", "database"]);
  });
});
