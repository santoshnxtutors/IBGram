import "server-only";

import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/db";
import { cachedQuery, SCHEDULED_DATA_REVALIDATE, TAGGED_DATA_REVALIDATE } from "@/lib/cache/cached-query";
import { isStaticSafeSlug, normalizeSlug } from "@/lib/seo/slug-utils";
import { isCanonicalPath } from "@/lib/seo/canonical";

/** The URL-safe slug for a post, whatever the stored column holds. */
function publicSlug(slug: string): string {
  return isStaticSafeSlug(slug) ? slug : normalizeSlug(slug);
}


export { blogPath, parseBlogPath } from "./blog-path";
import { blogPath } from "./blog-path";

export const BLOG_CACHE_TAG = "blog";

/**
 * False for a post whose URL was folded into another post and now redirects.
 * The row is still published, so every listing and carousel kept linking it:
 * 15 pages pointed at one such redirect. The post itself is untouched.
 */
const isLivePost = (post: { slug: string; country: string | null }): boolean => isCanonicalPath(blogPath(post));

export type PublicBlogPost = {
  id: string;
  slug: string;
  /** URL country segment, or null for the posts that predate country support. */
  country: string | null;
  city: string | null;
  title: string;
  excerpt: string | null;
  body: string;
  authorName: string | null;
  categoryName: string | null;
  categorySlug: string | null;
  tags: string[];
  metaTitle: string | null;
  metaDescription: string | null;
  metaKeywords: string[];
  readingTimeMinutes: number | null;
  publishedAt: string | null;
  updatedAt: string;
  indexFlag: string;
  featuredImageUrl: string | null;
  featuredImageAlt: string | null;
  ogImageUrl: string | null;
};

export type PublicBlogCategory = { name: string; slug: string };

function estimateReadingTime(body: string): number {
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

/**
 * Rewrite a stored Asset url for public consumption. Legacy `/uploads/<key>`
 * static paths are served through the `/api/media/<key>` route handler; absolute
 * and already-rewritten urls pass through unchanged.
 */
function normaliseImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/uploads/")) return `/api/media/${trimmed.slice("/uploads/".length)}`;
  if (trimmed.startsWith("uploads/")) return `/api/media/${trimmed.slice("uploads/".length)}`;
  return trimmed;
}

function toPublic(row: {
  id: string;
  slug: string;
  country?: string | null;
  city?: string | null;
  title: string;
  excerpt: string | null;
  body: string;
  authorName: string | null;
  tags: string[];
  metaTitle: string | null;
  metaDescription: string | null;
  metaKeywords: string[];
  readingTimeMinutes: number | null;
  indexFlag: string;
  publishedAt: Date | string | null;
  updatedAt: Date | string;
  category: { name: string; slug: string } | null;
  featuredImage?: { url: string; altText?: string | null } | null;
  ogImage?: { url: string } | null;
}): PublicBlogPost {
  const toIso = (v: Date | string | null | undefined): string | null => {
    if (!v) return null;
    return v instanceof Date ? v.toISOString() : String(v);
  };
  return {
    id: row.id,
    // A handful of rows were saved with the raw title as the slug ("IB Tutor
    // Fees in Gurgaon: What Affects the Cost?"). isStaticSafeSlug kept those out
    // of the sitemap, but the listing pages still linked the encoded form, which
    // Googlebot crawled into Search Console's "Not found (404)" bucket.
    // Normalising here fixes every link, the sitemap and prerendering at once;
    // getBlogPostBySlug resolves the clean slug back to the row below.
    slug: publicSlug(row.slug),
    country: row.country?.trim()?.toLowerCase() || null,
    city: row.city?.trim()?.toLowerCase() || null,
    title: row.title,
    excerpt: row.excerpt,
    body: row.body,
    authorName: row.authorName,
    categoryName: row.category?.name ?? null,
    categorySlug: row.category?.slug ?? null,
    tags: row.tags ?? [],
    metaTitle: row.metaTitle,
    metaDescription: row.metaDescription,
    metaKeywords: row.metaKeywords ?? [],
    readingTimeMinutes: row.readingTimeMinutes ?? estimateReadingTime(row.body),
    publishedAt: toIso(row.publishedAt),
    updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
    indexFlag: row.indexFlag,
    featuredImageUrl: normaliseImageUrl(row.featuredImage?.url ?? null),
    featuredImageAlt: row.featuredImage?.altText?.trim() || null,
    ogImageUrl: normaliseImageUrl(row.ogImage?.url ?? null),
  };
}

