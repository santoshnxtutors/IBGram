// @vitest-environment node
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GeneratedInternalLinks } from "@/components/generated-pages/GeneratedInternalLinks";
import { SiblingLinks } from "@/components/shared/SiblingLinks";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { getSitemapGeneratedPages } from "@/lib/generated-pages/store";
import { getGurgaonSeoPage, getGurgaonSeoRing, getGurgaonSeoSitemapEntries, gurgaonSeoSlugs } from "@/lib/gurgaon-seo";
import { getMumbaiSeoRing, getMumbaiSeoSitemapEntries } from "@/lib/mumbai-seo";
import { mumbaiSeoPagesMeta } from "@/lib/mumbai-seo/pages-data";
import { getRouteKey } from "@/lib/page-generator/slug";
import type { GeneratedPageType } from "@/lib/page-generator/types";
import { isCanonicalPath } from "@/lib/seo/canonical";
import { ringNeighbours, sortedBy, uniqueByHref } from "@/lib/seo/related-links";

/**
 * The sibling rings exist so that no page in a programmatic family depends on being one of the
 * first few its hub happens to list (the 1,464 pages Search Console held at one or two inbound
 * links). Each family is checked against the registry its routes and sitemap read: every page
 * gets four inbound ring links, none from itself, none to a path outside the family.
 */
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children),
}));
// The same 13 shards the registry imports, in its order, read as JSON: importing 69 MB of JSON
// through Vite compiles it as object literals, which is what runs a test worker out of memory.
vi.mock("@/lib/generated-pages/registry", async () => {
  const { readFileSync } = await import("node:fs");
  const dir = "src/lib/generated-pages";
  const shards = [...readFileSync(`${dir}/registry.ts`, "utf8").matchAll(/from "\.\/(pages\/[^"]+\.json)"/g)];
  return { seoContentPages: shards.flatMap(([, file]) => JSON.parse(readFileSync(`${dir}/${file}`, "utf8"))) };
});

const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/i, "");

/** What is wrong with a family's ring; empty when every member is linked by four others. */
function ringFaults(members: readonly string[], linksOf: (member: string) => string[]): string[] {
  const inbound = new Map(members.map((member) => [member, new Set<string>()]));
  const faults: string[] = [];
  for (const source of members) {
    for (const target of linksOf(source)) {
      if (target === source) faults.push(`${source} links to itself`);
      else if (!inbound.has(target)) faults.push(`${source} links outside the family: ${target}`);
      else if (!isCanonicalPath(target)) faults.push(`${source} links to a redirecting path: ${target}`);
      inbound.get(target)?.add(source);
    }
  }
  for (const [member, sources] of inbound) {
    if (sources.size < 4) faults.push(`${member} has ${sources.size} inbound ring links`);
  }
  return faults;
}

