// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// Metadata also carries Search Console queries, which change with every pull. This guards the store alone.
vi.mock("@/lib/seo/gsc-queries.json", () => ({ default: {} }));

import {
  buildUaeSeoMetadata,
  buildUaeSeoSchema,
  getUaeChildLinks,
  getUaeParentLink,
  getUaeSeoPage,
  getUaeSeoRelated,
  getUaeSeoSitemapEntries,
  getUaeStaticParams,
  schoolStripFor,
  toCountrySeoPage,
  uaeSeoProgress,
} from "@/lib/uae-seo";

/**
 * The store is loaded lazily, one shard per request, to keep the Next.js heap
 * small. That is only safe if it serves exactly what it served when every
 * shard was imported up front: the same URLs and the same page, byte for byte.
 * These numbers were taken from the eager store before it was changed.
 */
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("UAE SEO store", () => {
  it("routes the same slugs", () => {
    const slugs = getUaeStaticParams().map((p) => p.path.join("/")).sort();
    expect({ count: slugs.length, hash: sha(slugs), progress: uaeSeoProgress(), sitemap: sha(getUaeSeoSitemapEntries()) }).toEqual({
      count: 2654,
      hash: "b974a478bbac9986dd03ba6675f548bf9d5c286b6ca1c9435f9cbe3bc8d4b020",
      progress: { planned: 2654, written: 2654 },
      // Re-pinned 2026-12-14: lastmod floored at UAE_LINKS_LASTMOD; URLs unchanged (hash above).
      sitemap: "59b3fdf5fbb217a695140f53715e09910ca4eee6313f5a4760ef566562a4a875",
    });
  });

  it("renders the same content for every slug", async () => {
    const pages = createHash("sha256");
    for (const slug of getUaeStaticParams().map((p) => p.path.join("/")).sort()) {
      const page = await getUaeSeoPage(slug);
      if (!page) throw new Error(`${slug} no longer resolves`);
      pages.update(
        JSON.stringify([
          buildUaeSeoMetadata(page),
          toCountrySeoPage(page),
          buildUaeSeoSchema(page),
          schoolStripFor(page),
          getUaeParentLink(slug),
          getUaeChildLinks(slug, 240),
          getUaeSeoRelated(slug, 12),
        ]),
      );
    }
    expect(pages.digest("hex")).toBe("b9bbd44ebc5844e17b3b3f39304facbb7ab3a4fe9084bc684b64a4cf4bc2daea");
    expect(await getUaeSeoPage("not-a-real-uae-page")).toBeUndefined();
  }, 300_000);
});
