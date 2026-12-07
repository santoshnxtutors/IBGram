import { describe, expect, it } from "vitest";

import { findOrphans } from "../orphans";
import { buildLinkGraph, graphAge, parseLinkGraph, schemaHealth, toLinkSources } from "../link-graph";

const AT = "2026-11-14T02:00:00.000Z";

describe("buildLinkGraph", () => {
  it("normalises paths and drops off-site links", () => {
    const graph = buildLinkGraph({
      pages: [{ path: "/A", links: ["/b", "https://www.ibgram.com/c/", "https://google.com/", "mailto:x@y.z"] }],
      builtAt: AT,
    });
    expect(graph.pages[0]!.path).toBe("/a/");
    expect(graph.pages[0]!.links).toEqual(["/b/", "/c/"]);
    expect(graph.edges).toBe(2);
  });

  it("drops a self-link, which rescues no page from being an orphan", () => {
    const graph = buildLinkGraph({ pages: [{ path: "/a/", links: ["/a/", "/b/"] }], builtAt: AT });
    expect(graph.pages[0]!.links).toEqual(["/b/"]);
  });

  it("merges a URL that appears in two sources instead of counting it twice", () => {
    const graph = buildLinkGraph({
      pages: [
        { path: "/a/", title: "First", links: ["/b/"] },
        { path: "/a/", title: "Second", links: ["/c/"] },
      ],
      builtAt: AT,
    });
    expect(graph.pages).toHaveLength(1);
    expect(graph.pages[0]!.title).toBe("First");
    expect(graph.pages[0]!.links).toEqual(["/b/", "/c/"]);
  });

  it("falls back to the crawled pages when no sitemap was supplied", () => {
    const graph = buildLinkGraph({ pages: [{ path: "/a/" }, { path: "/b/" }], builtAt: AT });
    expect(graph.sitemap).toEqual(["/a/", "/b/"]);
    expect(graph.live).toEqual([]);
  });

  it("feeds findOrphans directly", () => {
    const graph = buildLinkGraph({
      pages: [
        { path: "/", links: ["/a/"] },
        { path: "/a/", links: ["/a/"] },
        { path: "/b/", links: [] },
      ],
      sitemap: ["/", "/a/", "/b/"],
      builtAt: AT,
    });
    const report = findOrphans({ sitemap: graph.sitemap, links: toLinkSources(graph) });
    // "/" is linked by nothing, "/b/" is linked by nothing, "/a/" is linked from "/".
    expect(report.orphans).toEqual(["/", "/b/"]);
  });
});

describe("parseLinkGraph", () => {
  const valid = {
    version: 1,
    builtAt: AT,
    source: "a crawl",
    stores: [{ name: "sitemap URLs", pages: 2 }],
    sitemap: ["/a/", "/b/"],
    live: ["/a/"],
    pages: [
      {
        path: "/a/",
        title: "A",
        description: null,
        h1: null,
        canonical: "/a/",
        links: ["/b/"],
        schema: { types: ["WebPage"], invalid: 0 },
      },
    ],
    edges: 1,
  };

  it("accepts a well-formed artefact", () => {
    const graph = parseLinkGraph(valid)!;
    expect(graph.pages).toHaveLength(1);
    expect(graph.live).toEqual(["/a/"]);
    expect(graph.stores[0]!.name).toBe("sitemap URLs");
  });

  // A half-written file must render "the artefact is unreadable", not a 500 on
  // an admin page.
  it("returns null rather than throwing on rubbish", () => {
    expect(parseLinkGraph(null)).toBeNull();
    expect(parseLinkGraph("{")).toBeNull();
    expect(parseLinkGraph({ ...valid, pages: "not an array" })).toBeNull();
    expect(parseLinkGraph({ ...valid, builtAt: "not a date" })).toBeNull();
  });

  it("refuses an artefact written by a different version of the builder", () => {
    expect(parseLinkGraph({ ...valid, version: 2 })).toBeNull();
  });

  it("skips a malformed page row instead of discarding the whole file", () => {
    const graph = parseLinkGraph({ ...valid, pages: [{ path: 7 }, valid.pages[0]] })!;
    expect(graph.pages).toHaveLength(1);
  });
});

describe("graphAge", () => {
  const now = new Date("2026-11-14T12:00:00.000Z");

  it("reads fresh when inside the window", () => {
    const age = graphAge({ builtAt: "2026-11-14T02:00:00.000Z" }, now);
    expect(age.stale).toBe(false);
    expect(Math.round(age.ageHours!)).toBe(10);
    expect(age.label).toBe("Built 10 hours ago.");
  });

  it("reads stale past the window and says the numbers may be wrong", () => {
    const age = graphAge({ builtAt: "2026-11-10T02:00:00.000Z" }, now);
    expect(age.stale).toBe(true);
    expect(age.label).toContain("rebuild");
  });

  // A clock disagreement produces an age with no meaning, so it is refused
  // rather than rounded to zero and presented as fresh.
  it("treats a future build time as stale", () => {
    const age = graphAge({ builtAt: "2026-11-20T02:00:00.000Z" }, now);
    expect(age.stale).toBe(true);
    expect(age.label).toContain("future");
  });

  it("treats an unreadable build time as stale", () => {
    const age = graphAge({ builtAt: "whenever" }, now);
    expect(age.stale).toBe(true);
    expect(age.builtAt).toBeNull();
  });

  it("honours a caller's own freshness window", () => {
    expect(graphAge({ builtAt: "2026-11-14T02:00:00.000Z" }, now, 6).stale).toBe(true);
  });
});

describe("schemaHealth", () => {
  const graph = (pages: Array<{ path: string; types?: string[]; invalid?: number }>) =>
    buildLinkGraph({
      pages: pages.map((page) => ({
        path: page.path,
        schema: { types: page.types ?? [], invalid: page.invalid ?? 0 },
      })),
      builtAt: AT,
    });

  it("passes a site where every page emits markup", () => {
    const health = schemaHealth(graph([{ path: "/a/", types: ["WebPage"] }, { path: "/b/", types: ["FAQPage"] }]));
    expect(health.without).toBe(0);
    expect(health.verdict).toContain("All 2 crawled pages");
  });

  it("counts pages with no JSON-LD and names the set they are in", () => {
    const health = schemaHealth(
      graph([
        { path: "/uae/a/", types: [] },
        { path: "/uae/b/", types: [] },
        { path: "/blog/x/", types: ["Article"] },
      ]),
    );
    expect(health.without).toBe(2);
    expect(health.missingBySet[0]).toEqual({ set: "uae", total: 2, without: 2, percent: 100 });
    // A set with full coverage is not listed as a problem.
    expect(health.missingBySet).toHaveLength(1);
  });

  // An unparseable block is worse than a missing one, because the template
  // reports success. It leads the verdict.
  it("leads with blocks that do not parse", () => {
    const health = schemaHealth(graph([{ path: "/a/", types: ["WebPage"], invalid: 2 }, { path: "/b/", types: [] }]));
    expect(health.invalid).toBe(1);
    expect(health.verdict).toContain("does not parse");
  });

  it("ranks the types the site actually emits", () => {
    const health = schemaHealth(
      graph([
        { path: "/a/", types: ["WebPage", "FAQPage"] },
        { path: "/b/", types: ["WebPage"] },
      ]),
    );
    expect(health.byType).toEqual([
      { type: "WebPage", pages: 2 },
      { type: "FAQPage", pages: 1 },
    ]);
  });
});
