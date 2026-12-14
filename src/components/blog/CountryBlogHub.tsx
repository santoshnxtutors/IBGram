import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { blogPath } from "@/lib/cms/blog-path";
import { absoluteUrl } from "@/lib/seo/slug-utils";

type HubPost = { slug: string; country: string | null; title: string; excerpt: string | null; tags: string[] };

/** First matching tag wins, so every post lands in exactly one section. */
const SECTIONS: Array<[string, string]> = [
  ["coursework", "IA, Extended Essay, TOK and CAS"],
  ["exams", "Exams, grades and revision"],
  ["subject-guide", "Subject guides"],
  ["ib-myp", "MYP and PYP"],
  ["ib-pyp", "MYP and PYP"],
  ["university", "University applications"],
  ["relocation", "Moving, switching and settling in"],
  ["parents", "For parents"],
];

export const COUNTRY_NAMES: Record<string, string> = { uae: "UAE", "saudi-arabia": "Saudi Arabia" };

export function countryName(country: string): string {
  return COUNTRY_NAMES[country] ?? country.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** /blog/<country>/: every guide for one country, grouped, so none is more than one hop from the blog. */
export function CountryBlogHub({ country, posts }: { country: string; posts: HubPost[] }) {
  const name = countryName(country);
  const url = absoluteUrl(`/blog/${country}/`);
  const groups = new Map<string, HubPost[]>();
  for (const p of posts) {
    const label = SECTIONS.find(([tag]) => p.tags.includes(tag))?.[1] ?? `More ${name} guides`;
    groups.set(label, [...(groups.get(label) ?? []), p]);
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-background pb-24 text-foreground">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
                { "@type": "ListItem", position: 2, name: "Blog", item: absoluteUrl("/blog/") },
                { "@type": "ListItem", position: 3, name: `${name} guides`, item: url },
              ],
            },
            {
              "@type": "CollectionPage",
              name: `IB and IGCSE guides for ${name} families`,
              url,
              hasPart: posts.map((p) => ({ "@type": "BlogPosting", headline: p.title, url: absoluteUrl(blogPath(p)) })),
            },
          ],
        }}
      />
      <div className="container mx-auto max-w-6xl px-4 pt-8 md:px-6 md:pt-10">
        <Link href="/blog/" className="mb-8 inline-flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-primary">
          <ArrowLeft className="size-4" /> All articles
        </Link>
        <h1 className="text-3xl font-black leading-[1.1] tracking-tight sm:text-4xl md:text-5xl">
          IB and IGCSE guides for {name} families
        </h1>
        <p className="mt-5 max-w-3xl text-lg font-medium leading-relaxed text-muted-foreground">
          {posts.length} in-depth guides on subjects, coursework, exams, schools, university applications and study
          routines, written for students and parents in the {name}. Tutoring for {name} families is one-to-one and online.
        </p>
        <nav aria-label="Sections" className="mt-8 flex flex-wrap gap-2">
          {[...groups.keys()].map((label) => (
            <a
              key={label}
              href={`#${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
              className="rounded-full border border-border/60 px-3 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary/40 hover:text-primary"
            >
              {label} ({groups.get(label)!.length})
            </a>
          ))}
        </nav>
        {[...groups].map(([label, list]) => (
          <section key={label} id={label.toLowerCase().replace(/[^a-z0-9]+/g, "-")} className="mt-14 scroll-mt-24">
            <h2 className="mb-6 text-2xl font-black tracking-tight md:text-3xl">{label}</h2>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((p) => (
                <li key={p.slug}>
                  <Link
                    href={blogPath(p)}
                    className="group flex h-full flex-col rounded-2xl border border-border/60 bg-card/40 p-5 transition-colors hover:border-primary/40"
                  >
                    <span className="text-base font-black leading-snug group-hover:text-primary">{p.title}</span>
                    {p.excerpt && <span className="mt-2 line-clamp-3 text-sm font-medium leading-relaxed text-muted-foreground">{p.excerpt}</span>}
                    <span className="mt-auto inline-flex items-center gap-1 pt-3 text-xs font-black uppercase tracking-[0.12em] text-primary">
                      Read guide <ArrowRight className="size-3.5" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
