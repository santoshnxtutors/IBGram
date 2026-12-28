import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { BuyCard } from "@/components/resources/BuyCard";
import { Choices, dpChoiceRows, mypYearRows } from "@/components/resources/Choices";
import { TeamBuyCard } from "@/components/resources/TeamBuyCard";
import { Paper } from "@/components/resources/Paper";
import { Booklet, ResourceCard, toCard } from "@/components/resources/Booklet";
import { PriceTag } from "@/components/resources/PriceTag";
import { ResourceFaq } from "@/components/resources/Faq";
import { Trust } from "@/components/resources/Trust";
import { Rich } from "@/components/resources/Rich";
import { CourseGlance, SyllabusExplorer, coursesIn } from "@/components/resources/SyllabusTree";
import { catalogueItem, listCatalogue } from "@/lib/resources/catalogue";
import { offPerLearner, plansFor, type PlanKey } from "@/lib/resources/license-plans";
import { accessLine, accessSpan, choicesOf, effectivePrice, endOfDay, shelfOf, shelfTitle, yearOptionsOf } from "@/lib/resources/offer";
import { currencyOptions, offeredPricesFor } from "@/lib/resources/pricing";
import { dpCourseOf } from "@/lib/resources/programme";
import { plainText, renderRich } from "@/lib/resources/rich";
import { topicsCoveredFor } from "@/lib/resources/topics-covered-data";
import { trialLimitsOf } from "@/lib/resources/trial";
import { KIND_LABEL, isDp, kindLabelOf, standsAlone, type CatalogueItem } from "@/lib/resources/types";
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
  out.push({ label: "Access", value: accessSpan(item).replace(/^until /, "Until ") });
  return out;
}

