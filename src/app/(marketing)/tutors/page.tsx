import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumb, breadcrumbJsonLd } from "@/components/seo-city/Breadcrumb";
import { JsonLd } from "@/components/seo-city/JsonLd";
import type { JsonLdObject } from "@/lib/seo/schema";
import { SchoolDisclaimer } from "@/components/seo-city/SchoolDisclaimer";
import type { Tutor } from "@/lib/tutor-data";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { getPublicTutorsFromDb } from "@/lib/cms/public-tutors";
import { getTutorReachDirectory } from "@/lib/cms/tutor-reach";
import TutorsClient, { type DirectoryTutor } from "./TutorsClient";
import { convertPrice } from "@/lib/booking/currency-rates";

const CANONICAL = absoluteUrl("/tutors/");

export const revalidate = 3600;

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "IB Gram Tutor Directory — IB & IGCSE Home and Online Tutors" },
  description:
    "Browse verified IB PYP, MYP, DP, Cambridge IGCSE and Edexcel tutors. Filter by subject, level and mode: online worldwide, home lessons where tutors are local.",
  keywords: [
    "IB tutors",
    "IGCSE tutors",
    "IB home tutor",
    "online IB tutor",
    "IB Math AA tutor",
    "IB Physics tutor",
    "IGCSE Math tutor",
    "IB DP tutor",
    "online IB tutor",
    "IB tutors worldwide",
    "IGCSE tutor online",
    "IB tutors in Gurugram",
  ],
  alternates: { canonical: CANONICAL },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    url: CANONICAL,
    title: "Find IB & IGCSE Tutors Worldwide — Online, Home & Hybrid",
    description: "Browse verified IB PYP, MYP, DP and IGCSE tutors worldwide. Subject-first matching for online, home and hybrid lessons.",
    siteName: "IB Gram",
    images: [{ url: absoluteUrl("/images/ib-gram-city-og.png"), alt: "IB Gram tutor directory" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Find IB & IGCSE Tutors — IB Gram",
    description: "Verified IB and IGCSE tutor directory for online, home and hybrid lessons worldwide.",
    images: [absoluteUrl("/images/ib-gram-city-og.png")],
  },
});

const BREADCRUMB = [
  { name: "Home", url: absoluteUrl("/") },
  { name: "Tutors", url: CANONICAL },
];

const FAQS = [
  {
    question: "How does IB Gram verify tutors?",
    answer:
      "Tutor profiles are checked for IB or IGCSE subject experience, qualifications, references and lesson methodology before they are matched to a family. We surface examiner or curriculum experience only when it is genuinely verified.",
  },
  {
    question: "Are IB and IGCSE tutors available for home, online and hybrid lessons?",
    answer:
      "Online lessons are available worldwide and are the default outside India. Home and hybrid lessons run where a tutor is genuinely local. We recommend online whenever a stronger subject specialist is not realistically nearby, so subject fit is never traded away for proximity.",
  },
  {
    question: "Can I find an IB Maths home tutor near me?",
    answer:
      "Home visits depend on where a tutor actually lives, so in-person IB Mathematics AA and AI availability is deepest in Gurugram, Delhi, Noida, Mumbai, Bangalore, Pune, Hyderabad and Chennai. Outside those cities the honest answer is usually online: a specialist who has taught your exact course beats a nearer generalist, and lessons still run in your own time zone.",
  },
  {
    question: "Which IB DP subjects are most requested?",
    answer:
      "Mathematics AA, Mathematics AI, Physics, Chemistry, Biology, Economics, English Language and Literature, Business Management and Computer Science have the strongest verified availability.",
  },
  {
    question: "Which IGCSE subjects are most requested?",
    answer:
      "IGCSE Mathematics, Physics, Chemistry, Biology, Economics and English have the deepest active availability for both Cambridge and Edexcel boards.",
  },
  {
    question: "How long does it take to be matched with a tutor?",
    answer:
      "Common subjects are typically matched within one working day. Specialist HL-only requests may take 2–3 working days to confirm the right verified profile. Requests that need a specific time-zone window can take slightly longer.",
  },
  {
    question: "Which countries do you tutor students in?",
    answer:
      "Online lessons are available in any country. Tutors list the countries they actively cover on their profile card, and many cover every country. Common regions include India, the UAE and wider Gulf, Singapore and South East Asia, the UK and Europe, and the US, Canada and Australia.",
  },
  {
    question: "How do lessons work across different time zones?",
    answer:
      "Sessions are booked in your local clock, not ours, and the confirmation names the zone in full. Tutors are matched partly on whether their availability genuinely overlaps your school week, so most families settle on weekday evenings or weekend mornings in their own time zone.",
  },
  {
    question: "Is IB Gram affiliated with IB or IGCSE schools?",
    answer:
      "IB Gram is an independent tutoring platform and is not officially affiliated with any school mentioned unless specifically stated.",
  },
];

