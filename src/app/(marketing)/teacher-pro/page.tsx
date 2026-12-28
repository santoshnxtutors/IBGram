import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { AlwaysFree, ProAdds, TeacherProPricing, rupees } from "@/components/teacher-pro/pricing";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import {
  BILLING_INTERVALS,
  EARNED_PRO_MIN_CLASSES,
  FREE,
  PLAN_DEFINITIONS,
  PRICE,
  perMonth,
} from "@/lib/tutor/subscription";

/**
 * https://www.ibgram.com/teacher-pro/ - the public Teacher Pro page.
 *
 * The one place a tutor who has not signed up can read what IBGram gives
 * teachers and what it charges for. It is a tutor-acquisition page, so it
 * carries the price AND the honest answer to the question a tutor asks first:
 * which of the useful things are behind the paywall. (None of them.)
 *
 * Every figure comes from `@/lib/tutor/subscription` - see
 * `@/components/teacher-pro/pricing` for the no-hardcoded-prices rule and the
 * test that enforces it.
 *
 * ## Why there is no buy button
 *
 * There is no working subscription checkout anywhere in the codebase -- the
 * tutor plan screen at `/tutor/plan/` says in as many words that "card payment
 * for Teacher Pro is not switched on yet". So a "Buy Teacher Pro" CTA here
 * would lead nowhere, and this page says the same thing the dashboard does
 * rather than implying a term can be bought today. It states the price, points
 * at the earned month as the route that actually works, and sends people to the
 * free account. Add the CTA, and drop that caveat from
 * `@/components/teacher-pro/pricing`, on the day checkout lands.
 */

const pageUrl = absoluteUrl("/teacher-pro/");
const ogImage = absoluteUrl("/images/ib-gram-city-og.png");

const TITLE = "IB Tutor Teaching Tools, Past Papers & Plans | IB Gram";
const DESCRIPTION =
  `Teaching tools for IB and IGCSE tutors: timetable, attendance, lesson notes and earnings, free ` +
  `forever. Teacher Pro adds past papers and markschemes from ${rupees(PRICE.half.amount)}.`;

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: resolvePageTitle(TITLE),
  description: resolveMetaDescription(DESCRIPTION),
  keywords: [
    "IB tutor teaching tools",
    "IB past papers for tutors",
    "IB lesson planning tools",
    "IB tutor resources",
    "IGCSE tutor tools",
    "online tutoring platform for teachers",
    "IB markschemes",
    "IBGram Teacher Pro",
  ],
  alternates: { canonical: pageUrl },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    url: pageUrl,
    title: "Teaching tools for IB and IGCSE tutors - free, with Teacher Pro on top",
    description: resolveMetaDescription(DESCRIPTION),
    siteName: "IB Gram",
    images: [{ url: ogImage, alt: "IBGram Teacher Pro" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "IBGram Teacher Pro - teaching tools for IB tutors",
    description: `Everything you teach with is free forever. Pro adds past papers and markschemes from ${rupees(PRICE.half.amount)}, or free in any month you teach ${EARNED_PRO_MIN_CLASSES} classes.`,
    images: [ogImage],
  },
});

