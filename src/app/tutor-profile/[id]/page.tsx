import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import type { Tutor } from "@/lib/tutor-data";
import { findRenamedTutorSlug, getPublicTutor } from "@/lib/cms/public-tutors";
import { getTutorReviewsForPublic } from "@/lib/cms/public-reviews";
import { getTutorReachPagesForTutor } from "@/lib/cms/tutor-reach";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { TutorDecisionPanel } from "@/components/tutor-profile/TutorDecisionPanel";
import { TutorProfileDetails } from "@/components/tutor-profile/TutorProfileDetails";
import { loadTutorPricing } from "./pricing";

/**
 * ISR, rendered on a profile's first request and then served from the cache.
 *
 * It was force-dynamic: every view rendered, parsed the whole tutor roster twice
 * and ran two uncached queries, and answered `private, no-store`, so no CDN could
 * hold it. Nothing on it is per-visitor (the signed-in parts are client
 * components), and edits refresh it: the team's tutor routes and the tutor's own
 * save, photo and visibility routes revalidate this path (the tutor's at most
 * once a minute, later ones via the coalesced tutor-list refresh), and review
 * edits revalidate the `cms:tutor-reviews:<id>` tag its reviews carry.
 * The plan cards show totals that depend only on the rate; checkout prices the
 * plan again server-side.
 */
export const revalidate = 300;

const DEFAULT_OG_IMAGE = absoluteUrl("/images/ib-gram-city-og.png");

export function generateStaticParams(): Array<{ id: string }> {
  return [];
}

/** Shared by generateMetadata and the page: one lookup per render. */
const findPublicTutor = cache((idOrSlug: string) => getPublicTutor(idOrSlug));