/**
 * All published blog posts (status = published, and publishedAt in the past or
 * null), newest first. Used by the public /blog list.
 */
/**
 * A post as a card: everything the listings need, WITHOUT the body.
 *
 * The body is 93% of the payload. Caching it for a listing pushed
 * getPublishedBlogPosts to 3.7MB, over Next's 2MB unstable_cache ceiling, so the
 * cache write failed on every call and the full query re-ran for each of the
 * 9,240 pages a build generates. The build log carried one
 * "items over 2MB can not be cached" line per page. Without the body the same
 * set is 0.27MB and caches normally.
 */
export type PublicBlogCard = Omit<PublicBlogPost, "body">;

const CARD_SELECT = {
  id: true,
  slug: true,
  country: true,
  city: true,
  title: true,
  excerpt: true,
  authorName: true,
  tags: true,
  metaTitle: true,
  metaDescription: true,
  metaKeywords: true,
  readingTimeMinutes: true,
  indexFlag: true,
  publishedAt: true,
  updatedAt: true,
  category: { select: { name: true, slug: true } },
  featuredImage: { select: { url: true, altText: true } },
} as const;

/** Published posts as cards, newest first. Used by every listing and carousel. */
const getDbBlogCardPosts = cachedQuery(
  async (): Promise<PublicBlogCard[]> => {
    const rows = await prisma.blogPost.findMany({
      where: { status: "published" },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      // 118 general + 235 UAE posts: a 200 cap silently dropped the oldest from /blog/ and every listing.
      take: 1000,
      select: CARD_SELECT,
    });
    const now = Date.now();
    return rows
      .filter((r) => !r.publishedAt || new Date(r.publishedAt).getTime() <= now)
      .map((r) => {
        const { body: _body, ...card } = toPublic({ ...r, body: "" });
        return card;
      })
      .filter(isLivePost);
  },
  ["public-blog-cards"],
  { tags: [BLOG_CACHE_TAG], revalidate: SCHEDULED_DATA_REVALIDATE },
  [],
);

export async function getBlogCardPosts(): Promise<PublicBlogCard[]> {
  const cards = await getDbBlogCardPosts();
  const preview = localPreviewPosts()
    .filter((p) => !cards.some((c) => c.slug === p.slug))
    .map(({ body: _body, ...card }) => card);
  return preview.length ? [...preview, ...cards] : cards;
}

export const getPublishedBlogPosts = cachedQuery(
  async (): Promise<PublicBlogPost[]> => {
    const rows = await prisma.blogPost.findMany({
      where: { status: "published" },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: 200,
      include: { category: true, featuredImage: true },
    });
    const now = Date.now();
    return rows
      .filter((r) => !r.publishedAt || new Date(r.publishedAt).getTime() <= now)
      .map(toPublic)
      .filter(isLivePost);
  },
  ["public-blog-posts"],
  { tags: [BLOG_CACHE_TAG], revalidate: SCHEDULED_DATA_REVALIDATE },
  [],
);

