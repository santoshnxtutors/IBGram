import { ResourcesGrid } from "@/components/home/ResourcesGrid";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { blogPath } from "@/lib/cms/blog-path";
import { absoluteUrl } from "@/lib/seo/slug-utils";

type HubPost = { slug: string; country: string | null; title: string; excerpt: string | null; tags: string[] };

export type GuideGroup = { label: string; posts: HubPost[]; more?: { href: string; label: string } };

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

export const COUNTRY_NAMES: Record<string, string> = {
  uae: "UAE",
  "saudi-arabia": "Saudi Arabia",
  gurgaon: "Gurgaon",
  "delhi-ncr": "Delhi NCR",
};

export function countryName(country: string): string {
  return COUNTRY_NAMES[country] ?? country.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const anchor = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** The guide-hub layout shared by /blog/ and /blog/<country>/: title, section pills, then one card grid per section. */
export function GuideHub({ title, intro, back, groups }: { title: string; intro: ReactNode; back?: { href: string; label: string }; groups: GuideGroup[] }) {
  return (
    <div className="container mx-auto max-w-6xl px-4 pt-8 md:px-6 md:pt-10">
      {back && (
        <Link href={back.href} className="mb-8 inline-flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-primary">
          <ArrowLeft className="size-4" /> {back.label}
        </Link>
      )}
      <h1 className="text-3xl font-black leading-[1.1] tracking-tight sm:text-4xl md:text-5xl">{title}</h1>
      <p className="mt-5 max-w-3xl text-lg font-medium leading-relaxed text-muted-foreground">{intro}</p>
      <nav aria-label="Sections" className="mt-8 flex flex-wrap gap-2">
        {groups.map(({ label, posts }) => (
          <a
            key={label}
            href={`#${anchor(label)}`}
            className="rounded-full border border-border/60 px-3 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary/40 hover:text-primary"
          >
            {label} ({posts.length})
          </a>
        ))}
      </nav>
      <div className="mx-[calc(50%-50vw)] mt-8">
        <ResourcesGrid uniform />
      </div>
      {groups.map(({ label, posts, more }) => (
        <section key={label} id={anchor(label)} className="mt-14 scroll-mt-24">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-2xl font-black tracking-tight md:text-3xl">{label}</h2>
            {more && (
              <Link href={more.href} className="inline-flex items-center gap-1 text-sm font-black text-primary hover:text-primary/80">
                {more.label} <ArrowRight className="size-4" />
              </Link>
            )}
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {posts.map((p) => (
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
  );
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
      <GuideHub
        back={{ href: "/blog/", label: "All articles" }}
        title={`IB and IGCSE guides for ${name} families`}
        intro={`${posts.length} in-depth guides on subjects, coursework, exams, schools, university applications and study routines, written for students and parents in the ${name}. Tutoring for ${name} families is one-to-one and online.`}
        groups={[...groups].map(([label, list]) => ({ label, posts: list }))}
      />
    </div>
  );
}