describe("sibling rings", () => {
  it("links every Mumbai locality x subject page from four others", () => {
    const sitemap = new Set(getMumbaiSeoSitemapEntries().map((entry) => pathOf(entry.url)));
    const pages = mumbaiSeoPagesMeta.filter((meta) => meta.kind === "locality-subject" && sitemap.has(meta.path));
    const slugOf = new Map(pages.map((meta) => [meta.path, meta.slug]));

    expect(pages.length).toBeGreaterThanOrEqual(1400);
    expect(ringFaults([...slugOf.keys()], (path) => getMumbaiSeoRing(slugOf.get(path)!).map((link) => link.href))).toEqual([]);
  });

  it("links every Gurgaon landing page, root-level and /gurgaon/, from four others", () => {
    const sitemap = new Set(getGurgaonSeoSitemapEntries().map((entry) => pathOf(entry.url)));
    const pages = gurgaonSeoSlugs.map((slug) => getGurgaonSeoPage(slug));
    const slugOf = new Map(pages.map((page) => [page?.path ?? "", page?.slug ?? ""]));

    expect(pages.length).toBeGreaterThanOrEqual(900);
    // Every slug renders (has content), has its own URL and is in the sitemap.
    expect(slugOf.size).toBe(pages.length);
    expect([...slugOf.keys()].filter((path) => !sitemap.has(path))).toEqual([]);
    expect(ringFaults([...slugOf.keys()], (path) => getGurgaonSeoRing(slugOf.get(path)!).map((link) => link.href))).toEqual([]);
  });

  it("links every /ib-tutors/ and /igcse-tutors/ city subpage from four others, and each city page from its subpages, in the block as rendered", () => {
    // The page types each route file accepts for its folder; a page of another type would 404 there.
    const typesFor: Record<string, GeneratedPageType[]> = {
      areas: ["area"],
      schools: ["school"],
      sectors: ["sector"],
      societies: ["society"],
      "": ["subject", "programme"],
    };
    const shape = /^\/(?:ib|igcse)-tutors\/[^/]+\/(?:(areas|schools|sectors|societies)\/)?[^/]+\/$/;
    const sitemap = getSitemapGeneratedPages().map(getRouteKey).filter(isCanonicalPath);
    const routes = sitemap.filter((route) => /^\/(ib|igcse)-tutors\/[^/]+\/./.test(route));
    const cityInbound = new Map(sitemap.filter((route) => /^\/(ib|igcse)-tutors\/[^/]+\/$/.test(route)).map((route) => [route, 0]));
    const unrendered: string[] = [];
    const dropped: string[] = [];

    const faults = ringFaults(routes, (route) => {
      const stored = getGeneratedPageForRoute(route, typesFor[shape.exec(route)?.[1] ?? ""] ?? []);
      const cityPath = `${route.split("/", 3).join("/")}/`;
      if (!stored || !shape.test(route) || !cityInbound.has(cityPath)) {
        unrendered.push(route);
        return [];
      }
      // Through the real block, so its own filter, dedupe and 20-link cap are part of the check.
      const page = withSiblingLinks(stored);
      const html = renderToStaticMarkup(createElement(GeneratedInternalLinks, { page }));
      const shown = new Set([...html.matchAll(/href="([^"]+)"/g)].map((match) => pathOf(match[1])));
      const added = page.internalLinks.slice(stored.internalLinks.length).map((link) => pathOf(link.targetUrl));
      dropped.push(...added.filter((target) => !shown.has(target)).map((target) => `${route} -> ${target}`));
      if (shown.has(cityPath)) cityInbound.set(cityPath, cityInbound.get(cityPath)! + 1);
      return added.filter((target) => target !== cityPath);
    });

    expect(routes.length).toBeGreaterThanOrEqual(1460);
    expect(unrendered).toEqual([]);
    expect(dropped).toEqual([]);
    expect(faults).toEqual([]);
    expect(cityInbound.size).toBeGreaterThanOrEqual(60);
    expect([...cityInbound].filter(([, count]) => count < 4)).toEqual([]);
  }, 300_000);

  it("rings a database-backed list the same way (tutor profiles by subject, reach pages by slug)", () => {
    const tutors = ["Physics", "Chemistry", "Physics", "Biology", "Maths", "Chemistry", "Economics"].map(
      (subject, index) => ({ slug: `tutor-${index}`, subject }),
    );
    const ring = sortedBy(tutors, (tutor) => tutor.subject);
    const linksOf = (slug: string) =>
      ringNeighbours(ring, ring.findIndex((tutor) => tutor.slug === slug), 4).map((tutor) => tutor.slug);

    expect(ringFaults(tutors.map((tutor) => tutor.slug), linksOf)).toEqual([]);
    // The check can fail: with three links a page, every page is reported one short.
    expect(ringFaults(tutors.map((tutor) => tutor.slug), (slug) => linksOf(slug).slice(0, 3))).toHaveLength(tutors.length);
    // A profile the sitemap leaves out, or a failed read (an empty list), shows no block.
    expect(linksOf("not-in-the-sitemap")).toEqual([]);
    expect(ringNeighbours([], -1, 4)).toEqual([]);
    const block = (slugs: string[]) =>
      renderToStaticMarkup(
        createElement(SiblingLinks, {
          heading: "Similar tutors",
          links: slugs.map((slug) => ({ href: `/tutor-profile/${slug}/`, label: slug })),
        }),
      );
    expect(block(linksOf("tutor-0")).match(/<h2|<a href="\/tutor-profile\/tutor-\d\/"/g)).toHaveLength(5);
    expect(block([])).toBe("");
    expect(sortedBy(["sector-10", "sector-9"], (slug) => slug)).toEqual(["sector-9", "sector-10"]);
    expect(uniqueByHref([{ href: "/a/" }, { href: "/b/" }, { href: "/a/" }])).toEqual([{ href: "/a/" }, { href: "/b/" }]);
  });
});