/** Single published post by slug (for the /blog/[slug] detail page). */
const getDbBlogPostBySlug = cachedQuery(
  async (slug: string): Promise<PublicBlogPost | null> => {
    let row = await prisma.blogPost.findUnique({
      where: { slug },
      include: { category: true, featuredImage: true, ogImage: true },
    });
    // Miss on a clean slug can still be a row whose stored slug is the raw
    // title. Match on the normalised form so the link toPublic() emits
    // resolves instead of 404ing.
    // Only slugs are pulled here: this runs on every /blog/<unknown> hit,
    // which is a path crawlers find constantly, so it must not load every
    // post body. The one match is then fetched in full.
    if (!row) {
      const slugs = await prisma.blogPost.findMany({
        where: { status: "published" },
        select: { slug: true },
        take: 3000,
      });
      const match = slugs.find((c) => normalizeSlug(c.slug) === slug);
      row = match
        ? await prisma.blogPost.findUnique({
            where: { slug: match.slug },
            include: { category: true, featuredImage: true, ogImage: true },
          })
        : null;
    }
    if (!row || row.status !== "published") return null;
    if (row.publishedAt && new Date(row.publishedAt).getTime() > Date.now()) return null;
    return toPublic(row);
  },
  ["public-blog-post-by-slug"],
  { tags: [BLOG_CACHE_TAG], revalidate: SCHEDULED_DATA_REVALIDATE },
  null,
);

export async function getBlogPostBySlug(slug: string): Promise<PublicBlogPost | null> {
  return (await getDbBlogPostBySlug(slug)) ?? localPreviewPosts().find((p) => p.slug === slug) ?? null;
}

/**
 * Development only: the UAE posts in scripts/uae-blogs/posts/ that write.ts has not
 * put in the database, so localhost shows them before they go live. Read on every
 * call, outside the cache, so an edited file shows on reload. Production never
 * reads these files. They render noindex.
 */
function localPreviewPosts(): PublicBlogPost[] {
  if (process.env.NODE_ENV !== "development") return [];
  const dir = path.join(/* turbopackIgnore: true */ process.cwd(), "scripts", "uae-blogs", "posts");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((file): PublicBlogPost[] => {
    if (!file.endsWith(".md")) return [];
    const m = fs
      .readFileSync(path.join(/* turbopackIgnore: true */ dir, file), "utf8")
      .replace(/\r\n/g, "\n")
      .match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!m) return [];
    let head: Pick<PublicBlogPost, "slug" | "title" | "excerpt" | "metaTitle" | "metaDescription" | "metaKeywords" | "tags">;
    try {
      head = JSON.parse(m[1]);
    } catch {
      return []; // a writer is mid-save
    }
    const body = m[2].trim();
    return [
      {
        id: `preview-${head.slug}`,
        slug: head.slug,
        country: "uae",
        city: null,
        title: head.title,
        excerpt: head.excerpt,
        body,
        authorName: "IB Gram Editorial",
        categoryName: null,
        categorySlug: null,
        tags: head.tags ?? [],
        metaTitle: head.metaTitle,
        metaDescription: head.metaDescription,
        metaKeywords: head.metaKeywords ?? [],
        readingTimeMinutes: estimateReadingTime(body),
        publishedAt: null,
        updatedAt: new Date().toISOString(),
        indexFlag: "noindex",
        // The image the published UAE posts carry; write.ts links the same Asset.
        featuredImageUrl: "/api/media/blog/mw4hxtuz-929c5ebc-IBGram_UAE.png",
        featuredImageAlt: "IB Gram UAE online tutoring",
        ogImageUrl: null,
      },
    ];
  });
}

// Special tags an admin sets to surface a post on a home page.
export const HOME_TAG_IB = "home-ib";
export const HOME_TAG_IGCSE = "home-igcse";

/**
 * Posts to feature on a home page. Returns posts tagged `home-ib` / `home-igcse`
 * (newest first). If none are tagged, falls back to the latest published posts
 * so the home section is never empty.
 */
export const getHomeBlogPosts = cachedQuery(
  async (surface: "ib" | "igcse", limit: number = 3): Promise<PublicBlogPost[]> => {
    const tag = surface === "igcse" ? HOME_TAG_IGCSE : HOME_TAG_IB;
    const tagged = await prisma.blogPost.findMany({
      where: { status: "published", tags: { has: tag } },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: limit,
      include: { category: true, featuredImage: true },
    });
    const now = Date.now();
    const visible = (rows: typeof tagged) =>
      rows.filter((r) => !r.publishedAt || new Date(r.publishedAt).getTime() <= now).map(toPublic).filter(isLivePost);

    const taggedVisible = visible(tagged);
    if (taggedVisible.length >= limit) return taggedVisible.slice(0, limit);

    // Fallback: top up with latest published posts (excluding ones already shown).
    const latest = await prisma.blogPost.findMany({
      where: { status: "published" },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: limit + taggedVisible.length,
      include: { category: true, featuredImage: true },
    });
    const seen = new Set(taggedVisible.map((p) => p.id));
    const filler = visible(latest).filter((p) => !seen.has(p.id));
    return [...taggedVisible, ...filler].slice(0, limit);
  },
  ["public-home-blog-posts"],
  { tags: [BLOG_CACHE_TAG], revalidate: SCHEDULED_DATA_REVALIDATE },
  [] as PublicBlogPost[],
);

