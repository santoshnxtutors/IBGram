import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Check, Minus } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { toCard } from "@/components/resources/Booklet";
import { Catalogue } from "@/components/resources/Catalogue";
import { MarkerDemo } from "@/components/resources/MarkerDemo";
import { ResourceFaq } from "@/components/resources/Faq";
import { listCatalogue } from "@/lib/resources/catalogue";
import type { PriceView } from "@/lib/resources/money";
import { offeredPricesFor, payableCurrencies } from "@/lib/resources/pricing";
import { renderRich } from "@/lib/resources/rich";
import { standsAlone } from "@/lib/resources/types";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { absoluteUrl } from "@/lib/seo/slug-utils";

/**
 * https://www.ibgram.com/resources/ — the Resources hub.
 *
 * One page that has to do three jobs: rank for the practice-material searches
 * students and parents make worldwide, show the whole shelf, and let a visitor
 * feel the product before paying (the live marker in the hero marks the
 * homepage's public example exactly the way paid questions are marked).
 *
 * Everything paid stays off this page: it reads the catalogue (titles,
 * outlines, counts, prices), never a question. Rebuilt hourly; admin edits
 * revalidate it at once through the `resources` tag.
 */

export const revalidate = 3600;

const PATH = "/resources/";
const URL = absoluteUrl(PATH);
const OG = absoluteUrl("/images/ib-gram-city-og.png");
const TITLE = "IB & IGCSE Resources: Mock Exams, Practice Papers";
const DESCRIPTION =
  "Auto-marked IB and IGCSE mock papers, practice tests, MYP question banks, an IB Maths IA toolkit and a revision planner. Priced in your currency.";

