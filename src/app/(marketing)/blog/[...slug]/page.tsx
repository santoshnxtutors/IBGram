import { ResourcesGrid } from "@/components/home/ResourcesGrid";
import { searchH1, seeAlsoLinks } from "@/lib/seo/search-targets";
import { SeeAlsoLinks } from "@/components/seo/SeeAlsoLinks";
import type { Metadata } from "next";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ArrowLeft, ArrowRight, CalendarDays, Clock, Tag, User } from "lucide-react";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { headingId, Markdown } from "@/components/blog/Markdown";
import { absoluteUrl, normalizeSlug, SITE_URL } from "@/lib/seo/slug-utils";
import { blogPath, getBlogPostBySlug, getPublishedBlogSlugs, getBlogCardPosts, parseBlogPath } from "@/lib/cms/blog";
import { prerenderSlice } from "@/lib/seo/prerender";
import { CountryBlogHub, countryName } from "@/components/blog/CountryBlogHub";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

export const revalidate = 600;
export const dynamicParams = true;

// Catch-all so one route serves both shapes: /blog/<slug>/ for the posts that
// predate country support, and /blog/<country>/<slug>/ for the rest. Next.js
// rejects [slug] and [country]/[slug] side by side - different dynamic names at
// the same position - so the catch-all is the only way to keep the old URLs.
type Props = { params: Promise<{ slug: string[] }> };

export async function generateStaticParams() {
  const paths = await getPublishedBlogSlugs();
  return prerenderSlice(paths.map((slug) => ({ slug })));
}

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

/** /blog/<country>/ lists that country's guides; null when the segment is not a country with posts. */
async function countryHubPosts(segments: string[]) {
  if (segments.length !== 1) return null;
  const key = segments[0].toLowerCase();
  const posts = (await getBlogCardPosts()).filter((p) => p.country === key);
  return posts.length ? { country: key, posts } : null;
}