type TutorProfileProps = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({ params }: TutorProfileProps): Promise<Metadata> {
  const { id } = await params;
  const tutor = await findPublicTutor(decodeURIComponent(id));

  if (!tutor) {
    return { title: "Tutor not found", robots: { index: false, follow: false } };
  }

  const profileUrl = getTutorProfileUrl(tutor);
  const description = resolveMetaDescription(getTutorDescription(tutor));
  const image = tutor.image ? absoluteUrl(tutor.image) : undefined;

  const shouldIndex = tutor.showInDirectory !== false;

  return withGscKeywords<Metadata>({
    // The root layout's title template appends "| IB Gram".
    title: resolvePageTitle(`${tutor.name} | ${tutor.subject} Tutor`),
    description,
    // Without its own list a profile took the root layout's generic tutoring keywords.
    // A subject taught at two levels is two rows, hence the Set.
    keywords: [
      ...new Set([
        tutor.name,
        ...tutor.ibSubjects.map((subject) => `IB ${subject} tutor`),
        ...tutor.igcseSubjects.map((subject) => `IGCSE ${subject} tutor`),
        ...tutor.curriculums.map((curriculum) => `${curriculum} tutor`),
      ]),
    ],
    alternates: { canonical: profileUrl },
    robots: { index: shouldIndex, follow: true },
    openGraph: {
      type: "profile",
      url: profileUrl,
      title: `${tutor.name} | IB Gram Tutor`,
      description,
      siteName: "IB Gram",
      // A tutor with no photo still needs a share image: the site's default.
      images: [image ? { url: image, alt: tutor.name } : { url: DEFAULT_OG_IMAGE, alt: "IB Gram" }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${tutor.name} | IB Gram Tutor`,
      description,
      images: [image ?? DEFAULT_OG_IMAGE],
    },
  });
}

export default async function TutorProfilePage({ params }: TutorProfileProps) {
  const { id } = await params;
  const requested = decodeURIComponent(id);
  const tutor = await findPublicTutor(requested);

  if (!tutor) {
    // A slug changes when a tutor's subjects do. Send the old URL to the same
    // tutor's live profile instead of a 404 that drops its links and ranking.
    const renamed = await findRenamedTutorSlug(requested);
    if (renamed) permanentRedirect(`/tutor-profile/${renamed}/`);
    notFound();
  }

  // The lookup accepts the record id as well as the slug, so /tutor-profile/<cuid>/
  // served a second 200 for the same profile. The canonical already pointed at the
  // slug, but Google still has to crawl and reconcile both; a 301 settles it at the
  // edge and is what GSC's "Duplicate, Google chose different canonical" wants.
  if (tutor.slug && requested !== tutor.slug) permanentRedirect(`/tutor-profile/${tutor.slug}/`);

  // One clock for the whole render. The plan quotes derive their expiry from it,
  // so it is read here and never again further down the tree.
  const now = new Date();

  const [reviews, reachPageRows, pricing] = await Promise.all([
    getTutorReviewsForPublic(String(tutor.id)),
    getTutorReachPagesForTutor(String(tutor.id)),
    loadTutorPricing(String(tutor.id), now),
  ]);

  const reachPages = reachPageRows.map((page) => ({
    slug: page.slug,
    board: page.board,
    subject: page.subject,
    mode: page.mode,
    city: page.city,
  }));

  const profileUrl = getTutorProfileUrl(tutor);
  const tutorImage = tutor.image ? absoluteUrl(tutor.image) : undefined;
  const description = resolveMetaDescription(getTutorDescription(tutor));
  const reviewList = reviews ?? [];
  // The count comes from the review list, which a review edit refreshes through its own
  // tag; the tutor row is cached separately and would show the old count until it is.
  const shown = reviews ? { ...tutor, reviews: reviews.length } : tutor;

  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": buildProfileGraph({ tutor, profileUrl, tutorImage, description }),
        }}
      />
      <TutorDecisionPanel
        tutor={shown}
        pricing={pricing}
        checkoutBase={`/payment/?tutor=${encodeURIComponent(String(tutor.slug ?? tutor.id))}`}
      />
      <TutorProfileDetails tutor={shown} reviews={reviewList} reachPages={reachPages} />
    </>
  );
}

/**
 * The structured data: WebPage + BreadcrumbList + Person + Service + FAQPage,
 * and all five stay — regressing them would cost the profile its rich result.
 *
 * No `offers` and no `aggregateRating`. The spec keeps the SEO markup exactly
 * as it was, and `Tutor.rating` is a figure an operator types, not one computed
 * from the published reviews it would be counted against — rating markup that
 * does not come from those reviews risks a review-snippet manual action.
 */
function buildProfileGraph({
  tutor,
  profileUrl,
  tutorImage,
  description,
}: {
  tutor: Tutor;
  profileUrl: string;
  tutorImage: string | undefined;
  description: string;
}): Record<string, unknown>[] {
  const webpageSchema = {
    "@type": "WebPage",
    "@id": `${profileUrl}#webpage`,
    url: profileUrl,
    name: `${tutor.name} | ${tutor.subject} Tutor`,
    description,
    inLanguage: "en",
    breadcrumb: { "@id": `${profileUrl}#breadcrumb` },
    mainEntity: { "@id": `${profileUrl}#person` },
  };

  const breadcrumbSchema = {
    "@type": "BreadcrumbList",
    "@id": `${profileUrl}#breadcrumb`,
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      { "@type": "ListItem", position: 2, name: "Tutors", item: absoluteUrl("/tutors/") },
      { "@type": "ListItem", position: 3, name: tutor.name, item: profileUrl },
    ],
  };

  const personSchema = {
    "@type": "Person",
    "@id": `${profileUrl}#person`,
    name: tutor.name,
    url: profileUrl,
    image: tutorImage,
    jobTitle: `${tutor.subject} tutor`,
    description,
    knowsAbout: [
      tutor.subject,
      tutor.curriculum,
      tutor.grade,
      ...tutor.ibSubjects,
      ...tutor.igcseSubjects,
      ...tutor.tags,
    ].filter(Boolean),
  };

  const tutorServiceSchema = {
    "@type": "Service",
    "@id": `${profileUrl}#tutoring`,
    name: `${tutor.name} ${tutor.subject} tutoring`,
    description,
    image: tutorImage,
    url: profileUrl,
    serviceType: `${tutor.subject} tutoring`,
    areaServed: tutor.primaryCity || "India",
    brand: { "@type": "Organization", name: "IB Gram", url: absoluteUrl("/") },
    provider: { "@id": `${profileUrl}#person` },
  };

  const faqs = (tutor.faqs ?? []).filter((faq) => faq.question.trim() && faq.answer.trim());
  const faqSchema =
    faqs.length > 0
      ? {
          "@type": "FAQPage",
          mainEntity: faqs.map((faq) => ({
            "@type": "Question",
            name: faq.question,
            acceptedAnswer: { "@type": "Answer", text: faq.answer },
          })),
        }
      : null;

  return [
    webpageSchema,
    breadcrumbSchema,
    personSchema,
    tutorServiceSchema,
    ...(faqSchema ? [faqSchema] : []),
  ];
}

function getTutorProfileUrl(tutor: Tutor): string {
  return absoluteUrl(`/tutor-profile/${tutor.slug ?? tutor.id}/`);
}

function getTutorDescription(tutor: Tutor): string {
  return tutor.bio || tutor.about || `${tutor.name} is an IB and IGCSE tutor for ${tutor.subject}.`;
}
