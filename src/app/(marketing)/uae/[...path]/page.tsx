import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CountryLanding, type LandingDirectory } from "@/components/country-seo/CountryLanding";
import { getPublicHomepageReviews } from "@/lib/cms/public-reviews";
import { getBlogPostsByCountry } from "@/lib/cms/blog";
import { rankRelatedPosts } from "@/lib/cms/blog-related";
import { blogPath } from "@/lib/cms/blog-path";
import {
  buildUaeSeoMetadata,
  buildUaeSeoSchema,
  getUaeChildLinks,
  getUaeOwnerLinks,
  getUaeParentLink,
  getUaeSeoPage,
  getUaeSeoRelated,
  getUaeStaticParams,
  schoolStripFor,
  toCountrySeoPage,
  uaeBreadcrumbs,
} from "@/lib/uae-seo";
import { getUaePageTutors, showsIgcseTutors } from "@/lib/uae-seo/tutors";
import type { UaeSeoPage } from "@/lib/uae-seo/types";
import { prerenderSlice } from "@/lib/seo/prerender";

// Everything under the /uae/ hub, at both depths:
//   /uae/dubai/                                  emirate hub
//   /uae/ib-home-tutor/                          UAE-wide keyword page
//   /uae/dubai/dubai-marina/                     neighbourhood hub
//   /uae/dubai/ib-dp-physics-hl-tutor/           emirate x keyword
//   /uae/dubai/ib-maths-tutor-in-dubai-marina/   neighbourhood x keyword
//
// One catch-all rather than two routes, because Next allows only one dynamic segment name per
// path position and /uae/[city]/[slug]/ would collide with /uae/[slug]/.
//
// /uae/ itself is NOT served here: it is the hand-written country page and stays on the root
// [gurgaonSlug] route, which keeps the hub's existing URL and content untouched.
type PageProps = { params: Promise<{ path: string[] }> };

// dynamicParams stays on. With it off, only the slugs prerendered in the CI build exist and
// every other one becomes a permanent 404 - the failure that took out ~2,800 URLs in
// production on 2026-10-17. Unknown slugs still 404 through the notFound() below.
export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getUaeStaticParams());
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { path } = await params;
  const page = await getUaeSeoPage(path.join("/"));
  return page ? buildUaeSeoMetadata(page) : {};
}

/**
 * The footer directory. Every page links up to its parent, down to its written children and
 * sideways to its nearest siblings, so no page in this set is ever an orphan - the thing that
 * left earlier batches sitting in "Discovered - currently not indexed".
 */
function directoryFor(page: UaeSeoPage): LandingDirectory | undefined {
  const place = page.area ?? page.city;
  const parent = getUaeParentLink(page.slug);
  // An emirate hub is the discovery route into its whole subtree, so it lists far more than a
  // leaf does. At 18, Dubai linked 18 of its ~700 children and 560 pages stayed unreachable from
  // /uae/ no matter how the sideways links rotated. A hub listing its directory is ordinary for
  // this page type and is what makes the set crawlable.
  // ponytail: 800 covers Dubai's ~700 children so every page is ≤2 hops from the city hub
  const children = getUaeChildLinks(page.slug, page.kind === "city" ? 800 : 18);
  const related = getUaeSeoRelated(page.slug, 12);

  const groups = [
    parent ? { name: "Up a level", links: [{ label: parent.label, href: parent.href }] } : null,
    children.length > 0 ? { name: `Inside ${place}`, links: children.map((l) => ({ label: l.label, href: l.href })) } : null,
    related.length > 0 ? { name: "Related pages", links: related.map((l) => ({ label: l.label, href: l.href })) } : null,
  ].filter((g): g is { name: string; links: Array<{ label: string; href: string }> } => g !== null);

  if (groups.length === 0) return undefined;
  return {
    eyebrow: "Keep exploring",
    title: `More IB and IGCSE tutoring pages for ${place}`,
    lead: `Every page below covers a different question ${place} families ask about IB and IGCSE support, with its own syllabus detail, costs and tutor availability.`,
    groups,
  };
}

export default async function UaeHubChildPage({ params }: PageProps) {
  const { path } = await params;
  const slug = path.join("/");
  const page = await getUaeSeoPage(slug);
  if (!page) notFound();

  const [reviews, { tutors }, allPosts] = await Promise.all([
    getPublicHomepageReviews(),
    getUaePageTutors(showsIgcseTutors(slug)),
    // The country query, not getBlogCardPosts: its 6-hour cache keeps these 2,654 pages on a 6-hour
    // regeneration; the 1-hour card cache would lower every page to hourly.
    getBlogPostsByCountry("uae", 1000),
  ]);
  // Each page links the UAE guides closest to its own subject and place, not the same six newest everywhere.
  const posts = rankRelatedPosts(allPosts, `${page.path} ${page.primaryKeyword}`, 6);

  return (
    <CountryLanding
      page={toCountrySeoPage(page)}
      path={page.path}
      tutors={tutors}
      reviews={reviews ?? undefined}
      schema={buildUaeSeoSchema(page)}
      schoolStrip={schoolStripFor(page)}
      directory={directoryFor(page)}
      breadcrumbs={uaeBreadcrumbs(page)}
      heroLinks={getUaeOwnerLinks(slug).map((l) => ({ label: l.label, href: l.href }))}
      articles={posts.map((p) => ({
        title: p.title,
        href: blogPath(p),
        excerpt: p.excerpt,
        readingTimeMinutes: p.readingTimeMinutes,
        imageUrl: p.featuredImageUrl,
        categoryName: p.categoryName,
        publishedAt: p.publishedAt,
      }))}
    />
  );
}
