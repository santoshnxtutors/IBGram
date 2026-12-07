import { CACHE_TAGS, tutorTag } from "./cache-tags";
import { blogPath } from "@/lib/cms/blog-path";

export type RevalidationTargets = {
  paths: string[];
  tags: string[];
  reason: string;
};

type PageMutationInput = {
  url?: string | null;
  canonicalUrl?: string | null;
  pageType?: string | null;
  status?: string | null;
  indexFlag?: string | null;
  curriculum?: string | null;
  citySlug?: string | null;
  slug?: string | null;
};

type BlogMutationInput = {
  slug?: string | null;
  status?: string | null;
  /** Needed so revalidation targets /blog/<country>/<slug>/, not the bare slug. */
  country?: string | null;
};

/** Callers pass the whole tutor payload; only `id` and `slug` decide what is refreshed. */
type TutorMutationInput = {
  id?: string | null;
  slug?: string | null;
  primaryCitySlug?: string | null;
  primaryCity?: string | null;
  availableCities?: string[] | null;
  areas?: string[] | null;
  sectors?: string[] | null;
  societies?: string[] | null;
  nearbySchools?: string[] | null;
  availableAreas?: string[] | null;
  availableSectors?: string[] | null;
  availableSocieties?: string[] | null;
  ibSubjects?: string[] | null;
  igcseSubjects?: string[] | null;
  ibProgrammes?: string[] | null;
  curriculums?: string[] | string | null;
};

type FaqMutationInput = {
  category?: string | null;
  pageId?: string | null;
  citySlug?: string | null;
  curriculum?: string | null;
};

type InternalLinkMutationInput = {
  sourceUrl?: string | null;
  targetUrl?: string | null;
  sourcePagePath?: string | null;
  targetPagePath?: string | null;
};

const SITEMAP_PATH = "/sitemap.xml";

function unique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

