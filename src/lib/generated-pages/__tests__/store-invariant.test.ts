// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getGeneratedPageForRoute, getGeneratedStaticParamsForTypes } from "@/lib/generated-pages/routes";
import { getAllGeneratedPages, getGeneratedPageByPath, getSitemapGeneratedPages } from "@/lib/generated-pages/store";
import { getRouteKey } from "@/lib/page-generator/slug";
import type { GeneratedPageType } from "@/lib/page-generator/types";

/**
 * Guards the generated-page store against a loading change: the same routes
 * and the same page, byte for byte. These numbers were taken from the store
 * before any change to how it loads.
 */
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const TYPES: GeneratedPageType[] = ["city", "area", "sector", "society", "school", "subject", "programme"];

describe("generated-page store", () => {
  it("routes the same pages", () => {
    const routes = getAllGeneratedPages().map(getRouteKey).sort();
    expect({
      count: routes.length,
      hash: sha(routes),
      sitemap: sha(getSitemapGeneratedPages().map(getRouteKey).sort()),
      params: sha(TYPES.map((type) => getGeneratedStaticParamsForTypes([type]))),
    }).toEqual({
      count: 1583,
      hash: "d20e4460208b9f3a7070d2b43c240c375ea596cb40c642f0cc3e261a42bc2a5a",
      sitemap: "571da1862495597c58608fdaf693728568d526c125c0a74cb707e8c067f46729",
      params: "7c7535cacf834bbf0cebba634765a37d0653f8fae5c97bfa34e9f62d363b06b1",
    });
  });

  it("serves the same content for every route", async () => {
    const pages = createHash("sha256");
    for (const route of getAllGeneratedPages().map(getRouteKey).sort()) {
      const page = await getGeneratedPageByPath(route);
      if (!page) throw new Error(`${route} no longer resolves`);
      pages.update(JSON.stringify([page, await getGeneratedPageForRoute(route, [page.pageType])]));
    }
    expect(pages.digest("hex")).toBe("7c1f9ea4708632b4acb79cba18bab24869332a859a5fd9dc332ce6c6479d2065");
    expect(await getGeneratedPageByPath("/not-a-real-generated-page/")).toBeUndefined();
  }, 300_000);
});