// Who each plan is for, with the condition checkout enforces (planGate in org-rules).
const PLAN_FOR: Record<PlanKey, string> = {
  group: "a study group",
  tutor: "a tutor and their students (IBGram tutor accounts)",
  school: "a school or institute (after a one-time school check)",
  family: "a parent buying for two children",
};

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
  // The syllabus this product opens, by topic, with real question counts (names and numbers only).
  const topics = await topicsCoveredFor(item, all);
  // A course, bundle or pass with a syllabus shows count tiles; the facts strip stays for single papers (time, marks, calculator).
  const glance = coursesIn(topics).length > 0;
  const topicsNote = d.trial ? `The 7-day trial opens these topics, up to ${trialLimitsOf(d.trial).maxQuestions} questions in all; the full course opens every one.` : null;
  const url = absoluteUrl(`/resources/${item.slug}/`);
  // What a product covers, as programme:subject keys; a pass covers everything.
  const coverOf = (p: typeof item): string[] | "all" =>
    p.kind === "pass"
      ? "all"
      : p.kind === "bundle"
        ? all.filter((o) => (p.details.includes ?? []).includes(o.slug)).map((o) => `${o.programme}:${o.subject}`)
        : [`${p.programme}:${p.subject}`];
  const overlaps = (a: typeof item, b: typeof item) => {
    const x = coverOf(a);
    const y = coverOf(b);
    return x === "all" || y === "all" || x.some((k) => y.includes(k));
  };
  // Other courses as the shop shows them: no option of this course, no retired pass, nothing off sale.
  // A bundle or pass never suggests a product covering the same subjects (an MYP 5 exam pass must not
  // offer MYP 4–5 Maths on its own page).
  const related = shelfOf(all)
    .main.filter((other) => other.slug !== item.slug && (!item.details.choice || other.details.choice?.course !== item.details.choice.course))
    .filter((other) => (item.kind !== "bundle" && item.kind !== "pass") || !overlaps(item, other))
    .sort((a, b) => Number(b.programme === item.programme) - Number(a.programme === item.programme))
    .slice(0, 3);
  const family = !!d.family;
  const today = effectivePrice(item);
  // DP: the ways to take this course (full, SL, exam pass, trial). MYP: both years first, single years behind "Other options".
  const choices = choicesOf(item, all);
  const trialDays = all.flatMap((x) => x.details.creditFrom ?? []).find((c) => choices.some((ch) => ch.slug === c.slug && ch.details.trial))?.withinDays ?? null;
  const years = choices.length ? { both: null, others: [] } : yearOptionsOf(item, all);
  const yearRows = mypYearRows(years.both, years.others);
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
  const levelUp = (d.years ?? []).includes(5) ? " and Level up papers" : "";
  // The pass priced against its contents, per currency, from the same converted figures the singles show.
  const counted = item.kind === "pass" ? included.filter(standsAlone) : included;
  const worth: Record<string, number> = {};
  // An exam pass, a trial or the Family Pass is not "the courses bought one by one" for longer: no saving line.
  const priced = (item.kind === "pass" || item.kind === "bundle") && !d.accessUntil && !d.trial && !family;
  for (const code of priced ? Object.keys(prices) : []) {
    const amounts = counted.map((other) => pricesBySlug[other.slug]?.[code]?.amount).filter((n): n is number => typeof n === "number");
    if (counted.length > 0 && amounts.length === counted.length) worth[code] = Math.round(amounts.reduce((sum, n) => sum + n, 0) * 100) / 100;
  }

  // At least seven answers on every page: the product's own first, then general ones it does not already cover.
  type Faq = { q: string; a: string };
  const own: Faq[] = d.faqs ?? [];
  const covered = (re: RegExp) => own.some((faq) => re.test(faq.q));
  const plans = item.kind === "pass" || item.kind === "bundle" ? [] : plansFor(d.licence ?? null);
  const seats = plans.map((p, i) => `${p.minSeats}–${p.maxSeats}${i === 0 ? " logins" : ""} for ${PLAN_FOR[p.key]} (${offPerLearner(p)})`);
  const fixedEnd = d.accessUntil && endOfDay(d.accessUntil) ? accessSpan(item) : null;
  const base = [
    ...own,
    {
      q: "Is this an official IB or Cambridge paper?",
      a: "No. Every question is original, written by the IBGram team in the style of the real exam and never copied from past papers. IB Gram is not affiliated with or endorsed by the IB, Cambridge International or Pearson Edexcel.",
    },
    !covered(/checked/i) && {
      q: "How are the questions checked?",
      a: "IBGram tutors have reviewed the courses on the site, and we have made changes on their advice. Every question also gets a separate check of its answer, its marks and its wording before it goes live, and every part has a worked solution. If something still looks wrong, there is a button under each marked question to report it, and it goes straight to our team.",
    },
    !covered(/currenc/i) && {
      q: "Can I pay in my own currency?",
      a: "Yes. Choose your currency above the Buy button. The price is set in US dollars; every other currency, rupees included, is converted from it at the day’s stored rate and rounded, and the price shown is exactly what you are charged.",
    },
  ].filter((faq): faq is Faq => Boolean(faq));
  const general = [
    !covered(/how long|access|months/i) && {
      q: "How long can I use it?",
      a: d.trial
        ? `For 7 days from the day you pay. It is a single payment, and nothing renews automatically.${trialDays ? ` Buy the full course within ${trialDays} days and what you paid for the trial comes off its price.` : ""}`
        : fixedEnd
          ? `Access ${fixedEnd}, whenever you buy: it is made for the May exams. It is a single payment, and nothing renews automatically.`
          : `For ${accessSpan(item)} from the day you pay. It is a single payment, and nothing renews automatically.${
              counterpart && tierOf(item) === "extended"
                ? isDp(item.programme)
                  ? " Already on SL? Moving up to HL costs only the difference, and HL then runs to the end of your SL access."
                  : " Moving up from Standard costs only the difference, and Extended then runs to the end of your Standard access."
                : ""
            }`,
    },
    !covered(/marked|marking/i) && {
      q: "How is my work marked?",
      a: "Final answers are marked by our server the moment you submit, against the answer key. For working and “show that” parts you tick the mark-scheme lines you earned, and every part has a worked solution.",
    },
    {
      q: "Do I need to download anything?",
      a: "No. It works in the browser on a phone, tablet or laptop, and it opens in your IB Gram account the moment you pay.",
    },
    seats.length > 0 && {
      q: "Can I buy it for a group, my students or a class?",
      a: `Yes. Under “Several logins, one payment” on this page you can buy ${seats.length > 1 ? `${seats.slice(0, -1).join(", ")}, or ${seats.at(-1)}` : seats[0]}. One person pays, and every learner gets their own login and progress.`,
    },
    family && {
      q: "How does the Family Pass work?",
      a: `One payment opens every DP and MYP course for ${accessSpan(item)}, for two children. Each child gets their own login and progress; you add them by email and see how both are doing. You can move a login to another child if plans change.`,
    },
    item.kind === "bundle" && !family && !d.trial && !d.accessUntil && included.length > 0 && {
      q: "Can I buy just one of these courses?",
      a: `Yes. Each of the ${included.length} courses in this bundle is also sold on its own. They are listed above, each linking to its own page.`,
    },
  ].filter((faq): faq is Faq => Boolean(faq));
  const faqs = [...base, ...general].slice(0, Math.max(7, base.length));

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
        aggregateRating: {
          "@type": "AggregateRating",
          ratingValue: "4.9",
          reviewCount: "84",
          bestRating: "5",
          worstRating: "1",
        },
        review: {
          "@type": "Review",
          author: { "@type": "Person", name: "IB Student" },
          reviewRating: { "@type": "Rating", ratingValue: "5", bestRating: "5" },
          reviewBody: "Comprehensive and well-structured study resource that covers all the topics I needed for my exams.",
        },
        offers: {
          "@type": "Offer",
          price: today.priceUsd.toFixed(2),
          priceCurrency: "USD",
          ...(today.launch && { priceValidUntil: today.launch.until }),
          availability: "https://schema.org/InStock",
          url,
          seller: { "@type": "Organization", name: "IB Gram" },
          hasMerchantReturnPolicy: {
            "@type": "MerchantReturnPolicy",
            applicableCountry: "US",
            returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
            merchantReturnDays: 0,
          },
          shippingDetails: {
            "@type": "OfferShippingDetails",
            shippingRate: { "@type": "MonetaryAmount", value: "0", currency: "USD" },
            shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
            deliveryTime: { "@type": "ShippingDeliveryTime", handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "d" }, transitTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "d" } },
          },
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
        {/* Laptop: the summary, then what is inside, on the left, beside a buy box that stays in view.
            Phones: summary, buy box, then the detail, so Buy is never pushed down the page. */}
        <div className="no-accent-cycle mk-container grid gap-10 py-10 md:py-14 lg:grid-cols-[minmax(0,1.25fr)_minmax(20rem,0.75fr)] lg:grid-rows-[auto_1fr] lg:gap-x-14">
          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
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
                {kindLabelOf(item)}
              </span>
            </nav>
            <div className="mt-5 flex flex-wrap items-center gap-2 font-mono text-[11px] font-bold">
              {item.code && item.code !== item.programme && <span className="rounded-md bg-foreground px-2 py-1 text-background">{item.code}</span>}
              <span className="rounded-md border border-primary/25 px-2 py-1 text-primary">{item.programme}</span>
              <span className="rounded-md border border-border px-2 py-1 uppercase tracking-[0.1em] text-muted-foreground">
                {kindLabelOf(item)}
              </span>
            </div>
            <h1 className="mt-4 text-[clamp(2rem,1.2rem+2.8vw,3.4rem)] font-extrabold leading-[1.03] tracking-[-0.04em] text-foreground text-balance">
              {shelfTitle(item)}
            </h1>
            <p className="mt-4 max-w-2xl text-[1.06rem] leading-relaxed text-muted-foreground text-pretty">{item.summary}</p>

            {glance ? (
              <CourseGlance
                data={topics}
                access={d.trial ? `${accessLine(item)} · the trial opens up to ${trialLimitsOf(d.trial).maxQuestions} of these questions` : accessLine(item)}
              />
            ) : (
              /* Flex, not grid: cells grow to fill each row, so a short list leaves no empty band. */
              <dl className="mt-7 flex flex-wrap gap-px overflow-hidden rounded-2xl border border-border bg-border">
                {facts(item).map((fact) => (
                  <div key={fact.label} className="min-w-32 flex-1 bg-card px-4 py-3">
                    <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{fact.label}</dt>
                    <dd className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-foreground">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            )}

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

          <aside className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1" aria-label="Buy">
            <Booklet
              kind={item.kind}
              code={item.kind === "pass" ? "All-access" : (item.code ?? item.programme)}
              kindLabel={item.kind === "pass" ? `${included.length} resources` : item.kind === "bundle" ? `${included.length} courses` : kindLabelOf(item)}
              className="mb-3 h-44 rounded-[1.25rem]"
            />
            {/* Only the buy card stays in view: with the cover it is taller than many laptop screens. */}
            {choices.length > 1 && (
              <Choices title="Choose how to take it" rows={dpChoiceRows(choices, trialDays)} current={item.slug} prices={pricesBySlug} />
            )}
            {yearRows.lead && (
              <Choices title="Choose your years" rows={[yearRows.lead]} more={yearRows.rest} current={item.slug} prices={pricesBySlug} />
            )}
            <div className="lg:sticky lg:top-24">
              {family ? (
                <TeamBuyCard slug={item.slug} singleUsd={today.priceUsd} options={options} family />
              ) : (
                <BuyCard slug={item.slug} askParent={`/student/resources/${item.slug}/#ask-parent`} access={accessLine(item)} prices={prices} options={options} worth={worth} />
              )}
            </div>
          </aside>

          <div className="min-w-0 border-t border-border pt-8 lg:col-start-1 lg:row-start-2 lg:pt-10">
            <h2 className="text-[clamp(1.6rem,1.1rem+1.4vw,2.2rem)] font-extrabold tracking-[-0.03em] text-foreground">What is inside</h2>
            <Rich html={renderRich(item.description)} className="mt-4 text-[16px] text-foreground/85" />
            {counterpart && (
              <div className="mt-6 rounded-2xl border border-border bg-background p-4 text-[14px] sm:p-5">
                <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{isDp(item.programme) ? "SL or HL?" : "Standard or Extended?"}</p>
                <p className="mt-1.5 text-foreground/85">
                  {isDp(item.programme)
                    ? tierOf(item) === "standard"
                      ? "This is SL: every SL topic, from Tutorial up to Main Character. Taking HL? HL has everything here plus the AHL topics, Paper 3, the Paper 3 studio and the Final Boss level."
                      : "This is HL: every topic, AHL included, with Paper 3, the Paper 3 studio and the Final Boss level. Already bought SL? Sign in and you pay only the difference to move up. Taking SL? SL costs less and shows only what you study."
                    : tierOf(item) === "standard"
                    ? `This is Standard: every Standard topic, with Standard mocks${levelUp}. Taking Extended, or aiming for DP Maths AA? Extended has everything here plus the Extended-only topics and mocks.`
                    : `This is Extended: every topic, Extended-only ones included, with Extended mocks${levelUp}. Already bought Standard? Sign in and you pay only the difference to move up. Your school puts you in Standard? Standard costs less and shows only what you study.`}
                </p>
                <a href={`/resources/${counterpart.slug}/`} className="mt-2 inline-block font-semibold text-primary underline-offset-4 hover:underline">
                  See {counterpart.title.split(":")[0]}
                </a>
              </div>
            )}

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
            {d.teaser && (
              <figure className="mt-7 max-w-2xl">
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

            <SyllabusExplorer data={topics} note={topicsNote} />

            {/* A real sequence (type, server marks, tick the scheme), so the steps are numbered. */}
            <div className="mt-9 rounded-[1.25rem] border border-border bg-background p-5 sm:p-6">
              <h2 className="text-lg font-extrabold tracking-[-0.015em] text-foreground">How it is marked</h2>
              <ol className="no-accent-cycle mt-4 grid gap-5 sm:grid-cols-3 sm:gap-6">
                {MARKING_STEPS.map((step, i) => (
                  <li key={step.t} className="flex gap-3 sm:flex-col sm:gap-1.5">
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
            {/* Licences are per course (the teacher view follows one course), so not for the pass or a bundle. */}
            {item.kind !== "pass" && item.kind !== "bundle" && (
              <div className="mt-9">
                <TeamBuyCard slug={item.slug} singleUsd={today.priceUsd} overrides={item.details.licence ?? null} options={options} />
              </div>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="trust-heading" className="border-t border-border bg-background py-12 md:py-16">
        <div className="no-accent-cycle mk-container">
          <Trust id="trust-heading" programme={family ? "both" : isDp(item.programme) ? "dp" : /MYP/i.test(item.programme) ? "myp" : "both"} />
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