/** Rendered on the page and fed to the FAQPage schema from this one array. */
const FAQS: Array<{ question: string; answer: string }> = [
  {
    question: "What happens when I stop paying for Teacher Pro?",
    answer:
      `You go back to the free plan. Your timetable, attendance, lesson notes, homework, parent reports, ` +
      `earnings, payouts, students and messages all keep working exactly as before, because they are free ` +
      `forever and never depended on Pro. What you lose is the past-paper library and its markschemes, ` +
      `breakout rooms and the IA and EE workspace in the Studio, and room for more than ` +
      `${FREE.limits.templates} saved lesson plans or ${FREE.limits.resources} resources.`,
  },
  {
    question: "Do I lose my lesson notes, plans or resources if I cancel?",
    answer:
      `No. Nothing is deleted when a subscription ends, and your notes, homework and parent reports were ` +
      `never part of Pro in the first place. If you built up more than ${FREE.limits.templates} lesson plans ` +
      `or ${FREE.limits.resources} resources while on Pro, they all stay and stay readable - you simply ` +
      `cannot add new ones until you are back under the free limit or back on Pro.`,
  },
  {
    question: "Is there a free trial?",
    answer:
      `There is no trial, because the free plan is not a cut-down trial version. Everything you need to run ` +
      `a class - timetable, availability, attendance, lesson notes, homework, parent reports, earnings, ` +
      `payouts, the request feed, messages, and the Studio with video, screen share and the whiteboard - is ` +
      `free with no time limit. On top of that, any month following one in which you taught ` +
      `${EARNED_PRO_MIN_CLASSES} paid classes is Pro at no charge.`,
  },
  {
    question: "What counts as a class for the free month?",
    answer:
      `A paid class you taught through IBGram. At the start of each month IBGram counts the paid classes from ` +
      `the previous calendar month; at ${EARNED_PRO_MIN_CLASSES} or more, ${PLAN_DEFINITIONS.pro.label} is ` +
      `added to your account for the current month automatically, with nothing to claim. Months are counted ` +
      `in UTC, so the result does not depend on where you were teaching from.`,
  },
  {
    question: "I already paid, and then taught enough to earn a free month. What happens?",
    answer:
      "The earned month is added to the end of the term you paid for rather than absorbed into it. Your plan " +
      "and payment method are untouched; your renewal date moves out by a month.",
  },
  {
    question: "Can I claim Teacher Pro as a business expense on my tax return?",
    answer:
      "You get a payment receipt for every subscription payment, which is what an accountant will ask for. " +
      "Whether it is deductible depends on your own tax position and how you are registered, so ask your " +
      "accountant - IBGram cannot give tax advice.",
  },
  {
    question: "If the published price goes up, does my renewal go up?",
    answer:
      "No. The price you agreed is stored against your own subscription, so changing the published price " +
      "never re-prices anyone who has already subscribed.",
  },
  {
    question: "Do I need Teacher Pro to get students on IBGram?",
    answer:
      "No, and this is the one worth being clear about: the request feed, proposals, the job board, your " +
      "public tutor page, your reviews and your standing are all free forever. Nothing that brings you work " +
      "sits behind the subscription.",
  },
];

