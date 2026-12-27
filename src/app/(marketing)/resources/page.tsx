import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Check, ChevronDown, Minus } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { MarkerDemo } from "@/components/resources/MarkerDemo";
import { ResourceFaq } from "@/components/resources/Faq";
import { PriceTag } from "@/components/resources/PriceTag";
import { Storefront } from "@/components/resources/Storefront";
import { Trust } from "@/components/resources/Trust";
import { courseCounts, listCatalogue } from "@/lib/resources/catalogue";
import type { PriceView } from "@/lib/resources/money";
import { accessLine, onSale, shelfOf } from "@/lib/resources/offer";
import { offeredPricesFor, payableCurrencies } from "@/lib/resources/pricing";
import { renderRich } from "@/lib/resources/rich";
import { dpCourses, mypOffers } from "@/lib/resources/storefront";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { absoluteUrl } from "@/lib/seo/slug-utils";

/**
 * https://www.ibgram.com/resources/ — the Resources hub.
 *
 * One page that has to do three jobs: rank for the practice-material searches
 * students and parents make worldwide, lead a family to the one course that fits
 * (`Storefront`, rules in `lib/resources/storefront.ts`), and let a visitor feel
 * the product before paying (the live marker in the hero marks the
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
  "Auto-marked IB DP Maths and MYP courses: question banks, practice ladders, 360° mastery and full timed mock exams. Priced in your currency.";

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

const PUBLISHER = {
  "@type": "EducationalOrganization",
  "@id": `${absoluteUrl("/")}#organization`,
  name: "IB Gram",
  url: absoluteUrl("/about-us/"),
};

const FAQS: { q: string; a: string }[] = [
  {
    q: "Are these IB or IGCSE past papers?",
    a: "No. Every paper and question here is original, written by the IBGram team in the style of the real exam: the same structure, timing, command terms and mark allocations. Past papers are sold or published by the IB and Cambridge themselves; use them too. Original mocks matter because you have not seen them before, so your score tells you something.",
  },
  {
    q: "How are the questions checked?",
    a: "IBGram tutors have reviewed the courses on the site, and we have made changes on their advice. Every question also gets a separate check of its answer, its marks and its wording before it goes live, and every part has a worked solution. If something still looks wrong, there is a button under each marked question to report it, and it goes straight to our team.",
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
    a: "No. Each course is a one-time payment for a fixed access period, 2 years for a full course, or until 31 May for an exam pass, as shown on the course, and nothing renews automatically. The Family Pass is also a single payment: every DP and MYP course for two children for 12 months.",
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
    a: "IB DP Mathematics: Analysis and Approaches and Applications and Interpretation, each at SL and HL, as full two-year courses with mock exams; and full MYP 4 and 5 courses in Extended and Standard Maths, Biology, Chemistry and Physics. There is no IGCSE course on the shelf at the moment. The Family Pass opens every DP and MYP course for two children.",
  },
];

export default async function ResourcesHubPage() {
  const [items, counts] = await Promise.all([listCatalogue(), courseCounts()]);
  const { main, other } = shelfOf(items);
  const shelf = [...main, ...other];
  const pass = items.find((item) => item.details.family && onSale(item)) ?? null;
  const [prices, payable] = await Promise.all([
    offeredPricesFor(items).catch((): Record<string, Record<string, PriceView>> => ({})),
    payableCurrencies().catch(() => ["INR", "USD"]),
  ]);
  const questions = shelf.reduce((sum, item) => sum + item.questionCount, 0);

  const dp = dpCourses(items, counts);
  const myp = mypOffers(items, counts);
  // Anything the two programmes do not cover (a new kind of product) still gets its link.
  const placed = new Set([...dp.flatMap((course) => course.offers), ...myp].map((offer) => offer.slug));
  const extra = shelf.filter((item) => !placed.has(item.slug) && item !== pass && onSale(item));
  const facts = [
    questions > 0 ? [questions.toLocaleString("en"), "original questions"] : null,
    ["Instant", "marking on your answers"],
    ["One", "payment, no renewal"],
    [String(payable.length), "currencies to pay in"],
  ].filter((fact) => fact !== null);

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
        publisher: PUBLISHER,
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
      <section className="border-b border-border bg-card">
        <div className="no-accent-cycle mk-container grid gap-10 py-10 md:py-14 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-14">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="text-[13px] font-semibold text-muted-foreground">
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
            <h1 className="mt-5 text-[clamp(2.3rem,1.3rem+3.6vw,4rem)] font-extrabold leading-[1] tracking-[-0.04em] text-foreground text-balance">
              IB DP and MYP practice that marks itself
            </h1>
            <p className="mt-5 max-w-xl text-[1.08rem] leading-relaxed text-muted-foreground text-pretty">
              Question banks and timed mock exams for one course at a time. Type your answer, get it marked at once, and
              see which marks you earned and which you lost.
            </p>
            <p className="mt-8 text-[15px] font-bold text-foreground">What are you studying?</p>
            <div className="mt-3 grid max-w-xl gap-3 sm:grid-cols-2">
              {[
                { href: "#ib-diploma", name: "IB Diploma Maths", line: "AA or AI, SL and HL", on: dp.length > 0 },
                { href: "#myp", name: "MYP 4 and 5", line: "Maths and the sciences", on: myp.length > 0 },
              ]
                .filter((way) => way.on)
                .map((way) => (
                  <a
                    key={way.href}
                    href={way.href}
                    className="group flex items-center justify-between gap-3 rounded-xl bg-secondary px-5 py-3.5 text-secondary-foreground transition-[filter] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <span>
                      <span className="block text-[16px] font-extrabold leading-snug">{way.name}</span>
                      <span className="block text-[13px] font-semibold">{way.line}</span>
                    </span>
                    <ArrowRight aria-hidden className="size-5 shrink-0 transition-transform group-hover:translate-x-0.5" />
                  </a>
                ))}
            </div>
            <dl className="mt-9 flex max-w-2xl flex-wrap gap-x-9 gap-y-4">
              {facts.map(([value, label]) => (
                <div key={label} className="flex flex-col-reverse">
                  <dt className="text-[13px] font-medium text-muted-foreground">{label}</dt>
                  <dd className="text-[1.35rem] font-extrabold tabular-nums tracking-[-0.02em] text-foreground">{value}</dd>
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
      <div id="shelf" className="mk-container scroll-mt-20 py-14 md:py-20">
        {shelf.length > 0 ? (
          <Storefront dp={dp} myp={myp} family={pass ? { slug: pass.slug, summary: pass.summary } : null} prices={prices} />
        ) : (
          <p className="rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center text-[15px] font-semibold text-muted-foreground">
            The courses are not loading right now. Check back in a few minutes.
          </p>
        )}
        {extra.length > 0 ? (
          <section aria-labelledby="more-heading" className="mt-14">
            <h2 id="more-heading" className="text-xl font-extrabold tracking-[-0.02em] text-foreground">
              Also available
            </h2>
            <ul className="mt-4 divide-y divide-border overflow-hidden rounded-[1.25rem] border border-border bg-card">
              {extra.map((item) => (
                <li key={item.slug}>
                  <Link href={`/resources/${item.slug}/`} className="flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-accent/60 sm:px-6">
                    <span className="min-w-0">
                      <span className="block text-[15px] font-bold text-foreground">{item.title}</span>
                      <span className="mt-0.5 block text-[13px] font-medium text-muted-foreground">{accessLine(item)}</span>
                    </span>
                    <PriceTag prices={prices[item.slug] ?? {}} usd="below" className="shrink-0 text-right text-[16px] font-extrabold tabular-nums text-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      {/* ── Who stands behind it, and what we can show ───────── */}
      <section aria-labelledby="trust-heading" className="border-t border-border bg-card py-14 md:py-20">
        <div className="no-accent-cycle mk-container">
          <Trust id="trust-heading" questions={questions} />
        </div>
      </section>

      {/* ── What a buyer needs to know before paying ─────────── */}
      <section aria-labelledby="terms-heading" className="border-t border-border py-12 md:py-16">
        <div className="mk-container">
          <h2 id="terms-heading" className="text-[1.4rem] font-extrabold tracking-[-0.025em] text-foreground sm:text-[1.6rem]">
            Before you pay
          </h2>
          <dl className="mt-6 grid gap-x-10 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
            {[
              ["You pay once", "Nothing renews and there is nothing to cancel. Access lasts for the time shown on each course."],
              ["The price you see is the price", "Prices are set in US dollars and shown in your currency. The amount on the page is the amount charged."],
              ["It opens straight away", "The course is in your account as soon as the payment is confirmed, on your phone, tablet or laptop."],
            ].map(([title, text]) => (
              <div key={title}>
                <dt className="text-[16px] font-bold text-foreground">{title}</dt>
                <dd className="mt-1.5 text-[14px] leading-relaxed text-muted-foreground">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────── */}
      <section aria-labelledby="how-heading" className="border-y border-border bg-card py-14 md:py-20">
        <div className="mk-container">
          <h2 id="how-heading" className="max-w-3xl text-[clamp(1.75rem,1.2rem+1.7vw,2.6rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-foreground text-balance">
            Sit it. Get marked. Fix the gaps.
          </h2>
          <ol className="mt-8 grid gap-x-10 gap-y-7 md:grid-cols-3">
            {[
              { t: "1. Sit it like the real exam", d: "A timer on screen, the whole paper or one question at a time, and flags so you can come back before you submit." },
              { t: "2. Marked when you finish", d: "Final answers are checked against the answer key. For working, you see the mark scheme line by line and tick what you earned." },
              { t: "3. See where the marks went", d: "Results by topic, or by MYP criterion A to D, weakest first, with a worked solution for every part." },
            ].map((step) => (
              <li key={step.t}>
                <h3 className="text-[17px] font-extrabold tracking-[-0.015em] text-foreground">{step.t}</h3>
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
              <figcaption className="flex items-center justify-between text-[12px] font-semibold text-muted-foreground">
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

      {/* ── Compared with free PDFs ──────────────────────────── */}
      <section aria-labelledby="compare-heading" className="py-14 md:py-20">
        <div className="no-accent-cycle mk-container grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:items-start">
          <div>
            <h2 id="compare-heading" className="text-[clamp(1.75rem,1.2rem+1.7vw,2.6rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-foreground text-balance">
              Why not just download free PDFs?
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
              Do that too: free papers are worth doing. What a PDF cannot do is mark you, show where the marks went, or
              keep your best score. That is what you are paying for here.
            </p>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table className="w-full min-w-[34rem] text-left text-[14px]">
              <thead className="bg-background text-[13px] text-muted-foreground">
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
                  ["Best marks saved across attempts", true, false],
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

      {/* ── Guide (long-form) ────────────────────────────────── */}
      <section aria-labelledby="guide-heading" className="border-t border-border bg-card py-14 md:py-20">
        <div className="mk-container">
          <div className="mx-auto max-w-3xl">
            <h2 id="guide-heading" className="text-[clamp(1.75rem,1.2rem+1.7vw,2.6rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-foreground text-balance">
              How to practise for IB and IGCSE exams, briefly
            </h2>
            <div className="mt-7 divide-y divide-border border-y border-border text-[16px] leading-[1.7] text-foreground/85">
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">Practice papers beat rereading</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  The single most reliable revision habit is answering exam-style questions under exam conditions and then
                  checking every mark you dropped. Rereading notes feels productive; retrieving the method from memory, on
                  a timer, is what moves a grade. Start each week with a short practice test, finish it with a full mock,
                  and spend the time in between on the topics your results pointed at.
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">IB Maths AA SL Paper 1 practice</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  Paper 1 is the non-calculator paper: 90 minutes, 80 marks, a Section A of short questions and a Section B
                  of longer ones that build through a chain of parts. The marks you lose are usually algebra slips under
                  time pressure and “hence” parts you never reach. Sit a full Paper 1 from the{" "}
                  <Link href="/resources/dp-maths-aa-sl/" className="font-bold text-primary underline-offset-4 hover:underline">
                    DP Maths AA SL course mocks
                  </Link>{" "}
                  against the clock, then redo only the parts you dropped, without looking at the solution first. For help with a
                  topic, see{" "}
                  <Link href="/courses/ib/mathematics/" className="font-bold text-primary underline-offset-4 hover:underline">
                    IB Mathematics tutoring
                  </Link>
                  .
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">IGCSE Maths 0580 Paper 2, now without a calculator</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  For the 2025–2027 syllabus, Cambridge made Paper 2 (Extended) a non-calculator paper of 2 hours and 100
                  marks. Fractions, surds, standard form and exact trigonometry by hand are now worth practising
                  separately: an hour of exactly that, marked the way Cambridge marks it with M, A and B marks, does more than
                  another calculator paper. There is no IGCSE course here at the moment; an{" "}
                  <Link href="/courses/igcse/mathematics/" className="font-bold text-primary underline-offset-4 hover:underline">
                    IGCSE Maths tutor
                  </Link>{" "}
                  can set and mark that work with you.
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">MYP mathematics: practise by criterion</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  MYP maths is assessed against four criteria: knowing and understanding (A), investigating patterns (B),
                  communicating (C) and applying mathematics in real-life contexts (D), each out of 8. Most students
                  practise only A. The{" "}
                  <Link href="/resources/myp-extended-maths-4-5/" className="font-bold text-primary underline-offset-4 hover:underline">
                    MYP Extended Maths course
                  </Link>{" "}
                  tags every part with its criterion, climbs a five-rung ladder from one criterion to all four, and
                  approaches each idea from six angles, so a weak criterion shows up before the eAssessment does. Read more{" "}
                  <Link href="/programmes/myp/" className="font-bold text-primary underline-offset-4 hover:underline">
                    about the MYP
                  </Link>
                  .
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">The IB Maths IA, criterion by criterion</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  The mathematical exploration is worth 20% of the final grade in both AA and AI, marked out of 20 against
                  five criteria: presentation, mathematical communication, personal engagement, reflection and use of
                  mathematics. Most lost marks trace back to a research question that is too broad or too thin. Narrow the
                  question until the mathematics in it is mathematics you understand, then check the draft against each
                  criterion in turn before you submit. Nobody should write the IA for you.
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">A revision timetable that survives contact</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  Plans fail when they are too detailed to keep. Work backwards from your first exam: close the gaps first,
                  then exam-style practice, then timed mocks, then a light final review. Plan it week by week from your exam
                  date, your subjects and the hours you really have, and tick each week off as you go.
                </p>
              </details>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">When practice is not enough</h3>
                  <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="pb-6">
                  If the same topic keeps costing marks after two attempts, that is the point to get help rather than
                  another paper. IBGram&rsquo;s{" "}
                  <Link href="/tutors/" className="font-bold text-primary underline-offset-4 hover:underline">
                    IB and IGCSE tutors
                  </Link>{" "}
                  teach these exact courses online, in every time zone, and a single session on one topic is often all it
                  takes.
                </p>
              </details>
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

      {/* ── One last way back to the courses ─────────────────── */}
      {dp.length + myp.length > 0 ? (
        <section aria-labelledby="choose-heading" className="border-t border-border bg-card py-12 md:py-14">
          <div className="mk-container flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <h2 id="choose-heading" className="max-w-xl text-[1.6rem] font-extrabold leading-tight tracking-[-0.03em] text-foreground text-balance sm:text-[2rem]">
              Pick your course and start practising today
            </h2>
            <div className="flex flex-col gap-3 sm:flex-row">
              {dp.length > 0 ? (
                <a href="#ib-diploma" className="inline-flex h-12 items-center justify-center rounded-xl bg-secondary px-6 text-[15px] font-extrabold text-secondary-foreground transition-[filter] hover:brightness-105">
                  IB Diploma Maths
                </a>
              ) : null}
              {myp.length > 0 ? (
                <a href="#myp" className="inline-flex h-12 items-center justify-center rounded-xl border border-input bg-card px-6 text-[15px] font-bold text-foreground transition-colors hover:border-primary/60">
                  MYP 4 and 5
                </a>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <p className="mk-container py-8 text-center text-[12px] font-medium text-muted-foreground">
        IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization, Cambridge International
        or Pearson Edexcel. All questions are original.
      </p>
    </div>
  );
}