function jsonLdItemList(tutors: Tutor[]) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "IB and IGCSE tutors on IB Gram",
    itemListOrder: "https://schema.org/ItemListOrderDescending",
    numberOfItems: tutors.length,
    itemListElement: tutors.slice(0, 25).map((tutor, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: {
        "@type": "Person",
        name: tutor.name,
        description: tutor.bio?.slice(0, 220),
        image: tutor.image ? absoluteUrl(tutor.image.startsWith("http") ? tutor.image : tutor.image) : undefined,
        knowsAbout: [tutor.subject, tutor.curriculum, tutor.grade].filter(Boolean),
        url: absoluteUrl(`/tutor-profile/${tutor.id}/`),
      },
    })),
  };
}

/** Only the fields the client component reads cross to the browser. */
function toDirectoryTutor(tutor: Tutor): DirectoryTutor {
  return {
    id: tutor.id,
    slug: tutor.slug,
    name: tutor.name,
    subject: tutor.subject,
    grade: tutor.grade,
    rating: tutor.rating,
    reviews: tutor.reviews,
    experience: tutor.experience,
    bio: tutor.bio,
    rate: tutor.rate,
    image: tutor.image,
    tags: tutor.tags,
    accent: tutor.accent,
    curriculum: tutor.curriculum,
    curriculums: tutor.curriculums,
    subjectLevels: tutor.subjectLevels,
    primaryCity: tutor.primaryCity,
    availableCities: tutor.availableCities,
    availableAreas: tutor.availableAreas,
    homeTutoringAvailable: tutor.homeTutoringAvailable,
    onlineTutoringAvailable: tutor.onlineTutoringAvailable,
    hybridTutoringAvailable: tutor.hybridTutoringAvailable,
    displayModes: tutor.displayModes,
    countriesCovered: tutor.countriesCovered,
  };
}

function jsonLdFaq() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQS.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  };
}

