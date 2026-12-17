import nextDynamic from "next/dynamic";
import type { Metadata } from "next";
import { Hero } from "@/components/home/Hero";
import { TrustIndicators } from "@/components/home/TrustIndicators";
import { CourseCards } from "@/components/home/CourseCards";
import { ReviewsSection } from "@/components/home/ReviewsSection";
import { SEOPlatformInfo } from "@/components/home/SEOPlatformInfo";
import { BlogInsights } from "@/components/home/BlogInsights";
import { ResourcesGrid } from "@/components/home/ResourcesGrid";
import { getPublicHomepageReviews, getPublicSuccessStories } from "@/lib/cms/public-reviews";
import { getPublicHomepageFaqs } from "@/lib/cms/public-faqs";
import { getVisibleTutorsForPage } from "@/lib/cms/tutor-visibility";
import { CONTACT } from "@/lib/contact";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { defaultHomeFaqs } from "@/components/home/home-faqs";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

const CourseExplorer = nextDynamic(() => import("@/components/home/CourseExplorer").then((mod) => mod.CourseExplorer));
const TutorDiscovery = nextDynamic(() => import("@/components/home/TutorDiscovery").then((mod) => mod.TutorDiscovery));
const SuccessStories = nextDynamic(() => import("@/components/home/SuccessStories").then((mod) => mod.SuccessStories));
const GlobalReach = nextDynamic(() => import("@/components/home/GlobalReach").then((mod) => mod.GlobalReach));
const FAQSection = nextDynamic(() => import("@/components/home/FAQSection").then((mod) => mod.FAQSection));

export const dynamic = "force-static";
export const revalidate = 3600;

// A page's own keywords replace the root layout's list, so the homepage restates that list's
// head terms for its Search Console queries to sit in front of.
export const metadata: Metadata = withGscKeywords<Metadata>({
  keywords: [
    "IB home tutor",
    "IB home tuition",
    "IB home tution",
    "best IB home tutor India",
    "IB tutor near me",
    "IB tutor agent India",
    "IB tutoring platform India",
    "IGCSE home tutor",
    "IGCSE home tuition",
    "best IGCSE tutor India",
    "IGCSE tutor near me",
    "IB Maths tutor",
  ],
  alternates: {
    canonical: "/",
  },
});

const homepageJsonLd = [
  {
    "@context": "https://schema.org",
    "@type": ["EducationalOrganization", "LocalBusiness"],
    "@id": "https://www.ibgram.com/#organization",
    name: "IB Gram",
    alternateName: "IB Gram — IB & IGCSE Tutors in Gurugram (Gurgaon)",
    url: "https://www.ibgram.com/",
    logo: "https://www.ibgram.com/ibgramlogo.png",
    image: "https://www.ibgram.com/ibgramlogo.png",
    description:
      "IB Gram connects families with verified IB and IGCSE tutors for PYP, MYP, DP and IGCSE subjects across home, online and hybrid learning — based in Gurugram (Gurgaon) and serving families across India.",
    telephone: CONTACT.phoneTel,
    email: CONTACT.email,
    address: {
      "@type": "PostalAddress",
      streetAddress: `${CONTACT.addressLine1}, ${CONTACT.addressLine2}`,
      addressLocality: CONTACT.addressCity,
      addressRegion: CONTACT.addressState,
      postalCode: CONTACT.addressPostal,
      addressCountry: CONTACT.addressCountry,
    },
    hasMap: CONTACT.mapUrl,
    areaServed: [
      { "@type": "City", name: "Gurugram" },
      { "@type": "City", name: "Gurgaon" },
      "Delhi NCR",
      "India",
      "United Arab Emirates",
      "Singapore",
      "United Kingdom",
    ],
    priceRange: "₹₹",
    contactPoint: {
      "@type": "ContactPoint",
      telephone: CONTACT.phoneTel,
      email: CONTACT.email,
      contactType: "customer service",
      areaServed: "IN",
      availableLanguage: ["English", "Hindi"],
    },
    sameAs: [CONTACT.mapUrl, "https://www.ibgram.com/"],
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": "https://www.ibgram.com/#website",
    name: "IB Gram",
    url: "https://www.ibgram.com/",
    publisher: { "@id": "https://www.ibgram.com/#organization" },
  },
];

export default async function Home() {
  const [reviewItems, storyItems, faqItems, visibleTutors] = await Promise.all([
    getPublicHomepageReviews(),
    getPublicSuccessStories(),
    getPublicHomepageFaqs(),
    getVisibleTutorsForPage("/"),
  ]);

  // The same list FAQSection shows: the CMS questions when there are any, else its defaults.
  const shownFaqs = faqItems?.length ? faqItems : defaultHomeFaqs();

  return (
    <div className="flex flex-col min-h-screen">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(homepageJsonLd) }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          "@id": "https://www.ibgram.com/#faq",
          mainEntity: shownFaqs.map((faq) => ({
            "@type": "Question",
            name: faq.question,
            acceptedAnswer: { "@type": "Answer", text: faq.answer },
          })),
        }}
      />
      <Hero />
      <ResourcesGrid />
      <TrustIndicators />
      <div className="cv-auto-section">
        <CourseExplorer />
      </div>
      <div className="cv-auto-section">
        <TutorDiscovery tutors={visibleTutors ?? undefined} />
      </div>
      <div className="cv-auto-section">
        <CourseCards />
      </div>
      <div className="cv-auto-section">
        <ReviewsSection items={reviewItems ?? undefined} />
      </div>
      <div className="cv-auto-section">
        <SuccessStories items={storyItems ?? undefined} />
      </div>
      <div className="cv-auto-section">
        <SEOPlatformInfo />
      </div>
      <div className="cv-auto-section">
        <BlogInsights />
      </div>
      <div className="cv-auto-section">
        <GlobalReach />
      </div>
      <div className="cv-auto-section">
        <FAQSection items={faqItems ?? undefined} />
      </div>
    </div>
  );
}
