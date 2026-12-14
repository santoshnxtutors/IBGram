import type { Metadata } from "next";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { getBlogCardPosts, getBlogCategories } from "@/lib/cms/blog";
import { blogPath } from "@/lib/cms/blog-path";
import { BlogListClient } from "./BlogListClient";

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
      <div className="container mx-auto max-w-7xl px-4 pt-8 md:px-6 md:pt-10">
        {posts.length === 0 ? (
          <div className="mx-auto max-w-3xl py-24 text-center">
            <h1 className="mb-4 text-4xl font-black tracking-tight text-foreground md:text-6xl">
              IB Gram <span className="text-gradient">Insights</span>
            </h1>
            <p className="text-lg text-muted-foreground">
              New articles are on the way. Check back soon for IB and IGCSE study guides and strategy.
            </p>
          </div>
        ) : (
          // Meta fields stay on the server: about 40% of each card, and every card ships in the client payload.
          <BlogListClient posts={posts.map(({ metaTitle: _t, metaDescription: _d, metaKeywords: _k, ...card }) => card)} categories={categories} />
        )}

        {/* BlogListClient is a client component that renders PAGE_SIZE=9 posts and reveals
            the rest behind a "load more" click, so only 9 of the published posts ever reach
            the server HTML. Googlebot does not press the button: the remaining posts had no
            crawlable link anywhere on the site and Search Console reported them
            "Discovered - currently not indexed" with referringUrls: 0. This archive keeps
            every post one crawlable hop from /blog/. */}
        {posts.length > 0 && (
          <nav aria-label="All articles" className="mt-16 border-t border-border/60 pt-8">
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
    </div>
  );
}