/** Distinct categories that have at least one published post. */
export const getBlogCategories = cachedQuery(
  async (): Promise<PublicBlogCategory[]> => {
    const cats = await prisma.blogCategory.findMany({
      where: { posts: { some: { status: "published" } } },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { name: true, slug: true },
    });
    return cats;
  },
  ["public-blog-categories"],
  { tags: [BLOG_CACHE_TAG], revalidate: TAGGED_DATA_REVALIDATE },
  [],
);

/** Slugs of all published posts — for generateStaticParams. */

/**
 * Published posts for one country segment, newest first. Used by the country
 * landing pages to surface their own guides; a country with no posts yet simply
 * renders no section rather than an empty one.
 */
export const getBlogPostsByCountry = cachedQuery(
  async (country: string, take: number = 6): Promise<PublicBlogPost[]> => {
    const key = country.trim().toLowerCase();
    if (!key) return [];
    const rows = await prisma.blogPost.findMany({
      where: { status: "published", country: key },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take,
      // Body never read: landing pages list these, they never render one, and a
      // 20,000-word body per row is what pushed a cached blog query over Next's
      // 2MB unstable_cache ceiling once already. The /uae/ pages ask for all 235.
      select: CARD_SELECT,
    });
    const now = Date.now();
    return rows
      .filter((r) => !r.publishedAt || new Date(r.publishedAt).getTime() <= now)
      .map((r) => toPublic({ ...r, body: "" }))
      .filter(isLivePost);
  },
  ["blog-by-country"],
  { tags: [BLOG_CACHE_TAG], revalidate: TAGGED_DATA_REVALIDATE },
  [] as PublicBlogPost[],
);

export async function getPublishedBlogSlugs(): Promise<string[][]> {
  try {
    const rows = await prisma.blogPost.findMany({
      where: { status: "published" },
      select: { slug: true, country: true },
      take: 3000,
    });
    // A slug accidentally set to a title containing ":" or spaces would
    // prerender to an illegal filename and crash `actions/upload-artifact`
    // during deploy. Normalise rather than drop, so the post still gets a
    // prerendered, crawlable URL (getBlogPostBySlug resolves it back).
    // Returned as catch-all segment arrays: ["my-post"] or ["uae", "my-post"].
    return rows
      .map((r) => ({ slug: publicSlug(r.slug), country: r.country?.trim().toLowerCase() || null }))
      .filter((r) => isStaticSafeSlug(r.slug))
      .map((r) => (r.country ? [r.country, r.slug] : [r.slug]));
  } catch {
    return [];
  }
}

/** Published, indexable posts as sitemap rows ({ slug, lastModified }). */
export async function getBlogSitemapEntries(): Promise<Array<{ slug: string; path: string; lastModified: string }>> {
  try {
    const rows = await prisma.blogPost.findMany({
      where: { status: "published", indexFlag: { not: "noindex" } },
      select: { slug: true, country: true, updatedAt: true, publishedAt: true },
      take: 3000,
    });
    const now = Date.now();
    return rows
      .filter((r) => !r.publishedAt || new Date(r.publishedAt).getTime() <= now)
      .map((r) => {
        const slug = publicSlug(r.slug);
        const country = r.country?.trim().toLowerCase() || null;
        return { slug, path: blogPath({ slug, country }), lastModified: r.updatedAt.toISOString() };
      })
      .filter((r) => isStaticSafeSlug(r.slug));
  } catch {
    return [];
  }
}