export default async function TutorsPage() {
  const [dbTutors, reachPages] = await Promise.all([getPublicTutorsFromDb(), getTutorReachDirectory()]);
  const tutorsForClient = dbTutors ?? [];
  // US dollars per rupee, from the stored rate, for the quick view's "See in $".
  const usdPer1000 = await convertPrice({ amount: "1000.00", from: "INR", to: "USD" });
  const usdPerInr = usdPer1000 ? Number(usdPer1000.amount) / 1000 : null;

  return (
    <div className="min-h-screen bg-background">
      {/* next/script with strategy="afterInteractive" injected these three blocks only
          after hydration, so none of them were in the server HTML and the page shipped
          with zero structured data. JsonLd renders them server-side like every other page. */}
      <JsonLd data={breadcrumbJsonLd(BREADCRUMB) as JsonLdObject} />
      <JsonLd data={jsonLdItemList(tutorsForClient)} />
      <JsonLd data={jsonLdFaq()} />

      <section className="container mx-auto px-4 pt-6 md:pt-10 md:px-6">
        <Breadcrumb items={BREADCRUMB} className="mb-6" />

        <header className="max-w-5xl">
          <div className="mb-4 flex items-center gap-2.5">
            <span className="text-[11px] font-black uppercase tracking-[0.28em] text-primary">Verified tutor directory</span>
            <span className="h-px w-8 bg-primary/40" />
          </div>
          <h1 className="text-4xl font-black leading-[1.08] tracking-tight text-foreground md:text-6xl">
            IB Gram tutor directory — find IB &amp; IGCSE home and online tutors
          </h1>
          <p className="mt-5 max-w-3xl text-lg leading-relaxed text-muted-foreground md:text-xl">
            Search verified IB PYP, MYP, DP and IGCSE tutors and filter by curriculum, subject, level and learning mode. Online lessons run in
            your own time zone anywhere in the world; home and hybrid lessons are available where tutors are local. Indicative fees, lesson
            modes, countries covered and verified badges are shown on every tutor card.
          </p>
        </header>
      </section>

      <TutorsClient tutors={tutorsForClient.map(toDirectoryTutor)} usdPerInr={usdPerInr} />

      <section className="container mx-auto mt-16 space-y-10 px-4 md:px-6">
        <article>
          <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">
            How IB Gram matches IB and IGCSE tutors to your family
          </h2>
          <div className="mt-5 space-y-4 text-base font-medium leading-relaxed text-muted-foreground">
            <p>
              IB Gram is an independent tutoring platform. Our matching review starts with the student&apos;s curriculum stage (IB PYP, MYP, DP or
              IGCSE Grade 9 / Grade 10), subject and HL or SL choice, school timeline and lesson-mode preference. Only then do we filter by
              realistic availability — time-zone overlap for online lessons, travel range for in-person ones. This keeps subject specialist fit at the centre of the match instead of trading it away for the
              nearest available tutor.
            </p>
            <p>
              For IB Diploma Programme students, this means a Math AA HL or Physics HL specialist is matched first by subject paper depth, IA
              scaffolding capability and command-term-aware exam practice. For IGCSE students, this means the board (Cambridge or Edexcel) is
              explicitly confirmed before a tutor is recommended, and lessons are paced for Grade 9 foundations or Grade 10 consolidation as
              required.
            </p>
            <p>
              Lessons run in three modes: home, online and hybrid. Home lessons work when subject fit, lesson cadence and travel windows align.
              Online lessons are the right answer when the strongest specialist for a student is not realistically local. Hybrid plans —
              home for content depth and online for revision — are common for Diploma Programme Year 2 students between mocks and finals.
            </p>
          </div>
        </article>

        <article>
          <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">
            Verified tutor quality
          </h2>
          <div className="mt-5 space-y-4 text-base font-medium leading-relaxed text-muted-foreground">
            <p>
              Tutor profiles on IB Gram are checked for IB or IGCSE subject experience, qualifications, references and lesson methodology before
              they are matched to a family. Where examiner or curriculum-author experience is documented, it is surfaced explicitly. Where it is
              not, we do not inflate claims, and we do not promise outcomes that depend on the student&apos;s own engagement, school timeline or
              starting level.
            </p>
            <p>
              Indicative fees are listed on each shortlisted profile. Trial sessions confirm fit before any longer commitment.
            </p>
          </div>
        </article>

        <article>
          <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">
            Where IB Gram tutors work: online worldwide, in person in India
          </h2>
          <div className="mt-5 space-y-4 text-base font-medium leading-relaxed text-muted-foreground">
            <p>
              Online tutoring is available in any country, scheduled to the student&apos;s own time zone. Families come to us from India, the
              UAE and the wider Gulf, Singapore and South East Asia, the UK and Europe, and the United States, Canada and Australia. Every
              tutor card lists the countries that tutor actively covers, so you can see the fit before you enquire.
            </p>
            <p>
              In-person home and hybrid lessons run in India, where our tutor network is physically based. In Gurugram (still widely searched
              as Gurgaon) the most requested areas include Golf Course Road, DLF Phase 5, Sector 57, Sushant Lok and Sohna Road, with similar
              depth across South Delhi, Mumbai BKC and Powai, and Bangalore Indiranagar, Whitefield and Sarjapur.
            </p>
            <p>
              Country pages set out how the IB and IGCSE actually run in each school system, while city hub pages list local programme
              availability and area-specific tutor guides. Browse{" "}
              <Link href="/usa/" className="font-bold text-primary underline-offset-4 hover:underline">IB &amp; IGCSE tutors in the USA</Link>, the{" "}
              <Link href="/ib-tutors/" className="font-bold text-primary underline-offset-4 hover:underline">IB tutors hub</Link>, or jump straight to{" "}
              <Link href="/ib-tutors/gurugram/" className="font-bold text-primary underline-offset-4 hover:underline">IB tutors in Gurugram</Link>{" "}
              and{" "}
              <Link href="/igcse-tutors/gurugram/" className="font-bold text-primary underline-offset-4 hover:underline">IGCSE tutors in Gurugram</Link>.
            </p>
          </div>
        </article>

        <article>
          <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">Frequently asked questions</h2>
          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            {FAQS.map((faq) => (
              <details
                key={faq.question}
                className="h-fit rounded-xl border border-border/50 bg-card/40 p-5 transition-colors open:border-primary/30"
              >
                <summary className="cursor-pointer text-base font-black text-foreground">{faq.question}</summary>
                <p className="mt-3 text-sm font-medium leading-relaxed text-muted-foreground">{faq.answer}</p>
              </details>
            ))}
          </div>
        </article>

        {/* TutorsClient reaches a profile with router.push, which is a click handler and not an
            <a href>, so every /tutor-profile/ and /tutor/ URL was in the sitemap with zero
            inbound links - Search Console's "Crawled - currently not indexed". Same crawlable
            archive the /blog/ index uses, for the same reason. prefetch={false}: a visible
            Link prefetches, and this list is every profile on the site. */}
        {(tutorsForClient.length > 0 || reachPages.length > 0) && (
          <nav aria-label="All tutor pages" className="border-t border-border/60 pt-8">
            <h2 className="mb-4 text-lg font-bold tracking-tight text-foreground">Every tutor profile and subject page</h2>
            <ul className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {tutorsForClient.map((tutor) => (
                <li key={tutor.slug ?? tutor.id}>
                  <Link href={`/tutor-profile/${tutor.slug ?? tutor.id}/`} prefetch={false} className="text-muted-foreground transition-colors hover:text-primary">
                    {tutor.name}
                    {tutor.subject ? ` — ${tutor.subject}` : ""}
                  </Link>
                </li>
              ))}
              {reachPages.map((reach) => (
                <li key={reach.slug}>
                  <Link href={`/tutor/${reach.slug}/`} prefetch={false} className="text-muted-foreground transition-colors hover:text-primary">
                    {reach.title}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}

        <SchoolDisclaimer />
      </section>
    </div>
  );
}