export const metadata: Metadata = {
  title: resolvePageTitle(TITLE),
  description: resolveMetaDescription(DESCRIPTION),
  keywords: [
    "IB resources",
    "IB practice papers",
    "IB mock exams",
    "IB maths practice questions",
    "IB question bank",
    "IB maths AA SL paper 1 practice",
    "IGCSE practice papers",
    "IGCSE maths 0580 paper 2 practice",
    "IGCSE mock exams",
    "MYP maths practice questions",
    "MYP eAssessment practice",
    "IB maths IA guide",
    "IB revision timetable",
    "auto-marked practice tests",
    "online mock exams for IB and IGCSE",
  ],
  alternates: { canonical: URL },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    url: URL,
    siteName: "IB Gram",
    title: "IB and IGCSE practice papers that mark themselves",
    description: DESCRIPTION,
    images: [{ url: OG, alt: "IBGram Resources" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "IB and IGCSE practice papers that mark themselves",
    description: DESCRIPTION,
    images: [OG],
  },
};

const FAQS: { q: string; a: string }[] = [
  {
    q: "Are these IB or IGCSE past papers?",
    a: "No. Every paper and question here is original, written by IBGram tutors in the style of the real exam: the same structure, timing, command terms and mark allocations. Past papers are sold or published by the IB and Cambridge themselves; use them too. Original mocks matter because you have not seen them before, so your score tells you something.",
  },
  {
    q: "How does the auto-marking work?",
    a: "You type final answers the way you would write them: “x = 5 or x = −8”, fractions, surds, π, units. The server compares them with the answer key and awards the marks. For working, “show that” and explain questions you see the mark scheme line by line and tick the lines you earned, the way a teacher marks. When a final answer is wrong you can still claim the method marks you earned.",
  },
  {
    q: "Which currencies can I pay in?",
    a: "Prices are set in US dollars, and you can pay in Indian rupees, UAE dirhams, Saudi and Qatari riyals, pounds, euros, Singapore, Hong Kong, Australian and Canadian dollars, Malaysian ringgit and many more. Pick yours from the list on any resource: the dollar price is converted at the day’s stored rate and rounded, and the figure you see is exactly what you are charged.",
  },
  {
    q: "Is it a subscription?",
    a: "No. Each resource is a one-time payment for a fixed access period, 12 months or 2 years as shown on the resource, and nothing renews automatically. The all-access pass is also a single payment: every resource on the shelf for 12 months, including new ones added during that time.",
  },
  {
    q: "How quickly do I get access after paying?",
    a: "Immediately. When Razorpay confirms the payment you are taken straight into the resource, and it stays in My Resources on your IBGram account. If you close the window mid-payment, it unlocks automatically as soon as the payment is confirmed.",
  },
  {
    q: "Do I need an account?",
    a: "Yes, a free IBGram student or parent account, so your attempts, best marks and progress are saved and you can pick up on any device. You can create one in a minute when you press Buy, and you come straight back to the page you were on.",
  },
  {
    q: "Does the MYP bank give me an official MYP grade?",
    a: "No one can, except the IB. The question bank shows a level for each of criteria A to D, aligned to the MYP bands (1–2, 3–4, 5–6, 7–8), worked out from the marks you earn on that criterion’s question parts. It tells you which criterion to practise next, not a final grade.",
  },
  {
    q: "Can I use these on my phone?",
    a: "Yes. Every screen works on phones and tablets: the timer, the answer boxes (with a number keypad), the solutions and the results. Your attempts sync to your account, so you can start a paper on a laptop and review it on your phone.",
  },
  {
    q: "What if I get stuck on a question?",
    a: "Every resource sits next to the IBGram tutor marketplace. Book a session with an IB or IGCSE tutor for the exact topic you lost marks on; the results screen shows your weakest topic or criterion so you know what to ask for.",
  },
  {
    q: "Which subjects are covered?",
    a: "IB Maths AA SL, IGCSE Maths 0580 Extended and algebra that spans the programmes; full MYP 4 and 5 courses in Extended and Standard Maths, Biology, Chemistry and Physics; plus the IB Maths IA toolkit and a revision planner for every subject. The all-access pass includes everything added during your 12 months.",
  },
];

export default async function ResourcesHubPage() {
  const items = await listCatalogue();
  const shelf = items.filter((item) => item.kind !== "pass");
  const pass = items.find((item) => item.kind === "pass") ?? null;
  const [prices, payable] = await Promise.all([
    offeredPricesFor(items).catch((): Record<string, Record<string, PriceView>> => ({})),
    payableCurrencies().catch(() => ["INR", "USD"]),
  ]);
  const questions = shelf.reduce((sum, item) => sum + item.questionCount, 0);
  const passPrices = pass ? Object.values(prices[pass.slug] ?? {}) : [];

  const shelfItems = shelf.map(toCard);
  // The pass lists what its own page lists (a bundle is courses already listed).
  const passCovers = shelf.filter((item) => item.kind !== "bundle");

  const byProgramme = (test: (p: string) => boolean) => shelf.filter((item) => test(item.programme));
  const programmes = [
    {
      name: "IB Diploma",
      blurb:
        "Mock papers in the exact shape of the real thing: IB Maths AA SL Paper 1 with its 90 minutes, 80 marks and no calculator, Section A short questions and Section B extended ones. Results by topic show whether calculus or trigonometry is costing you the 7.",
      items: byProgramme((p) => p.includes("IB") && !p.includes("MYP")),
      more: { href: "/courses/ib/mathematics/", label: "IB Mathematics tutoring" },
    },
    {
      name: "IB MYP",
      blurb:
        "Practice built on the four MYP criteria, in maths and the sciences. Every question part is tagged A, B, C or D, so after each sitting you see a level per criterion, aligned to the MYP bands, and the rung or angle to practise next. Ideal before the on-screen eAssessment in MYP 5.",
      items: byProgramme((p) => p.includes("MYP")),
      more: { href: "/programmes/myp/", label: "About the MYP" },
    },
    {
      name: "Cambridge IGCSE",
      blurb:
        "Papers by syllabus code. From 2025, IGCSE Mathematics 0580 Paper 2 (Extended) is non-calculator, 2 hours and 100 marks; our half-length mock trains exactly that skill in a focused hour, with Cambridge-style M, A and B marks in the scheme.",
      items: byProgramme((p) => p.includes("IGCSE")),
      more: { href: "/courses/igcse/mathematics/", label: "IGCSE Maths tutoring" },
    },
  ];

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
          { "@type": "ListItem", position: 2, name: "Resources", item: URL },
        ],
      },
      {
        "@type": "CollectionPage",
        name: "IBGram Resources",
        url: URL,
        description: DESCRIPTION,
        isPartOf: { "@type": "WebSite", name: "IB Gram", url: absoluteUrl("/") },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: items.length,
          itemListElement: items.map((item, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: absoluteUrl(`/resources/${item.slug}/`),
            name: item.title,
          })),
        },
      },
      {
        "@type": "FAQPage",
        mainEntity: FAQS.map((faq) => ({ "@type": "Question", name: faq.q, acceptedAnswer: { "@type": "Answer", text: faq.a } })),
      },
    ],
  };

  return (
    <div className="bg-background">
      <JsonLd data={jsonLd} />

      {/* ── Hero ─────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-b border-border bg-card">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,var(--ac-line)_1px,transparent_1px)] bg-[size:calc(100%/12)_100%] opacity-60 [mask-image:linear-gradient(to_bottom,black,transparent_85%)]"
        />
        <div className="no-accent-cycle mk-container relative grid gap-10 py-12 md:py-16 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-14 lg:py-20">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="font-mono text-[11px] font-semibold text-muted-foreground">
              <Link href="/" className="hover:text-primary">
                Home
              </Link>
              <span aria-hidden className="mx-1.5">
                /
              </span>
              <span aria-current="page" className="text-foreground">
                Resources
              </span>
            </nav>
            <p className="mt-5 font-mono text-[12px] font-semibold uppercase tracking-[0.16em] text-primary">
              IBGram Resources · MYP · IB Diploma · IGCSE
            </p>
            <h1 className="mt-3 text-[clamp(2.4rem,1.3rem+4.2vw,4.4rem)] font-extrabold leading-[0.98] tracking-[-0.045em] text-foreground text-balance">
              IB and IGCSE practice papers that mark themselves
            </h1>
            <p className="mt-5 max-w-2xl text-[1.08rem] leading-relaxed text-muted-foreground text-pretty">
              Original mock exams, auto-marked practice tests, MYP question banks, an IB Maths IA toolkit and a revision
              planner, written by the tutors who teach these courses. Type your answers, get marked the moment you
              finish, and see exactly which mark-scheme lines you earned.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              <a
                href="#shelf"
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-secondary px-6 text-[15px] font-extrabold text-secondary-foreground transition-[filter] hover:brightness-105"
              >
                Browse the resources <ArrowRight aria-hidden className="size-4" />
              </a>
              {pass && (
                <Link
                  href={`/resources/${pass.slug}/`}
                  className="inline-flex h-12 items-center justify-center rounded-xl border border-border bg-background px-6 text-[15px] font-bold text-foreground transition-colors hover:border-primary/50"
                >
                  Everything, one pass
                </Link>
              )}
            </div>
            <dl className="no-accent-cycle mt-9 grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-4">
              {[
                [String(shelf.length), "resources"],
                [String(questions), "questions"],
                [`${payable.length}`, "currencies"],
                ["1", "payment, no renewal"],
              ].map(([value, label]) => (
                <div key={label} className="bg-card px-4 py-3">
                  <dt className="sr-only">{label}</dt>
                  <dd className="font-mono text-2xl font-bold tabular-nums tracking-tight text-foreground">{value}</dd>
                  <dd className="text-[12px] font-semibold text-muted-foreground">{label}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div id="try" className="min-w-0 scroll-mt-28 lg:pl-4">
            <MarkerDemo questionHtml={renderRich("Solve $x^2 - 5x + 6 = 0$.")} />
          </div>
        </div>
      </section>

      {/* ── The shelf ────────────────────────────────────────── */}
      <section id="shelf" aria-labelledby="shelf-heading" className="scroll-mt-24 py-14 md:py-20">
        <div className="mk-container">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="font-mono text-[12px] font-semibold uppercase tracking-[0.16em] text-primary">The shelf</p>
              <h2 id="shelf-heading" className="mt-2 text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
                One of each, done properly
              </h2>
            </div>
            <p className="max-w-xl text-[15px] leading-relaxed text-muted-foreground">
              Mock papers, practice tests, question banks, full MYP courses, a toolkit and a planner. Each opens the
              moment you pay and is yours for the period shown on it, or take the lot with the all-access pass.
            </p>
          </div>
          <div className="mt-8">
            {shelfItems.length > 0 ? (
              <Catalogue
                items={shelfItems}
                pass={pass ? toCard(pass) : null}
                passItems={passCovers.map(toCard)}
                passWorth={passCovers.filter(standsAlone).map((item) => item.slug)}
                prices={prices}
              />
            ) : (
              <p className="rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center text-[15px] font-semibold text-muted-foreground">
                The shelf is being restocked. Check back in a few minutes.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────── */}
      <section aria-labelledby="how-heading" className="border-y border-border bg-card py-14 md:py-20">
        <div className="mk-container">
          <h2 id="how-heading" className="max-w-3xl text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
            Sit it. Get marked. Fix the gaps.
          </h2>
          <ol className="no-accent-cycle mt-10 grid gap-px overflow-hidden rounded-2xl border border-border bg-border md:grid-cols-3">
            {[
              {
                n: "01",
                t: "Sit it like the real exam",
                d: "A visible timer, one question at a time or the whole paper, flag-and-return before you submit. Calculator rules on the start screen.",
              },
              {
                n: "02",
                t: "Marked the moment you finish",
                d: "Final answers are marked by the server against the answer key. Working and “show that” parts reveal the scheme line by line: M1, A1, R1. Tick what you earned.",
              },
              {
                n: "03",
                t: "See exactly where marks went",
                d: "Results by topic, or by MYP criterion A–D, with your weakest first. Worked solutions for every part, then sit it again or book a tutor for that one topic.",
              },
            ].map((step) => (
              <li key={step.n} className="bg-card p-6 md:p-8">
                <span className="font-mono text-[2.4rem] font-bold leading-none tracking-[-0.04em] text-primary/25">{step.n}</span>
                <h3 className="mt-4 text-lg font-extrabold tracking-[-0.015em] text-foreground">{step.t}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{step.d}</p>
              </li>
            ))}
          </ol>

          <div className="no-accent-cycle mt-12 grid gap-8 lg:grid-cols-2 lg:items-center">
            <div>
              <h3 className="text-2xl font-extrabold tracking-[-0.02em] text-foreground">What you see when you submit</h3>
              <ul className="mt-5 space-y-3 text-[15px] text-foreground/85">
                {[
                  "Your score, and the same score broken down by topic or criterion",
                  "Your weakest area first, with the questions that cost you the marks",
                  "Every part: your answer, the expected answer, the scheme and a worked solution",
                  "Your best mark on each question kept, so progress is visible over time",
                ].map((line) => (
                  <li key={line} className="flex gap-3">
                    <Check aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <figure className="rounded-[1.25rem] border border-border bg-background p-5 sm:p-6" aria-label="Example results screen">
              <figcaption className="flex items-center justify-between font-mono text-[11px] font-semibold text-muted-foreground">
                <span>Example results · AA SL Paper 1</span>
                <span>illustration</span>
              </figcaption>
              <p className="mt-3 font-mono text-[2.75rem] font-bold leading-none tracking-[-0.04em] text-foreground">
                61<span className="text-xl text-muted-foreground"> / 80</span>
              </p>
              <div className="mt-5 space-y-3">
                {[
                  ["Statistics and probability", 6, 10],
                  ["Trigonometry", 9, 12],
                  ["Calculus", 19, 26],
                  ["Functions", 15, 18],
                  ["Number and algebra", 12, 14],
                ].map(([name, got, max]) => (
                  <div key={name as string}>
                    <div className="flex justify-between text-[13px] font-semibold">
                      <span className="text-foreground">{name}</span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {got}/{max}
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-primary/10">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${((got as number) / (max as number)) * 100}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-5 rounded-xl bg-accent px-3.5 py-2.5 text-[13px] font-semibold text-foreground">
                Weakest: Statistics and probability. Practise it, or book a tutor for that topic.
              </p>
            </figure>
          </div>
        </div>
      </section>

      {/* ── By programme ─────────────────────────────────────── */}
      <section aria-labelledby="programmes-heading" className="py-14 md:py-20">
        <div className="mk-container">
          <h2 id="programmes-heading" className="max-w-3xl text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
            Practice for the exam you are actually sitting
          </h2>
          <div className="no-accent-cycle mt-10 grid gap-4 lg:grid-cols-3">
            {programmes.map((group) => (
              <article key={group.name} className="flex flex-col rounded-[1.25rem] border border-border bg-card p-6">
                <h3 className="text-xl font-extrabold tracking-[-0.02em] text-foreground">{group.name}</h3>
                <p className="mb-6 mt-3 text-[15px] leading-relaxed text-muted-foreground">{group.blurb}</p>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border pt-4">
                  <a href="#shelf" className="inline-flex items-center gap-1.5 text-[14px] font-bold text-foreground hover:underline">
                    {group.items.length} {group.items.length === 1 ? "resource" : "resources"} on the shelf
                    <ArrowRight aria-hidden className="size-4" />
                  </a>
                  <Link href={group.more.href} className="text-[13px] font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground">
                    {group.more.label}
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ── Compared with free PDFs ──────────────────────────── */}
      <section aria-labelledby="compare-heading" className="border-y border-border bg-card py-14 md:py-20">
        <div className="no-accent-cycle mk-container grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:items-start">
          <div>
            <h2 id="compare-heading" className="text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
              Why not just download free PDFs?
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
              Do that too: free papers are worth doing. What a PDF cannot do is mark you, show where the marks went, or
              keep your best score. That is what you are paying for here.
            </p>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full min-w-[34rem] text-left text-[14px]">
              <thead className="bg-background font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    What you get
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-primary">
                    IBGram Resources
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    A free PDF
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {[
                  ["Your final answers marked", true, false],
                  ["Mark scheme you tick line by line", true, "Sometimes"],
                  ["Worked solution for every part", true, "Sometimes"],
                  ["Results by topic or MYP criterion", true, false],
                  ["Timer and exam conditions on screen", true, false],
                  ["Best marks saved across attempts", true, false],
                  ["A real tutor one click away", true, false],
                ].map(([label, ours, theirs]) => (
                  <tr key={label as string}>
                    <th scope="row" className="px-4 py-3 font-semibold text-foreground">
                      {label}
                    </th>
                    {[ours, theirs].map((value, i) => (
                      <td key={i} className="px-4 py-3">
                        {value === true ? (
                          <span className="inline-flex items-center gap-1.5 font-bold text-primary">
                            <Check aria-hidden className="size-4" /> Yes
                          </span>
                        ) : value === false ? (
                          <span className="inline-flex items-center gap-1.5 font-semibold text-muted-foreground">
                            <Minus aria-hidden className="size-4" /> No
                          </span>
                        ) : (
                          <span className="font-semibold text-muted-foreground">{value as string}</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* ── Global pricing ───────────────────────────────────── */}
      <section aria-labelledby="global-heading" className="py-14 md:py-20">
        <div className="no-accent-cycle mk-container grid gap-8 lg:grid-cols-2 lg:items-center">
          <div>
            <h2 id="global-heading" className="text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
              Priced in your currency, wherever you study
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
              IB and IGCSE students sit the same papers in Mumbai, Dubai, Riyadh, Singapore, Hong Kong, London and
              New York. Prices are set in US dollars; pay in dollars, or pick your own currency (rupees with UPI) and the
              price is converted at the day&rsquo;s rate, rounded, and the figure you see is the figure you are charged.
            </p>
          </div>
          {passPrices.length > 0 && pass && (
            <div className="rounded-[1.25rem] border border-border bg-card p-5 sm:p-6">
              <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                The all-access pass, today
              </p>
              <ul className="no-accent-cycle mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {passPrices.slice(0, 9).map((price) => (
                  <li key={price.currency} className="rounded-xl border border-border bg-background px-3 py-2.5">
                    <span className="block font-mono text-[11px] font-semibold text-muted-foreground">{price.currency}</span>
                    <span className="block text-lg font-extrabold tabular-nums tracking-[-0.02em] text-foreground">{price.label}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[12px] font-medium text-muted-foreground">
                And {Math.max(0, payable.length - passPrices.length)} more currencies at checkout.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* ── Guide (long-form) ────────────────────────────────── */}
      <section aria-labelledby="guide-heading" className="border-t border-border bg-card py-14 md:py-20">
        <div className="mk-container">
          <div className="mx-auto max-w-3xl">
            <h2 id="guide-heading" className="text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground">
              How to practise for IB and IGCSE exams, briefly
            </h2>
            <div className="mt-8 space-y-9 text-[16px] leading-[1.75] text-foreground/85">
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">Practice papers beat rereading</h3>
                <p className="mt-2">
                  The single most reliable revision habit is answering exam-style questions under exam conditions and then
                  checking every mark you dropped. Rereading notes feels productive; retrieving the method from memory, on
                  a timer, is what moves a grade. Start each week with a short practice test, finish it with a full mock,
                  and spend the time in between on the topics your results pointed at.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">IB Maths AA SL Paper 1 practice</h3>
                <p className="mt-2">
                  Paper 1 is the non-calculator paper: 90 minutes, 80 marks, a Section A of short questions and a Section B
                  of longer ones that build through a chain of parts. The marks you lose are usually algebra slips under
                  time pressure and “hence” parts you never reach. Sit a{" "}
                  <Link href="/resources/ib-maths-aa-sl-mock-paper-1/" className="font-bold text-primary underline-offset-4 hover:underline">
                    full Paper 1 mock
                  </Link>{" "}
                  against the clock, then redo only the parts you dropped, without looking at the solution first.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">IGCSE Maths 0580 Paper 2, now without a calculator</h3>
                <p className="mt-2">
                  For the 2025–2027 syllabus, Cambridge made Paper 2 (Extended) a non-calculator paper of 2 hours and 100
                  marks. Fractions, surds, standard form and exact trigonometry by hand are now worth practising
                  separately. The{" "}
                  <Link href="/resources/igcse-maths-0580-paper-2-mock/" className="font-bold text-primary underline-offset-4 hover:underline">
                    half-length Paper 2 mock
                  </Link>{" "}
                  is an hour of exactly that, marked with Cambridge-style M, A and B marks.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">MYP mathematics: practise by criterion</h3>
                <p className="mt-2">
                  MYP maths is assessed against four criteria: knowing and understanding (A), investigating patterns (B),
                  communicating (C) and applying mathematics in real-life contexts (D), each out of 8. Most students
                  practise only A. The{" "}
                  <Link href="/resources/myp-maths-quadratics-question-bank/" className="font-bold text-primary underline-offset-4 hover:underline">
                    quadratics question bank
                  </Link>{" "}
                  tags every part with its criterion, climbs a five-rung ladder from one criterion to all four, and
                  approaches each idea from six angles, so a weak criterion shows up before the eAssessment does.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">The IB Maths IA, criterion by criterion</h3>
                <p className="mt-2">
                  The mathematical exploration is worth 20% of the final grade in both AA and AI, marked out of 20 against
                  five criteria: presentation, mathematical communication, personal engagement, reflection and use of
                  mathematics. Most lost marks trace back to a research question that is too broad or too thin. The{" "}
                  <Link href="/resources/ib-maths-ia-toolkit/" className="font-bold text-primary underline-offset-4 hover:underline">
                    IA toolkit
                  </Link>{" "}
                  explains each criterion in plain English, checks your research question and gives you a checklist to
                  submit against. It does not write the IA for you, and nothing should.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">A revision timetable that survives contact</h3>
                <p className="mt-2">
                  Plans fail when they are too detailed to keep. Work backwards from your first exam: close the gaps first,
                  then exam-style practice, then timed mocks, then a light final review. The{" "}
                  <Link href="/resources/ib-igcse-revision-planner/" className="font-bold text-primary underline-offset-4 hover:underline">
                    revision planner
                  </Link>{" "}
                  builds exactly that week by week from your exam date, subjects and hours, and lets you tick it off.
                </p>
              </div>
              <div>
                <h3 className="text-xl font-extrabold tracking-[-0.015em] text-foreground">When practice is not enough</h3>
                <p className="mt-2">
                  If the same topic keeps costing marks after two attempts, that is the point to get help rather than
                  another paper. IBGram&rsquo;s{" "}
                  <Link href="/tutors/" className="font-bold text-primary underline-offset-4 hover:underline">
                    IB and IGCSE tutors
                  </Link>{" "}
                  teach these exact courses online, in every time zone, and a single session on one topic is often all it
                  takes.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────── */}
      <section aria-labelledby="faq-heading" className="py-14 md:py-20">
        <div className="mk-container">
          <ResourceFaq
            id="faq-heading"
            title="Questions students and parents ask"
            lead="How the marking works, what you pay and how long access lasts. Anything else, ask us: a person answers."
            faqs={FAQS}
            tryHref="#try"
          />
        </div>
      </section>

      {/* ── Pass band ────────────────────────────────────────── */}
      {pass && (
        <section aria-labelledby="pass-heading" className="bg-foreground py-14 text-background md:py-16">
          <div className="mk-container flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
            <div className="max-w-2xl">
              <p className="font-mono text-[12px] font-semibold uppercase tracking-[0.16em] text-background/60">All-access pass</p>
              <h2 id="pass-heading" className="mt-2 text-[clamp(1.7rem,1.1rem+1.8vw,2.5rem)] font-extrabold leading-[1.08] tracking-[-0.03em]">
                Every resource on the shelf, and every new one, for 12 months
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-background/75">{pass.summary}</p>
            </div>
            <Link
              href={`/resources/${pass.slug}/`}
              className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-secondary px-6 text-[15px] font-extrabold text-secondary-foreground transition-[filter] hover:brightness-105"
            >
              See the pass <ArrowRight aria-hidden className="size-4" />
            </Link>
          </div>
        </section>
      )}

      <p className="mk-container py-8 text-center text-[12px] font-medium text-muted-foreground">
        IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization, Cambridge International
        or Pearson Edexcel. All questions are original.
      </p>
    </div>
  );
}