/** Markdown inline syntax stripped, for schema text. */
function plainText(md: string): string {
  return md
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** `### question` + answer paragraphs under the body's "Frequently Asked Questions" H2. */
function extractFaqs(body: string): Array<{ question: string; answer: string }> {
  const section = body.split(/^##\s+/m).find((s) => /^(frequently asked questions|faqs?)\b/i.test(s));
  if (!section) return [];
  return section
    .split(/^###\s+/m)
    .slice(1)
    .map((chunk) => {
      const [question, ...rest] = chunk.split("\n");
      return { question: plainText(question), answer: plainText(rest.join(" ")) };
    })
    .filter((f) => f.question && f.answer);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug: segments } = await params;
  const hub = await countryHubPosts(segments ?? []);
  if (hub) {
    const name = countryName(hub.country);
    const title = `IB and IGCSE Guides for ${name} Families`;
    const description = resolveMetaDescription(
      `${hub.posts.length} in-depth guides for ${name} students and parents: IB and IGCSE subjects, coursework, exams, schools, university applications and online tutoring.`,
    );
    const url = absoluteUrl(`/blog/${hub.country}/`);
    const images = [absoluteUrl("/images/ib-gram-city-og.png")];
    return {
      title: resolvePageTitle(title),
      description,
      alternates: { canonical: url },
      robots: { index: true, follow: true },
      openGraph: { type: "website", url, title, description, siteName: "IB Gram", images },
      // Without it X shows the root layout's generic title: Next fills twitter from openGraph only when the layout sets none.
      twitter: { card: "summary_large_image", title, description, images },
    };
  }
  const parsed = parseBlogPath(segments ?? []);
  const post = parsed ? await getBlogPostBySlug(parsed.slug) : null;
  if (!post) return { title: "Article not found", robots: { index: false, follow: false } };

  const url = absoluteUrl(blogPath(post));
  const title = post.metaTitle ?? post.title;
  const description = resolveMetaDescription(post.metaDescription ?? post.excerpt ?? `${post.title} — IB Gram Insights.`);
  const shouldIndex = post.indexFlag !== "noindex";
  const socialImage = post.ogImageUrl ?? post.featuredImageUrl;
  const absoluteSocialImage = socialImage
    ? socialImage.startsWith("http")
      ? socialImage
      : `${SITE_URL}${socialImage.startsWith("/") ? "" : "/"}${socialImage}`
    : null;
  // A post with no image of its own still needs one to share: the site's default.
  const ogImages = [absoluteSocialImage ?? absoluteUrl("/images/ib-gram-city-og.png")];

  return withGscKeywords<Metadata>({
    title: resolvePageTitle(title),
    description,
    keywords: post.metaKeywords.length ? post.metaKeywords : post.tags,
    alternates: { canonical: url },
    robots: { index: shouldIndex, follow: true },
    openGraph: {
      type: "article",
      url,
      title,
      description,
      siteName: "IB Gram",
      publishedTime: post.publishedAt ?? undefined,
      modifiedTime: post.updatedAt,
      authors: [post.authorName ?? "IB Gram Editorial"],
      images: ogImages,
    },
    twitter: { card: "summary_large_image", title, description, images: ogImages },
  });
}

export default async function BlogPostPage({ params }: Props) {
  const { slug: segments } = await params;
  const hub = await countryHubPosts(segments ?? []);
  if (hub) return <CountryBlogHub country={hub.country} posts={hub.posts} />;
  const parsed = parseBlogPath(segments ?? []);
  if (!parsed) notFound();
  const { slug } = parsed;
  const post = await getBlogPostBySlug(slug);
  if (!post) {
    // Old posts were saved with the title as the slug ("IB Tutor Fees in Gurgaon: What Affects the Cost?");
    // those were renamed to kebab-case, so send the old URL to its new home.
    const clean = normalizeSlug(slug);
    if (clean && clean !== slug) {
      const target = await getBlogPostBySlug(clean);
      if (target) permanentRedirect(blogPath(target));
    }
    notFound();
  }

  const url = absoluteUrl(blogPath(post));

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      { "@type": "ListItem", position: 2, name: "Blog", item: absoluteUrl("/blog/") },
      ...(post.country
        ? [{ "@type": "ListItem", position: 3, name: `${countryName(post.country)} guides`, item: absoluteUrl(`/blog/${post.country}/`) }]
        : []),
      { "@type": "ListItem", position: post.country ? 4 : 3, name: post.title, item: url },
    ],
  };

  // Absolute image URL for BlogPosting.image (rich results require absolute).
  const schemaImageSource = post.featuredImageUrl ?? post.ogImageUrl;
  const schemaImage = schemaImageSource
    ? schemaImageSource.startsWith("http")
      ? schemaImageSource
      : `${SITE_URL}${schemaImageSource.startsWith("/") ? "" : "/"}${schemaImageSource}`
    : null;

  const articleSchema = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.metaDescription ?? post.excerpt ?? undefined,
    url,
    datePublished: post.publishedAt ?? undefined,
    dateModified: post.updatedAt,
    // A named byline is a Person; the editorial fallback stays an Organization.
    author: post.authorName
      ? { "@type": "Person", name: post.authorName }
      : { "@type": "Organization", name: "IB Gram Editorial" },
    ...(schemaImage ? { image: [schemaImage] } : {}),
    publisher: {
      "@type": "Organization",
      name: "IB Gram",
      url: absoluteUrl("/"),
    },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    keywords: (post.metaKeywords.length ? post.metaKeywords : post.tags).join(", ") || undefined,
    articleSection: post.categoryName ?? undefined,
    wordCount: post.body.split(/\s+/).filter(Boolean).length,
    inLanguage: "en-IN",
  };

  const faqs = extractFaqs(post.body);
  const faqSchema = faqs.length
    ? {
        "@type": "FAQPage",
        mainEntity: faqs.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: { "@type": "Answer", text: f.answer },
        })),
      }
    : null;

  const toc = [...post.body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());

  // "Keep reading": posts sharing the most topic tags (or the category) first, newest first among ties.
  const all = await getBlogCardPosts();
  const topicTags = post.tags.filter((t) => !t.startsWith("home-"));
  const relevance = (p: (typeof all)[number]) =>
    p.tags.filter((t) => topicTags.includes(t)).length +
    (p.categorySlug && p.categorySlug === post.categorySlug ? 1 : 0) +
    // A UAE reader is better served by another UAE guide than by a Gurgaon one with the same tags.
    (post.country && p.country === post.country ? 2 : 0);
  const related = all
    .filter((p) => p.slug !== post.slug)
    .map((p) => ({ p, score: relevance(p) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ p }) => p);

  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [breadcrumbSchema, articleSchema, ...(faqSchema ? [faqSchema] : [])],
        }}
      />

      <article className="container mx-auto max-w-3xl px-4 pt-8 md:px-6 md:pt-10">
        <Link
          href={post.country ? `/blog/${post.country}/` : "/blog/"}
          className="mb-8 inline-flex items-center gap-2 text-sm font-bold text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="size-4" /> {post.country ? `All ${countryName(post.country)} guides` : "All articles"}
        </Link>

        {post.categoryName && (
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/5 px-3 py-1 text-xs font-black uppercase tracking-[0.16em] text-primary">
            <Tag className="size-3" /> {post.categoryName}
          </div>
        )}

        <h1 className="text-3xl font-black leading-[1.1] tracking-tight text-foreground sm:text-4xl md:text-5xl">
          {searchH1(blogPath(post), post.title)}
        </h1>

        {post.excerpt && (
          <p className="mt-5 text-lg font-medium leading-relaxed text-muted-foreground md:text-xl">{post.excerpt}</p>
        )}
        <SeeAlsoLinks links={seeAlsoLinks(blogPath(post))} className="mt-5" />

        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-border/50 py-4 text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <User className="size-3.5 text-primary" /> {post.authorName ?? "IB Gram Editorial"}
          </span>
          {post.publishedAt && (
            <span className="flex items-center gap-1.5">
              <CalendarDays className="size-3.5 text-primary" /> {formatDate(post.publishedAt)}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <Clock className="size-3.5 text-primary" /> {post.readingTimeMinutes} min read
          </span>
        </div>

        {/* Featured image */}
        {post.featuredImageUrl && (
          <div className="mt-8 aspect-[16/9] w-full overflow-hidden rounded-3xl border border-border/50 bg-card">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={post.featuredImageUrl}
              alt={post.featuredImageAlt ?? post.title}
              width={1600}
              height={900}
              fetchPriority="high"
              className="size-full object-cover"
            />
          </div>
        )}

        {/* Full-bleed: the article column is too narrow for the grid. */}
        <div className="mx-[calc(50%-50vw)] mt-8">
          <ResourcesGrid topic={post.title} />
        </div>

        {toc.length >= 4 && (
          <details className="mt-8 rounded-2xl border border-border/60 bg-card/40 p-5 open:pb-6">
            <summary className="cursor-pointer text-sm font-black uppercase tracking-[0.14em] text-foreground">
              In this guide · {toc.length} sections
            </summary>
            <nav aria-label="Table of contents">
              <ol className="mt-4 space-y-2 text-sm font-semibold">
                {toc.map((h) => (
                  <li key={h}>
                    <a href={`#${headingId(h)}`} className="text-muted-foreground transition-colors hover:text-primary">
                      {plainText(h)}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </details>
        )}

        {/* Body */}
        <Markdown content={post.body} className="mt-8" />

        {/* Tags */}
        {post.tags.length > 0 && (
          <div className="mt-10 flex flex-wrap gap-2 border-t border-border/50 pt-8">
            {post.tags.map((t) => (
              <span
                key={t}
                className="rounded-full border border-border/60 bg-muted/20 px-3 py-1 text-xs font-bold text-muted-foreground"
              >
                #{t}
              </span>
            ))}
          </div>
        )}

        {/* Country service cross-links — blog→service backlinks for internal link equity */}
        {post.country === "uae" && (
          <nav className="mt-10 rounded-2xl border border-border/60 bg-muted/20 p-6" aria-label="IB tutoring in the UAE">
            <h2 className="text-lg font-black tracking-tight text-foreground">IB &amp; IGCSE Tutoring in the UAE</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                { href: "/uae/", label: "UAE Tutors" },
                { href: "/uae/dubai/", label: "Dubai Tutors" },
                { href: "/uae/abu-dhabi/", label: "Abu Dhabi Tutors" },
                { href: "/uae/sharjah/", label: "Sharjah Tutors" },
                { href: "/uae/ajman/", label: "Ajman Tutors" },
                { href: "/uae/dubai/ib-maths-tutor/", label: "IB Maths Tutor Dubai" },
                { href: "/uae/dubai/ib-physics-tutor/", label: "IB Physics Tutor Dubai" },
                { href: "/uae/dubai/ib-chemistry-tutor/", label: "IB Chemistry Tutor Dubai" },
                { href: "/uae/dubai/ib-economics-tutor/", label: "IB Economics Tutor Dubai" },
                { href: "/uae/dubai/ib-english-tutor/", label: "IB English Tutor Dubai" },
              ].map((l) => (
                <Link key={l.href} href={l.href} className="rounded-full border border-border/60 bg-background/80 px-3 py-1.5 text-xs font-bold text-muted-foreground transition-colors hover:border-primary/30 hover:text-primary">
                  {l.label}
                </Link>
              ))}
            </div>
          </nav>
        )}
        {post.country === "saudi-arabia" && (
          <nav className="mt-10 rounded-2xl border border-border/60 bg-muted/20 p-6" aria-label="IB tutoring in Saudi Arabia">
            <h2 className="text-lg font-black tracking-tight text-foreground">IB &amp; IGCSE Tutoring in Saudi Arabia</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                { href: "/saudi-arabia/", label: "Saudi Arabia Tutors" },
                { href: "/saudi-arabia/riyadh/", label: "Riyadh Tutors" },
                { href: "/saudi-arabia/jeddah/", label: "Jeddah Tutors" },
                { href: "/saudi-arabia/dammam/", label: "Dammam Tutors" },
              ].map((l) => (
                <Link key={l.href} href={l.href} className="rounded-full border border-border/60 bg-background/80 px-3 py-1.5 text-xs font-bold text-muted-foreground transition-colors hover:border-primary/30 hover:text-primary">
                  {l.label}
                </Link>
              ))}
            </div>
          </nav>
        )}

        {/* CTA */}
        <div className="mt-12 rounded-[2rem] border border-primary/20 bg-card/40 p-8 text-center">
          <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">
            Need a tutor for this subject?
          </h2>
          <p className="mt-3 text-base font-medium leading-relaxed text-muted-foreground">
            Share your city, programme stage and subject — the IB Gram advisor team replies with a small, honest
            shortlist.
          </p>
          <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/contact-us/"
              className="shimmer-btn inline-flex h-14 w-full max-w-xs items-center justify-center whitespace-nowrap rounded-xl bg-primary px-7 text-base font-black text-primary-foreground transition-all hover:shadow-lg hover:shadow-primary/20 sm:w-auto"
            >
              Speak with an Advisor <ArrowRight className="ml-2 size-5" />
            </Link>
            <Link
              href="/tutors/"
              className="inline-flex h-14 w-full max-w-xs items-center justify-center whitespace-nowrap rounded-xl border border-border bg-background/50 px-7 text-base font-black text-foreground transition-all hover:border-secondary/50 hover:bg-muted/30 sm:w-auto"
            >
              Browse Tutors
            </Link>
          </div>
        </div>
      </article>

      {/* Related */}
      {related.length > 0 && (
        <section className="container mx-auto max-w-6xl px-4 py-16 md:px-6 md:py-24">
          <h2 className="mb-8 text-2xl font-black tracking-tight text-foreground md:text-3xl">Keep reading</h2>
          <div className="grid grid-cols-1 gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((p) => (
              <Link key={p.id} href={blogPath(p)} className="group flex flex-col">
                <div className="relative mb-5 aspect-[16/10] w-full overflow-hidden rounded-3xl border border-border/50 bg-card transition-all group-hover:border-primary/20">
                  {p.featuredImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={p.featuredImageUrl}
                      alt={p.title}
                      loading="lazy"
                      className="absolute inset-0 size-full object-cover transition-transform duration-500 group-hover:scale-105"
                    />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center bg-muted/10">
                      <span className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                        IB Gram
                      </span>
                    </div>
                  )}
                </div>
                {p.categoryName && (
                  <span className="mb-2 text-[11px] font-black uppercase tracking-widest text-primary">
                    {p.categoryName}
                  </span>
                )}
                <h3 className="line-clamp-2 text-lg font-black leading-snug transition-colors group-hover:text-primary">
                  {p.title}
                </h3>
                <p className="mt-2 line-clamp-2 text-sm font-medium leading-relaxed text-muted-foreground">
                  {p.excerpt}
                </p>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