export function slugifyCachePathPart(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function normalizeRevalidationPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const withoutOrigin = value.trim().replace(/^https?:\/\/[^/]+/i, "");
  const withoutHash = withoutOrigin.split(/[?#]/)[0] || "/";
  const withSlash = withoutHash.startsWith("/") ? withoutHash : `/${withoutHash}`;
  if (withSlash === "/") return "/";
  return withSlash.endsWith("/") ? withSlash : `${withSlash}/`;
}

function pathFromPage(page: PageMutationInput): string | null {
  return normalizeRevalidationPath(page.url ?? page.canonicalUrl ?? null);
}

export function getAffectedPathsForPage(...pages: Array<PageMutationInput | null | undefined>): RevalidationTargets {
  const paths = pages.flatMap((page) => {
    if (!page) return [];
    const path = pathFromPage(page);
    const list = [path, SITEMAP_PATH];
    if (path === "/") list.push("/");
    if (path?.startsWith("/blog/")) list.push("/blog/");
    if (path?.startsWith("/ib-tutors/")) {
      const [, , city] = path.split("/");
      if (city) list.push(`/ib-tutors/${city}/`);
    }
    if (path?.startsWith("/igcse-tutors/")) {
      const [, , city] = path.split("/");
      if (city) list.push(`/igcse-tutors/${city}/`);
    }
    return list;
  });

  return {
    paths: unique(paths),
    tags: [CACHE_TAGS.generatedPages, CACHE_TAGS.sitemap],
    reason: "admin page content changed",
  };
}

export function getAffectedPathsForHomepage(): RevalidationTargets {
  return {
    paths: ["/"],
    tags: [CACHE_TAGS.homepage],
    reason: "homepage content changed",
  };
}

export function getAffectedPathsForBlog(...posts: Array<BlogMutationInput | null | undefined>): RevalidationTargets {
  const postPaths = posts.flatMap((post) =>
    post?.slug ? [blogPath({ slug: post.slug, country: post.country })] : [],
  );
  return {
    paths: unique(["/blog/", "/", "/igcse/", SITEMAP_PATH, ...postPaths]),
    tags: [CACHE_TAGS.blog, CACHE_TAGS.sitemap],
    reason: "blog content changed",
  };
}

/**
 * One tutor's own pages: the profile under its slug and under its id (which
 * redirects to the slug), plus the per-tutor tag on that tutor's cached data.
 * A handful of pages, so they are refreshed immediately on every edit.
 */
export function getAffectedPathsForTutorProfile(...tutors: Array<TutorMutationInput | null | undefined>): RevalidationTargets {
  const keys = unique(tutors.flatMap((tutor) => [tutor?.slug, tutor?.id]));
  return {
    paths: keys.map((key) => `/tutor-profile/${key}/`),
    tags: keys.map(tutorTag),
    reason: "tutor profile changed",
  };
}

/** The tags on the ~9,000 pages that list tutors: the SEO pages, hubs, sitemaps. */
export const TUTOR_LIST_TAGS: readonly string[] = [CACHE_TAGS.tutors, CACHE_TAGS.tutorVisibility, CACHE_TAGS.sitemap];

/**
 * Everything a tutor change touches, for an edit made by the team.
 *
 * The tutor's own pages and the two directory pages refresh at once; every
 * other page that lists tutors carries TUTOR_LIST_TAGS and is refreshed
 * stale-while-revalidate. It used to add 12 route patterns as well, which
 * hard-expired every /ib-tutors/, /igcse-tutors/ and /courses/ page (~1,450)
 * on each save, and none of those pages reads a tutor row: the location pages
 * call getTutorsFor* without a tutor list, and the course pages are tagged.
 */
export function getAffectedPathsForTutor(...tutors: Array<TutorMutationInput | null | undefined>): RevalidationTargets {
  const own = getAffectedPathsForTutorProfile(...tutors);
  return {
    paths: unique([...own.paths, "/tutors/", "/"]),
    tags: unique([...own.tags, ...TUTOR_LIST_TAGS]),
    reason: "tutor or tutor location changed",
  };
}

export function getAffectedPathsForFaq(...faqs: Array<FaqMutationInput | null | undefined>): RevalidationTargets {
  const paths = ["/"];
  for (const faq of faqs) {
    if (!faq) continue;
    const pagePath = normalizeRevalidationPath(faq.pageId);
    if (pagePath) paths.push(pagePath);
    const city = slugifyCachePathPart(faq.citySlug);
    if (city) {
      paths.push(`/ib-tutors/${city}/`);
      paths.push(`/igcse-tutors/${city}/`);
    }
  }
  return {
    paths: unique(paths),
    tags: [CACHE_TAGS.publicFaqs],
    reason: "FAQ content changed",
  };
}

export function getAffectedPathsForReviewSurface(tag: typeof CACHE_TAGS.testimonials | typeof CACHE_TAGS.successStories): RevalidationTargets {
  return {
    paths: ["/"],
    tags: [tag],
    reason: "homepage review content changed",
  };
}

export function getAffectedPathsForAsset(): RevalidationTargets {
  return {
    paths: [],
    tags: [CACHE_TAGS.assets],
    reason: "asset library changed",
  };
}

export function getAffectedPathsForInternalLink(link: InternalLinkMutationInput): RevalidationTargets {
  return {
    paths: unique([
      normalizeRevalidationPath(link.sourceUrl ?? link.sourcePagePath),
      normalizeRevalidationPath(link.targetUrl ?? link.targetPagePath),
      SITEMAP_PATH,
    ]),
    tags: [CACHE_TAGS.generatedPages, CACHE_TAGS.sitemap],
    reason: "internal links changed",
  };
}

export function mergeRevalidationTargets(reason: string, targets: RevalidationTargets[]): RevalidationTargets {
  return {
    paths: unique(targets.flatMap((target) => target.paths)),
    tags: unique(targets.flatMap((target) => target.tags)),
    reason,
  };
}