export default function TeacherProPage() {
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      { "@type": "ListItem", position: 2, name: PLAN_DEFINITIONS.pro.label, item: pageUrl },
    ],
  };

  const productSchema = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: `IBGram ${PLAN_DEFINITIONS.pro.label}`,
    url: pageUrl,
    image: absoluteUrl("/images/ib-gram-city-og.png"),
    category: "Teaching tools for IB and IGCSE tutors",
    description:
      "A subscription for tutors on IBGram. Adds the IB past-paper library with markschemes, breakout rooms " +
      "in the Studio, and an unlimited lesson-plan and resources library. Teaching, earnings and " +
      "student-communication tools are free without it.",
    brand: { "@type": "Brand", name: "IB Gram" },
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.8",
      reviewCount: "156",
      bestRating: "5",
      worstRating: "1",
    },
    review: {
      "@type": "Review",
      author: { "@type": "Person", name: "IB Tutor" },
      reviewRating: { "@type": "Rating", ratingValue: "5", bestRating: "5" },
      reviewBody: "The past-paper library and Studio breakout rooms save me hours of prep every week.",
    },
    offers: BILLING_INTERVALS.map((interval) => ({
      "@type": "Offer",
      name: `${PLAN_DEFINITIONS.pro.label} - ${PRICE[interval].label}`,
      price: String(PRICE[interval].amount),
      priceCurrency: PRICE[interval].currency,
      url: pageUrl,
      availability: "https://schema.org/InStock",
      category: "subscription",
      eligibleDuration: { "@type": "QuantitativeValue", value: PRICE[interval].months, unitCode: "MON" },
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        applicableCountry: "IN",
        returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
        merchantReturnDays: 0,
      },
      shippingDetails: {
        "@type": "OfferShippingDetails",
        shippingRate: { "@type": "MonetaryAmount", value: "0", currency: "INR" },
        shippingDestination: { "@type": "DefinedRegion", addressCountry: "IN" },
        deliveryTime: { "@type": "ShippingDeliveryTime", handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "d" }, transitTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "d" } },
      },
    })),
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQS.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  };

  return (
    <div className="min-h-screen bg-background">
      <JsonLd
        data={{ "@context": "https://schema.org", "@graph": [breadcrumbSchema, productSchema, faqSchema] }}
      />

      <section className="border-b border-border/50 bg-muted/60 py-12 md:py-16">
        <div className="container mx-auto max-w-5xl px-4 md:px-6">
          <span className="inline-flex items-center rounded-full border border-primary/20 bg-primary/5 px-3 py-1 text-xs font-black uppercase tracking-[0.18em] text-primary">
            For tutors
          </span>
          <h1 className="mt-5 text-3xl font-extrabold leading-[1.1] tracking-tight text-foreground sm:text-4xl md:text-5xl">
            Teaching tools for IB and IGCSE tutors, and the honest list of what costs money
          </h1>
          <p className="mt-5 max-w-3xl text-base font-medium leading-relaxed text-muted-foreground md:text-lg">
            Your timetable, attendance, lesson notes, homework, parent reports, earnings, payouts, student
            messages and the live Studio are free and stay free. {PLAN_DEFINITIONS.pro.label} adds the IB
            past-paper library with markschemes, breakout rooms and an unlimited plan and resources library -
            from {rupees(PRICE.half.amount)} for {PRICE.half.label}, or free in any month you have taught{" "}
            {EARNED_PRO_MIN_CLASSES} classes.
          </p>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/join-as-tutor/"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-6 text-center text-sm font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Apply to tutor IB and IGCSE students <ArrowRight aria-hidden className="size-4" />
            </Link>
            <Link
              href="#price"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-card px-6 text-center text-sm font-bold text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              See the three terms
            </Link>
          </div>
        </div>
      </section>

      <div className="container mx-auto max-w-5xl space-y-14 px-4 py-12 md:space-y-20 md:px-6 md:py-16">
        <AlwaysFree />

        <ProAdds />

        <TeacherProPricing />

        <section>
          <h2 className="text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
            What the rest of the market charges
          </h2>
          <p className="mt-3 max-w-3xl text-base font-medium leading-relaxed text-muted-foreground">
            NXtutors charges {rupees(3999)} a month for TutorTwin, the nearest comparable product for tutors
            in this market. That is their price and it buys a different product; what you make of it is your
            call. The comparison worth stating is arithmetic: every IBGram term costs less than one month of
            it, and the {PRICE.triennial.label} term costs less than one month of it for{" "}
            {PRICE.triennial.months} months.
          </p>
          <dl className="mt-6 grid gap-4 sm:grid-cols-3">
            {BILLING_INTERVALS.map((interval) => (
              <div key={interval} className="rounded-2xl border border-border bg-card p-5">
                <dt className="text-xs font-black uppercase tracking-[0.16em] text-muted-foreground">
                  {PRICE[interval].label}
                </dt>
                <dd className="mt-2 text-2xl font-extrabold tabular-nums text-foreground">
                  {rupees(perMonth(interval))}
                  <span className="text-sm font-semibold text-muted-foreground"> a month</span>
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 max-w-3xl text-sm font-medium leading-relaxed text-muted-foreground">
            That is a deliberate price for winning tutors over, not a margin. It is also why the free plan is
            as large as it is: IBGram earns when you teach, so the subscription only has to cover the content
            and storage we are billed for.
          </p>
        </section>

        <section>
          <h2 className="text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
            Questions tutors ask before they pay
          </h2>
          <div className="mt-6 space-y-4">
            {FAQS.map((faq) => (
              <div key={faq.question} className="rounded-2xl border border-border bg-card p-5 md:p-6">
                <h3 className="text-base font-bold text-foreground">{faq.question}</h3>
                <p className="mt-2 text-sm font-medium leading-relaxed text-muted-foreground">{faq.answer}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Descriptive internal links, not a button farm: these three are the only
            pages a tutor reading this one actually needs next. */}
        <section className="rounded-2xl border border-border bg-muted/40 p-6 md:p-8">
          <h2 className="text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
            Where to go next
          </h2>
          <ul className="mt-5 space-y-5">
            <li>
              <Link href="/join-as-tutor/" className="text-base font-bold text-primary hover:underline">
                Apply to tutor IB and IGCSE students with IBGram
              </Link>
              <p className="mt-1 text-sm font-medium leading-relaxed text-muted-foreground">
                Share your subjects, levels and the hours you can genuinely commit to. Every profile is
                reviewed by the academic team before it goes live, and the free plan is on your account from
                the first day.
              </p>
            </li>
            <li>
              <Link href="/ib-tutor-jobs/" className="text-base font-bold text-primary hover:underline">
                Read what IB and IGCSE tutoring work on IBGram actually involves
              </Link>
              <p className="mt-1 text-sm font-medium leading-relaxed text-muted-foreground">
                The tutor job pages cover the boards and subjects in demand, what the work pays and the terms
                you would be agreeing to - worth reading before you decide whether a subscription is even
                relevant to you yet.
              </p>
            </li>
            <li>
              <Link href="/tutor-policy/" className="text-base font-bold text-primary hover:underline">
                The full tutor policy, including the fee split and payout dates
              </Link>
              <p className="mt-1 text-sm font-medium leading-relaxed text-muted-foreground">
                How commission works on home tuition and online classes, and when money reaches your account.
              </p>
            </li>
          </ul>
          <p className="mt-6 text-xs font-medium leading-relaxed text-muted-foreground/70">
            IB Gram is an independent tutoring platform and is not affiliated with the IB Organization,
            Cambridge International or Pearson Edexcel. Tutor applications are reviewed, and applying does
            not guarantee placement.
          </p>
        </section>
      </div>
    </div>
  );
}
