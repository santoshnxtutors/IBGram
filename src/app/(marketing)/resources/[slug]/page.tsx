import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { BuyCard } from "@/components/resources/BuyCard";
import { TeamBuyCard } from "@/components/resources/TeamBuyCard";
import { Paper } from "@/components/resources/Paper";
import { Booklet, ResourceCard, toCard } from "@/components/resources/Booklet";
import { PriceTag } from "@/components/resources/Catalogue";
import { ResourceFaq } from "@/components/resources/Faq";
import { Rich } from "@/components/resources/Rich";
import { catalogueItem, listCatalogue } from "@/lib/resources/catalogue";
import { currencyOptions, offeredPricesFor } from "@/lib/resources/pricing";
import { dpCourseOf } from "@/lib/resources/programme";
import { plainText, renderRich } from "@/lib/resources/rich";
import { KIND_LABEL, accessLabel, isDp, type CatalogueItem } from "@/lib/resources/types";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { absoluteUrl } from "@/lib/seo/slug-utils";

/**
 * https://www.ibgram.com/resources/<slug>/ — one resource's sales page.
 *
 * Public structure only: the outline, the counts, the first question's stem
 * (nothing else of any question), the price in the visitor's currency and the
 * Buy button. Rebuilt hourly and on every admin change.
 */

export const revalidate = 3600;

