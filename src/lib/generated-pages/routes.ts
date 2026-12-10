import { getAllGeneratedPages, getGeneratedPageByPath, getGeneratedSiblingRing, getPublishedGeneratedPages } from "./store";
import { getRouteKey } from "@/lib/page-generator/slug";
import type { GeneratedInternalLink, GeneratedPageType, GeneratedSeoPage } from "@/lib/page-generator/types";
import { ringNeighbours } from "@/lib/seo/related-links";

export function getGeneratedPageForRoute(pathname: string, allowedTypes: GeneratedPageType[]): GeneratedSeoPage | undefined {
  const page = getGeneratedPageByPath(pathname);
  if (!page || !allowedTypes.includes(page.pageType)) return undefined;
  if (page.status !== "published") return undefined;
  return page;
}

/**
 * A city subpage with its city page and four siblings added to its "Related IB Gram pages" block.
 *
 * Stored links point at a city's first few areas and subjects, so everything after them (every
 * Gurugram sector and society, most IGCSE subject pages) had one or two inbound links. The ring
 * gives each subpage exactly four more, from its neighbours in path order. IGCSE subpages were
 * also stored linking to /igcse-pages/<city>/ and never to their own /igcse-tutors/<city>/ page,
 * which left 22 of those at two or three. A link the page already carries is dropped by the block.
 *
 * Applied by the routes at render, not inside getGeneratedPageForRoute: metadata has no use for
 * the links, and that function's output is hash-locked by __tests__/store-invariant.test.ts.
 * City pages get no ring of their own: they already carry up to 19 links and the block shows 20.
 */
export function withSiblingLinks(page: GeneratedSeoPage, limit = 4): GeneratedSeoPage {
  const ring = getGeneratedSiblingRing();
  const siblings = ringNeighbours(ring, ring.findIndex((item) => item.pageId === page.pageId), limit);
  if (siblings.length === 0) return page;
  const city = getGeneratedPageForRoute(`${getRouteKey(page).split("/", 3).join("/")}/`, ["city"]);
  const links = [...(city ? [city] : []), ...siblings].map((target): GeneratedInternalLink => ({
    linkId: `${page.pageId}_TO_${target.pageId}`,
    sourcePageId: page.pageId,
    targetPageId: target.pageId,
    targetUrl: target.canonicalUrl,
    anchorText: target.h1,
    linkContext: "City page and next pages in the same city section",
    linkType: "related",
    priority: "medium",
    followStatus: "follow",
    isCrawlable: true,
    linkStatus: "active",
  }));
  return { ...page, internalLinks: [...page.internalLinks, ...links] };
}

export function getGeneratedStaticParamsForTypes(allowedTypes: GeneratedPageType[]) {
  return getPublishedGeneratedPages()
    .filter((page) => allowedTypes.includes(page.pageType))
    .map((page) => ({
      citySlug: page.citySlug,
      pageSlug: page.slug,
      serviceSlug: page.slug,
      areaSlug: page.slug,
      sectorSlug: page.slug,
      societySlug: page.slug,
      schoolSlug: page.slug,
    }));
}

export function getAllGeneratedPagesForAdmin() {
  return getAllGeneratedPages();
}
