import type { Metadata } from "next";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { getBlogCardPosts, getBlogCategories } from "@/lib/cms/blog";
import { countryName, GuideHub, type GuideGroup } from "@/components/blog/CountryBlogHub";
import { blogPath } from "@/lib/cms/blog-path";

export const revalidate = 600;

const pageUrl = absoluteUrl("/blog/");

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "IB Gram Insights — IB & IGCSE Blog, Study Guides and IA Help" },
  description:
    "The IB Gram blog: Maths AA vs AI choices, Internal Assessment and Extended Essay walkthroughs, IGCSE revision plans and board comparisons for parents.",
  keywords: [
    "IB blog",
    "IGCSE blog",
    "IB study guide",
    "IB DP tips",
    "IGCSE revision tips",
    "IB Internal Assessment guide",
    "IB Extended Essay help",
    "IB parent guide",
    "IB Maths AA AI",
    "IB tutoring blog India",
  ],
  alternates: { canonical: pageUrl },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    url: pageUrl,
    title: "IB Gram Insights — IB & IGCSE Blog and Study Guides",
    description:
      "Expert IB and IGCSE articles: subject strategy, IA/EE guides, revision habits and parent guidance.",
    siteName: "IB Gram",
    images: [{ url: absoluteUrl("/images/ib-gram-city-og.png"), alt: "IB Gram Insights" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "IB & IGCSE Blog | IB Gram",
    description: "Expert IB and IGCSE articles, study guides and parent insights.",
    images: [absoluteUrl("/images/ib-gram-city-og.png")],
  },
});

export default async function BlogListingPage() {
  const [posts, categories] = await Promise.all([getBlogCardPosts(), getBlogCategories()]);

  // Same layout as /blog/<country>/: section pills, then a card grid per section.
  // Country guides get one section each (newest six, plus a link to their hub);
  // the general posts are grouped by category, in the admin's category order.
  const general = posts.filter((p) => !p.country);
  const byCategory = new Map<string, typeof general>();
  for (const p of general) {
    const label = p.categoryName ?? "More guides";
    byCategory.set(label, [...(byCategory.get(label) ?? []), p]);
  }
  const order = [...categories.map((c) => c.name), "More guides"];
  const countries = [...new Set(posts.map((p) => p.country).filter((c): c is string => Boolean(c)))];
  const groups: GuideGroup[] = [
    ...countries.map((c) => {
      const list = posts.filter((p) => p.country === c);
      return {
        label: `${countryName(c)} guides`,
        posts: list.slice(0, 6),
        more: { href: `/blog/${c}/`, label: `All ${list.length} ${countryName(c)} guides` },
      };
    }),
    ...[...byCategory]
      .sort(([a], [b]) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)))
      .map(([label, list]) => ({ label, posts: list })),
  ];

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      { "@type": "ListItem", position: 2, name: "Blog", item: pageUrl },
    ],
  };

  const blogSchema = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: "IB Gram Insights",
    url: pageUrl,
    description: "IB and IGCSE strategy, study guides and parent insights from IB Gram.",
    blogPost: posts.slice(0, 20).map((p) => ({
      "@type": "BlogPosting",
      headline: p.title,
      url: absoluteUrl(blogPath(p)),
      datePublished: p.publishedAt ?? undefined,
      dateModified: p.updatedAt,
      author: { "@type": "Organization", name: p.authorName ?? "IB Gram Editorial" },
    })),
  };

  return (
    <div className="min-h-screen overflow-x-hidden bg-background pb-24 text-foreground">
      <JsonLd data={{ "@context": "https://schema.org", "@graph": [breadcrumbSchema, blogSchema] }} />
      <GuideHub
        title="IB and IGCSE guides from IB Gram"
        intro={`${posts.length} in-depth guides on IB and IGCSE subjects, coursework, exams, revision, university applications and choosing support, for students and parents.`}
        groups={groups}
      />

      {/* Every post one crawlable hop from /blog/: the UAE section above shows six of its guides. */}
      {posts.length > 0 && (
        <nav aria-label="All articles" className="container mx-auto mt-16 max-w-6xl border-t border-border/60 px-4 pt-8 md:px-6">
          <h2 className="mb-4 text-lg font-bold tracking-tight text-foreground">All articles</h2>
          <ul className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {posts.map((p) => (
              <li key={p.slug}>
                <a href={blogPath(p)} className="text-muted-foreground transition-colors hover:text-primary">
                  {p.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
