export const CACHE_TAGS = {
  generatedPages: "cms:generated-pages",
  sitemap: "seo:sitemap",
  blog: "blog",
  tutors: "cms:tutors",
  tutorVisibility: "cms:tutor-visibility",
  tutorReach: "cms:tutor-reach",
  homepage: "cms:homepage",
  publicFaqs: "cms:public-faqs",
  testimonials: "cms:testimonials",
  successStories: "cms:success-stories",
  assets: "cms:assets",
  // Listed so /api/revalidate accepts them when applyRevalidationTargets relays
  // a change to the sibling instances (values as in @/lib/jobs and seo-db.ts).
  jobs: "jobs",
  seoRedirects: "seo:redirects",
  seoCanonicals: "seo:canonicals",
  seoRobots: "seo:robots",
  resources: "resources", // RESOURCES_TAG in @/lib/resources/catalogue
} as const;

export const ALLOWED_REVALIDATION_TAGS = new Set<string>(Object.values(CACHE_TAGS));

/** One tutor's own cached data and profile page, keyed by whichever of id or slug the URL used. */
export const TUTOR_TAG_PREFIX = "cms:tutor:";
export const tutorTag = (idOrSlug: string) => `${TUTOR_TAG_PREFIX}${idOrSlug}`;

