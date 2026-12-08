// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildMumbaiSeoMetadata,
  buildMumbaiSeoSchema,
  cityWideSeedFor,
  getMumbaiChildLinks,
  getMumbaiSeoDirectory,
  getMumbaiSeoPage,
  getMumbaiSeoRelated,
  getMumbaiSeoSitemapEntries,
  getMumbaiStaticParams,
  hasMumbaiHub,
} from "@/lib/mumbai-seo";

/**
 * The store is loaded lazily, one shard per request, to keep the Next.js heap
 * small. That is only safe if it serves exactly what it served when every
 * shard was imported up front: the same URLs and the same page, byte for byte.
 * These numbers were taken from the eager store before it was changed.
 */
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("Mumbai SEO store", () => {
  it("routes the same slugs", () => {
    const slugs = getMumbaiStaticParams().map((p) => p.slug).sort();
    expect({
      count: slugs.length,
      hash: sha(slugs),
      hub: hasMumbaiHub(),
      sitemap: sha(getMumbaiSeoSitemapEntries()),
      directory: sha(getMumbaiSeoDirectory()),
    }).toEqual({
      count: 2218,
      hash: "85fef2e6bdbbfd900d324f01697c86123f49cb1a3ca2b760d963de21f65d48cf",
      hub: false,
      sitemap: "fd41feede4a56175ddc7306f6224e0b29d8a04aa4986e86f8b004e9ffd7b3453",
      directory: "db6d14a4169b06cc9ba9afdfc735a5af416d34cc4c2b5ec7b1f373ac63e06071",
    });
  });

  it("renders the same content for every slug", async () => {
    const pages = createHash("sha256");
    for (const slug of getMumbaiStaticParams().map((p) => p.slug).sort()) {
      const page = await getMumbaiSeoPage(slug);
      if (!page) throw new Error(`${slug} no longer resolves`);
      pages.update(
        JSON.stringify([
          page,
          buildMumbaiSeoMetadata(page),
          buildMumbaiSeoSchema(page),
          getMumbaiSeoRelated(slug, 6),
          getMumbaiChildLinks(slug),
          cityWideSeedFor(slug),
        ]),
      );
    }
    expect(pages.digest("hex")).toBe("92400c400c049b3c0cc618d96fa3c7b6a09e3d8261fdfed364d70a4f715e0111");
    expect(await getMumbaiSeoPage("not-a-real-mumbai-page")).toBeUndefined();
  }, 300_000);
});