export async function generateStaticParams() {
  return (await listCatalogue()).map((item) => ({ slug: item.slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const item = await catalogueItem(slug);
  if (!item) return { title: "Resource not found", robots: { index: false, follow: true } };
  const url = absoluteUrl(`/resources/${item.slug}/`);
  const description = resolveMetaDescription(item.metaDescription ?? item.summary);
  const og = absoluteUrl("/images/ib-gram-city-og.png");
  return {
    title: resolvePageTitle(item.seoTitle ?? item.title),
    description,
    keywords: item.details.keywords,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: "website", url, siteName: "IB Gram", title: item.title, description, images: [{ url: og, alt: item.title }] },
    twitter: { card: "summary_large_image", title: item.title, description, images: [og] },
  };
}

function facts(item: CatalogueItem): { label: string; value: string }[] {
  const d = item.details;
  const out: { label: string; value: string }[] = [];
  if (d.minutes) out.push({ label: "Time", value: d.minutes % 60 === 0 ? `${d.minutes / 60} hour${d.minutes > 60 ? "s" : ""}` : d.minutes > 60 ? `${Math.floor(d.minutes / 60)} h ${d.minutes % 60} min` : `${d.minutes} min` });
  if (d.marks) out.push({ label: "Marks", value: String(d.marks) });
  if (item.questionCount) out.push({ label: "Questions", value: String(item.questionCount) });
  if (d.calculator !== undefined) out.push({ label: "Calculator", value: d.calculator ? "Allowed" : "Not allowed" });
  out.push({ label: "Access", value: accessLabel(item.accessDays) });
  return out;
}

const MARKING_STEPS = [
  { t: "Type your answers", d: "Numbers, fractions, surds, π, “x = 2 or x = 3”. Working goes in a box for you to compare later." },
  { t: "The server marks them", d: "Final answers against the answer key, instantly. Nothing about the answers is in the page before you submit." },
  { t: "Tick the scheme, read the solution", d: "For working and “show that” parts, tick the mark-scheme lines you earned. Every part has a worked solution." },
];

export default async function ResourcePage({ params }: Props) {
  const { slug } = await params;
  const item = await catalogueItem(slug);
  if (!item) notFound();

  const all = await listCatalogue();
  const [pricesBySlug, options] = await Promise.all([
    offeredPricesFor(all).catch(() => ({}) as Awaited<ReturnType<typeof offeredPricesFor>>),
    currencyOptions().catch(() => [
      { value: "USD", label: "USD · US Dollar", pinned: true },
      { value: "INR", label: "INR · Indian Rupee", pinned: true },
    ]),
  ]);
  const prices = pricesBySlug[item.slug] ?? {};
  const d = item.details;
  const url = absoluteUrl(`/resources/${item.slug}/`);
  const related = all
    .filter((other) => other.slug !== item.slug)
    .sort((a, b) => Number(b.programme === item.programme) - Number(a.programme === item.programme))
    .slice(0, 3);
  // The pass includes everything, a bundle the courses it lists.
  const included =
    item.kind === "pass"
      ? all.filter((other) => other.kind !== "pass" && other.kind !== "bundle")
      : item.kind === "bundle"
        ? all.filter((other) => (d.includes ?? []).includes(other.slug))
        : [];
  // MYP maths is sold as Standard and Extended for the same years: point each to the other.
  const yearsKey = (y: number[] | undefined) => [...(y ?? [])].sort().join("+");
  const tierOf = (other: typeof item) => (other.details.tier === "standard" ? "standard" : "extended");
  const counterpart =
    item.kind === "suite" && item.subject === "Mathematics"
      ? all.find(
          (other) =>
            other.kind === "suite" &&
            other.subject === "Mathematics" &&
            other.programme === item.programme &&
            tierOf(other) !== tierOf(item) &&
            yearsKey(other.details.years) === yearsKey(d.years) &&
            // DP: AA SL pairs with AA HL, never with AI.
            (!isDp(item.programme) || (dpCourseOf(item) !== null && dpCourseOf(other) === dpCourseOf(item))),
        )
      : undefined;
  // The pass priced against its contents, per currency, from the same converted figures the singles show.
  const worth: Record<string, number> = {};
  for (const code of item.kind === "pass" || item.kind === "bundle" ? Object.keys(prices) : []) {
    const amounts = included.map((other) => pricesBySlug[other.slug]?.[code]?.amount).filter((n): n is number => typeof n === "number");
    if (included.length > 0 && amounts.length === included.length) worth[code] = Math.round(amounts.reduce((sum, n) => sum + n, 0) * 100) / 100;
  }

  const faqs = [
    ...(d.faqs ?? []),
    {
      q: "Is this an official IB or Cambridge paper?",
      a: "No. It is original, written by IBGram tutors in the style of the real exam. IB Gram is not affiliated with or endorsed by the IB, Cambridge International or Pearson Edexcel.",
    },
    {
      q: "Can I pay in my own currency?",
      a: "Yes. Choose your currency above the Buy button. The price is set in US dollars; every other currency, rupees included, is converted from it at the day’s stored rate and rounded, and the price shown is exactly what you are charged.",
    },
  ];

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
          { "@type": "ListItem", position: 2, name: "Resources", item: absoluteUrl("/resources/") },
          { "@type": "ListItem", position: 3, name: item.title, item: url },
        ],
      },
      {
        "@type": "Product",
        name: item.title,
        description: plainText(item.summary),
        image: absoluteUrl("/images/ib-gram-city-og.png"),
        url,
        sku: item.slug,
        category: `${KIND_LABEL[item.kind]} · ${item.programme}`,
        brand: { "@type": "Brand", name: "IB Gram" },
        audience: { "@type": "EducationalAudience", educationalRole: "student" },
        offers: {
          "@type": "Offer",
          price: item.priceUsd.toFixed(2),
          priceCurrency: "USD",
          availability: "https://schema.org/InStock",
          url,
          seller: { "@type": "Organization", name: "IB Gram" },
        },
      },
      {
        "@type": "FAQPage",
        mainEntity: faqs.map((faq) => ({ "@type": "Question", name: faq.q, acceptedAnswer: { "@type": "Answer", text: faq.a } })),
      },
    ],
  };

  return (
    <div className="bg-background">
      <JsonLd data={jsonLd} />

      <section className="border-b border-border bg-card">
        <div className="no-accent-cycle mk-container grid gap-10 py-10 md:py-14 lg:grid-cols-[minmax(0,1.25fr)_minmax(20rem,0.75fr)] lg:gap-14">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="font-mono text-[11px] font-semibold text-muted-foreground">
              <Link href="/" className="hover:text-primary">
                Home
              </Link>
              <span aria-hidden className="mx-1.5">/</span>
              <Link href="/resources/" className="hover:text-primary">
                Resources
              </Link>
              <span aria-hidden className="mx-1.5">/</span>
              <span aria-current="page" className="text-foreground">
                {KIND_LABEL[item.kind]}
              </span>
            </nav>
            <div className="mt-5 flex flex-wrap items-center gap-2 font-mono text-[11px] font-bold">
              {item.code && item.code !== item.programme && <span className="rounded-md bg-foreground px-2 py-1 text-background">{item.code}</span>}
              <span className="rounded-md border border-primary/25 px-2 py-1 text-primary">{item.programme}</span>
              <span className="rounded-md border border-border px-2 py-1 uppercase tracking-[0.1em] text-muted-foreground">
                {KIND_LABEL[item.kind]}
              </span>
            </div>
            <h1 className="mt-4 text-[clamp(2rem,1.2rem+2.8vw,3.4rem)] font-extrabold leading-[1.03] tracking-[-0.04em] text-foreground text-balance">
              {item.title}
            </h1>
            <p className="mt-4 max-w-2xl text-[1.06rem] leading-relaxed text-muted-foreground text-pretty">{item.summary}</p>

            {/* Flex, not grid: cells grow to fill each row, so a short list leaves no empty band. */}
            <dl className="mt-7 flex flex-wrap gap-px overflow-hidden rounded-2xl border border-border bg-border">
              {facts(item).map((fact) => (
                <div key={fact.label} className="min-w-32 flex-1 bg-card px-4 py-3">
                  <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{fact.label}</dt>
                  <dd className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-foreground">{fact.value}</dd>
                </div>
              ))}
            </dl>

            {d.highlights && d.highlights.length > 0 && (
              <ul className="no-accent-cycle mt-7 grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                {d.highlights.map((line) => (
                  <li key={line} className="flex gap-2.5 text-[15px] text-foreground/85">
                    <Check aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
                    {line}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start" aria-label="Buy">
            <Booklet
              kind={item.kind}
              code={item.kind === "pass" ? "All-access" : (item.code ?? item.programme)}
              kindLabel={item.kind === "pass" ? `${included.length} resources` : item.kind === "bundle" ? `${included.length} courses` : (KIND_LABEL[item.kind] ?? item.kind)}
              className="mb-3 h-44 rounded-[1.25rem]"
            />
            <BuyCard slug={item.slug} askParent={`/student/resources/${item.slug}/#ask-parent`} accessDays={item.accessDays} prices={prices} options={options} worth={worth} />
            {counterpart && (
              <div className="mt-4 rounded-2xl border border-border bg-card p-4 text-[14px]">
                <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{isDp(item.programme) ? "SL or HL?" : "Standard or Extended?"}</p>
                <p className="mt-1.5 text-foreground/85">
                  {isDp(item.programme)
                    ? tierOf(item) === "standard"
                      ? "This is SL: every SL topic, with SL mocks and Level Up papers. Taking HL? HL has everything here plus the AHL topics, Paper 3 and the Paper 3 studio, the Final Boss level and the HL mocks."
                      : "This is HL: every topic, AHL included, with Paper 3, the Paper 3 studio and the HL mocks. Already bought SL? Sign in and you pay only the difference to move up. Taking SL? SL costs less and shows only what you study."
                    : tierOf(item) === "standard"
                    ? "This is Standard: every Standard topic, with Standard mocks and Level up papers. Taking Extended, or aiming for DP Maths AA? Extended has everything here plus the Extended-only topics and mocks."
                    : "This is Extended: every topic, Extended-only ones included, with Extended mocks and Level up papers. Already bought Standard? Sign in and you pay only the difference to move up. Your school puts you in Standard? Standard costs less and shows only what you study."}
                </p>
                <a href={`/resources/${counterpart.slug}/`} className="mt-2 inline-block font-semibold text-primary underline-offset-4 hover:underline">
                  See {counterpart.title.split(":")[0]}
                </a>
              </div>
            )}
            {/* Licences are per course (the teacher view follows one course), so not for the pass or a bundle. */}
            {item.kind !== "pass" && item.kind !== "bundle" && (
              <div className="mt-4">
                <TeamBuyCard slug={item.slug} singleUsd={item.priceUsd} overrides={item.details.licence ?? null} options={options} />
              </div>
            )}
          </aside>
        </div>
      </section>

      <section className="py-12 md:py-16">
        <div className="no-accent-cycle mk-container grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <div className="min-w-0">
            <h2 className="text-[clamp(1.6rem,1.1rem+1.4vw,2.2rem)] font-extrabold tracking-[-0.03em] text-foreground">What is inside</h2>
            <Rich html={renderRich(item.description)} className="mt-4 text-[16px] text-foreground/85" />

            {d.sections && d.sections.length > 0 && (
              <div className="mt-7 overflow-hidden rounded-2xl border border-border bg-card">
                <table className="w-full text-left text-[14px]">
                  <thead className="bg-background font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-semibold">Part</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Questions</th>
                      <th scope="col" className="hidden px-4 py-3 font-semibold sm:table-cell">Marks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {d.sections.map((section) => (
                      <tr key={section.name}>
                        <th scope="row" className="px-4 py-3 align-top">
                          <span className="font-bold text-foreground">{section.name}</span>
                          {section.note && <span className="mt-0.5 block text-[13px] font-medium text-muted-foreground">{section.note}</span>}
                        </th>
                        <td className="px-4 py-3 align-top font-mono font-bold tabular-nums">{section.questions ?? "—"}</td>
                        <td className="hidden px-4 py-3 align-top font-mono font-bold tabular-nums sm:table-cell">{section.marks ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {d.outline && d.outline.length > 0 && (
              <>
                <h3 className="mt-9 text-lg font-extrabold tracking-[-0.015em] text-foreground">
                  {item.kind === "pass" || item.kind === "bundle" ? "What it includes" : "Covered"}
                </h3>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {d.outline.map((line) => (
                    <li key={line} className="rounded-lg border border-border bg-card px-3 py-1.5 text-[13px] font-semibold text-foreground/85">
                      {line}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {included.length > 0 && (
              <ul className="mt-6 divide-y divide-border rounded-2xl border border-border bg-card">
                {included.map((other) => (
                  <li key={other.slug}>
                    <Link href={`/resources/${other.slug}/`} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-background">
                      <span className="min-w-0">
                        <span className="block text-[14px] font-bold text-foreground">{other.title}</span>
                        <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                          {other.programme} · {KIND_LABEL[other.kind]}
                        </span>
                      </span>
                      <ArrowRight aria-hidden className="size-4 shrink-0 text-primary" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="min-w-0">
            {d.teaser && (
              <figure>
                <Paper title={item.title.split(":")[0]} subtitle={`${KIND_LABEL[item.kind]}${item.code ? ` · ${item.code}` : ""} · Preview`}>
                  <figcaption className="mb-3 flex items-center justify-between gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5d6b85]">
                    <span>Question 1</span>
                    <span>The rest unlocks when you buy</span>
                  </figcaption>
                  <div className="flex gap-3">
                    <span className="font-mono text-sm font-bold text-[#1c47a8]">1.</span>
                    <Rich html={renderRich(d.teaser)} className="min-w-0 text-[15px] text-[#0b1530]" />
                  </div>
                  <div aria-hidden className="rs-ruled mt-5 h-28" />
                </Paper>
              </figure>
            )}
            <div className={`${d.teaser ? "mt-6" : ""} rounded-[1.25rem] border border-border bg-card p-5`}>
              <h2 className="text-lg font-extrabold tracking-[-0.015em] text-foreground">How it is marked</h2>
              <ol className="mt-4 space-y-4">
                {MARKING_STEPS.map((step, i) => (
                  <li key={step.t} className="flex gap-3">
                    <span className="font-mono text-sm font-bold text-primary">{String(i + 1).padStart(2, "0")}</span>
                    <span>
                      <span className="block text-[14px] font-bold text-foreground">{step.t}</span>
                      <span className="mt-0.5 block text-[13px] leading-relaxed text-muted-foreground">{step.d}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            {d.audience && (
              <p className="mt-6 rounded-2xl bg-accent px-5 py-4 text-[14px] font-semibold leading-relaxed text-foreground">
                <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-primary">Made for</span>
                <br />
                {d.audience}
              </p>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="faq-heading" className="border-y border-border bg-background py-12 md:py-16">
        <div className="mk-container">
          <ResourceFaq
            id="faq-heading"
            title="Questions before you buy"
            lead="What you get, how long you keep it and how you pay. Anything else, ask us: a person answers."
            faqs={faqs}
          />
        </div>
      </section>

      {related.length > 0 && (
        <section className="py-12 md:py-16">
          <div className="mk-container">
            <div className="flex items-end justify-between gap-4">
              <h2 className="text-[clamp(1.6rem,1.1rem+1.4vw,2.2rem)] font-extrabold tracking-[-0.03em] text-foreground">Pairs well with</h2>
              <Link href="/resources/" className="text-[14px] font-bold text-primary hover:underline">
                All resources
              </Link>
            </div>
            <ul className="no-accent-cycle mt-6 grid gap-4 md:grid-cols-3">
              {related.map((other) => (
                <li key={other.slug} className="min-w-0">
                  <ResourceCard
                    item={toCard(other)}
                    price={<PriceTag prices={pricesBySlug[other.slug] ?? {}} className="text-xl font-extrabold tabular-nums tracking-[-0.02em] text-foreground" />}
                  />
                </li>
              ))}
            </ul>
            <p className="mt-10 rounded-2xl border border-border bg-card px-5 py-4 text-[14px] font-medium text-muted-foreground">
              Stuck on a topic after two attempts?{" "}
              <Link href="/tutors/" className="font-bold text-primary hover:underline">
                Book an IB or IGCSE tutor
              </Link>{" "}
              for that one topic: they teach these exact courses online, in every time zone.
            </p>
          </div>
        </section>
      )}

      <p className="mk-container pb-10 text-center text-[12px] font-medium text-muted-foreground">
        IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization, Cambridge International
        or Pearson Edexcel. All questions are original.
      </p>
    </div>
  );
}
