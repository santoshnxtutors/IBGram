// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// Metadata also carries Search Console queries, which change with every pull. This guards the store alone.
vi.mock("@/lib/seo/gsc-queries.json", () => ({ default: {} }));

import {
  buildCitySeoMetadata,
  buildCitySeoSchema,
  citySeoSlugs,
  getCityDirectoryLinks,
  getCitySeoCityNames,
  getCitySeoPage,
  getCitySeoRelated,
  getCitySeoSitemapEntries,
} from "@/lib/india-cities";

/**
 * Guards the India city store against a loading change: the same URLs and the
 * same page, byte for byte. These numbers were taken from the store before any
 * change to how it loads.
 */
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("India city store", () => {
  it("routes the same slugs", () => {
    const slugs = [...citySeoSlugs].sort();
    expect({
      count: slugs.length,
      hash: sha(slugs),
      sitemap: sha(getCitySeoSitemapEntries()),
      names: sha(getCitySeoCityNames()),
      directory: sha(getCityDirectoryLinks()),
    }).toEqual({
      count: 1207,
      hash: "a5e94139b903f4d33e217397e9c618ce8037e156bf5df83ca58f521d6029cc95",
      sitemap: "489c29164d7991bf1ebef22f5c06b467ae5ba245910fd1096e87026a496ac0f5",
      names: "87d5c9cbcdc7eda97457f22ed95f7b49951e4c0c38df0c717689353879df00b4",
      directory: "7196f165dbe00359c01208d97a2387aabf4c7042243fa750fff6c5abf605eb4b",
    });
  });

  it("renders the same content for every slug", async () => {
    const pages = createHash("sha256");
    for (const slug of [...citySeoSlugs].sort()) {
      const page = await getCitySeoPage(slug);
      if (!page) throw new Error(`${slug} no longer resolves`);
      pages.update(JSON.stringify([page, buildCitySeoMetadata(page), buildCitySeoSchema(page), getCitySeoRelated(slug, 12)]));
    }
    // Re-pinned 2026-12-18: only metadata moved (search-targets.json titles + refreshed gsc-queries.json);
    // with both files reverted the previous pin still matched.
    expect(pages.digest("hex")).toBe("9532938c8df803629eb5d39eb0372561942ee85d6d13d13a2cb3ec7f81d6574d");
    expect(await getCitySeoPage("not-a-real-city")).toBeUndefined();
  }, 300_000);
});
