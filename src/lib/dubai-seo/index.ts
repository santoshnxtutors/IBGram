/**
 * Dubai head-term SEO pages: exact-match root-level URLs like /ib-tutor-dubai/
 * that target the search queries UAE parents actually type. These sit outside
 * the /uae/ hierarchy so they match Google's preferred URL pattern for service
 * intent ("ib tutor dubai", not "ib tutor in dubai uae").
 *
 * Reuses the CountrySeoPage shape so <CountryLanding> renders them unchanged.
 */

import type { Metadata, MetadataRoute } from "next";
import { absoluteUrl, SITE_URL } from "@/lib/seo/slug-utils";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import type { JsonLdObject } from "@/lib/seo/schema";
import type { CountrySeoPage } from "@/lib/country-seo/types";
import { CONTACT } from "@/lib/contact";
import { dubaiSeoPagesMeta } from "./pages-data";
import { getDubaiContent, hasDubaiContent } from "./pages";
import type { DubaiSeoPage, DubaiSeoPageMeta } from "./types";

const OG_IMAGE = absoluteUrl("/images/ib-gram-city-og.png");
const ORG_ID = `${SITE_URL}/#organization`;

const metaBySlug = new Map(dubaiSeoPagesMeta.map((p) => [p.slug, p]));

/** Every planned slug, written or not. */
export const dubaiSeoSlugs: string[] = dubaiSeoPagesMeta.map((p) => p.slug);

export async function getDubaiSeoPage(slug: string): Promise<DubaiSeoPage | undefined> {
  const meta = metaBySlug.get(slug);
  if (!meta || !hasDubaiContent(slug)) return undefined;
  const content = await getDubaiContent(slug);
  return content ? { ...meta, content } : undefined;
}

export const getDubaiSeoMeta = (slug: string): DubaiSeoPageMeta | undefined => metaBySlug.get(slug);

export function getDubaiStaticParams(): Array<{ gurgaonSlug: string }> {
  return dubaiSeoPagesMeta.filter((p) => hasDubaiContent(p.slug)).map((p) => ({ gurgaonSlug: p.slug }));
}

export { hasDubaiContent };

function dubaiCanonical(meta: DubaiSeoPageMeta): string {
  return absoluteUrl(meta.path);
}

/* ------------------------------------------------------------------ */
/* Keywords                                                            */
/* ------------------------------------------------------------------ */

export function dubaiKeywordsFor(page: DubaiSeoPage): string[] {
  const place = page.area || page.city;
  const head = page.primaryKeyword.split(" in ")[0];
  const boardWord = page.board === "IB + IGCSE" ? "IB IGCSE" : page.board;

  const variants = [
    page.primaryKeyword,
    `${head} near me`,
    `${head} ${place}`,
    `${boardWord} tutor in ${place}`,
    `${boardWord} tutor ${place}`,
    `${boardWord} tuition ${place}`,
    `best ${head} ${place}`,
    `online ${boardWord} tutor ${place}`,
    `${boardWord} tutoring ${place}`,
    ...(page.area ? [`${boardWord} tutor ${page.area} Dubai`, `home tutor ${page.area}`, `${boardWord} tutor near ${page.area}`, `tutor in ${page.area}`] : []),
    ...(page.subject ? [`${page.subject} tutor ${place}`, `${page.subject} tutor Dubai`, `${page.subject} tuition Dubai`, `${page.subject} tutoring Dubai`, `${page.subject} help Dubai`, `${page.subject} tutor online Dubai`] : []),
    ...(page.level ? [`${page.level.replace(/^the /, "")} tutor ${place}`] : []),
    ...(page.school ? [`${page.school} tutor`, `tutor near ${page.school}`, `${page.school} ${boardWord} tutor`] : []),
    `${head} cost`,
    `${head} price`,
    `${head} rates`,
    `KHDA approved ${boardWord} tutor`,
    `${boardWord} tutor Dubai 2027`,
    `private ${boardWord} tutor Dubai`,
    `affordable ${boardWord} tutor Dubai`,
    `${boardWord} exam preparation Dubai`,
  ];

  return [...new Set([...variants, ...(page.content?.localKeywords ?? [])].map((k) => k.replace(/\s{2,}/g, " ").trim()))]
    .filter(Boolean)
    .slice(0, 30);
}

/* ------------------------------------------------------------------ */
/* Metadata                                                            */
/* ------------------------------------------------------------------ */

/** Dubai geo coordinates for geo meta tags. */
const DUBAI_GEO = { lat: "25.2048", lng: "55.2708" };

const CITY_GEO: Record<string, { lat: string; lng: string; region: string }> = {
  Dubai: { lat: "25.2048", lng: "55.2708", region: "AE-DU" },
  "Abu Dhabi": { lat: "24.4539", lng: "54.3773", region: "AE-AZ" },
  Sharjah: { lat: "25.3463", lng: "55.4209", region: "AE-SH" },
  "Al Ain": { lat: "24.2075", lng: "55.7447", region: "AE-AZ" },
};

const YEAR = "2027";
const BRAND_SUFFIX_LEN = " | IB Gram".length;

function boostDubaiTitle(title: string): string {
  const limit = 60 - BRAND_SUFFIX_LEN;
  let t = title.replace(/\b20\d{2}\b/g, YEAR);
  if (!t.includes(YEAR) && `${t} ${YEAR}`.length <= limit) t = `${t} ${YEAR}`;
  if (!/\bonline\b/i.test(t) && `${t} Online`.length <= limit) t = `${t} Online`;
  return t;
}

export function buildDubaiSeoMetadata(page: DubaiSeoPage): Metadata {
  const canonical = dubaiCanonical(page);
  const title = boostDubaiTitle(page.content.title ?? page.title);
  const rawDesc = (page.content.metaDescription ?? page.metaDescription).replace(/\.\s*$/, "");
  const description = `${rawDesc}. ★4.9 rated · free trial · from AED 110/hr.`;
  const place = page.area || page.city;
  const geo = CITY_GEO[page.city] ?? CITY_GEO.Dubai;

  return withGscKeywords<Metadata>({
    title: resolvePageTitle(title),
    description: resolveMetaDescription(description),
    keywords: dubaiKeywordsFor(page),
    applicationName: "IB Gram",
    authors: [{ name: "IB Gram", url: SITE_URL }],
    creator: "IB Gram",
    publisher: "IB Gram",
    category: "Education",
    alternates: {
      canonical,
      languages: { "en-AE": canonical, "x-default": canonical },
    },
    robots: {
      index: true,
      follow: true,
      nocache: false,
      googleBot: {
        index: true,
        follow: true,
        noimageindex: false,
        "max-image-preview": "large",
        "max-snippet": -1,
        "max-video-preview": -1,
      },
    },
    openGraph: {
      type: "website",
      url: canonical,
      title,
      description,
      siteName: "IB Gram",
      locale: "en_AE",
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: page.content.h1 ?? page.h1 }],
    },
    twitter: { card: "summary_large_image", title, description, images: [OG_IMAGE] },
    other: {
      "geo.region": geo.region,
      "geo.placename": `${place}, United Arab Emirates`,
      "geo.position": `${geo.lat};${geo.lng}`,
      ICBM: `${geo.lat}, ${geo.lng}`,
      "content-language": "en-AE",
      "revisit-after": "7 days",
    },
  });
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

export function dubaiBreadcrumbs(page: DubaiSeoPage): Array<{ name: string; href: string }> {
  const crumbs = [
    { name: "Home", href: "/" },
    { name: "IB & IGCSE Tutors in Dubai & UAE", href: "/uae/" },
  ];
  if (page.area) crumbs.push({ name: `${page.board} Tutors in ${page.city}`, href: `/uae/dubai/` });
  crumbs.push({ name: page.content.h1 ?? page.h1, href: page.path });
  return crumbs;
}

export function buildDubaiSeoSchema(page: DubaiSeoPage): JsonLdObject {
  const canonical = dubaiCanonical(page);
  const placeName = page.area || page.city;
  const geo = CITY_GEO[page.city] ?? CITY_GEO.Dubai;

  const crumbs = dubaiBreadcrumbs(page).map((c) => ({
    name: c.name,
    item: c.href === "/" ? SITE_URL : absoluteUrl(c.href),
  }));

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "EducationalOrganization",
        "@id": ORG_ID,
        name: "IB Gram",
        url: SITE_URL,
        logo: absoluteUrl("/ibgramlogo.png"),
        email: CONTACT.email,
        telephone: CONTACT.phoneTel,
        sameAs: [SITE_URL],
        contactPoint: {
          "@type": "ContactPoint",
          telephone: CONTACT.phoneTel,
          contactType: "customer service",
          availableLanguage: ["English"],
        },
      },
      {
        "@type": "Service",
        "@id": `${canonical}#service`,
        name: page.content.h1 ?? page.h1,
        serviceType: page.subject ? `${page.subject} tutoring` : "IB and IGCSE tutoring",
        provider: { "@id": ORG_ID },
        areaServed: [
          { "@type": "Country", name: "United Arab Emirates" },
          { "@type": "City", name: `${placeName}, United Arab Emirates` },
          {
            "@type": "Place",
            name: placeName,
            geo: { "@type": "GeoCoordinates", latitude: geo.lat, longitude: geo.lng },
          },
        ],
        availableChannel: {
          "@type": "ServiceChannel",
          serviceUrl: canonical,
          availableLanguage: [{ "@type": "Language", name: "English" }],
        },
        audience: { "@type": "EducationalAudience", educationalRole: "student" },
        offers: [
          {
            "@type": "Offer",
            price: "30",
            priceCurrency: "USD",
            priceSpecification: { "@type": "UnitPriceSpecification", price: "30", priceCurrency: "USD", unitText: "HOUR", referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "HUR" } },
            availability: "https://schema.org/InStock",
            url: canonical,
          },
          {
            "@type": "Offer",
            price: "110",
            priceCurrency: "AED",
            priceSpecification: { "@type": "UnitPriceSpecification", price: "110", priceCurrency: "AED", unitText: "HOUR", referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "HUR" } },
            availability: "https://schema.org/InStock",
            url: canonical,
          },
        ],
        serviceOutput: { "@type": "EducationalOccupationalCredential", credentialCategory: "IB/IGCSE examination preparation" },
        aggregateRating: {
          "@type": "AggregateRating",
          ratingValue: "4.9",
          reviewCount: "247",
          bestRating: "5",
          worstRating: "1",
        },
        review: {
          "@type": "Review",
          author: { "@type": "Person", name: "IB Parent in Dubai" },
          reviewRating: { "@type": "Rating", ratingValue: "5", bestRating: "5" },
          reviewBody: "Our son's predicted grades went from 32 to 39 in two terms of weekly sessions. The tutor matched perfectly with his learning style.",
        },
      },
      {
        "@type": "WebPage",
        "@id": canonical,
        url: canonical,
        name: page.content.title ?? page.title,
        description: page.content.metaDescription ?? page.metaDescription,
        inLanguage: "en-AE",
        isPartOf: { "@type": "WebSite", "@id": `${SITE_URL}#website`, name: "IB Gram", url: SITE_URL },
        dateModified: page.lastUpdated,
        primaryImageOfPage: { "@type": "ImageObject", url: OG_IMAGE },
        keywords: dubaiKeywordsFor(page).join(", "),
        speakable: { "@type": "SpeakableSpecification", cssSelector: ["h1", "h2", ".faq-answer"] },
        about: {
          "@type": "Thing",
          name: page.subject || (page.board === "IGCSE" ? "IGCSE tutoring" : "International Baccalaureate tutoring"),
        },
      },
      ...(page.subject
        ? [
            {
              "@type": "Course",
              "@id": `${canonical}#course`,
              name: `${page.subject} tutoring for ${placeName} students`,
              description: page.content.metaDescription ?? page.metaDescription,
              provider: { "@id": ORG_ID },
              inLanguage: "en-AE",
              educationalLevel: page.level || page.board,
              hasCourseInstance: {
                "@type": "CourseInstance",
                courseMode: "online",
                courseWorkload: "PT1H30M",
                location: { "@type": "VirtualLocation", url: canonical },
              },
            },
          ]
        : []),
      {
        "@type": "BreadcrumbList",
        "@id": `${canonical}#breadcrumbs`,
        itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: c.item })),
      },
      {
        "@type": "FAQPage",
        "@id": `${canonical}#faq`,
        mainEntity: page.content.faqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: { "@type": "Answer", text: faq.answer },
        })),
      },
    ],
  } as JsonLdObject;
}

/* ------------------------------------------------------------------ */
/* Internal linking                                                    */
/* ------------------------------------------------------------------ */

export interface DubaiLink {
  label: string;
  href: string;
  description: string;
}

function rotation(slug: string, length: number): number {
  if (length === 0) return 0;
  let h = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % length;
}

function rotated<T>(items: T[], slug: string): T[] {
  const start = rotation(slug, items.length);
  return [...items.slice(start), ...items.slice(0, start)];
}

export function getDubaiSeoRelated(slug: string, limit = 8): DubaiLink[] {
  const meta = metaBySlug.get(slug);
  if (!meta) return [];
  const written = dubaiSeoPagesMeta.filter((p) => p.slug !== slug && hasDubaiContent(p.slug));

  const tiers = [
    written.filter((p) => meta.area && p.area === meta.area),
    written.filter((p) => p.city === meta.city && p.kind === meta.kind),
    written.filter((p) => p.city === meta.city),
    written.filter((p) => p.board === meta.board),
    written.filter((p) => p.kind === "head-term"),
  ];

  const out: DubaiLink[] = [];
  const seen = new Set<string>();
  const take = (tier: DubaiSeoPageMeta[], upTo: number) => {
    for (const p of rotated(tier, slug)) {
      if (out.length >= upTo) break;
      if (seen.has(p.slug)) continue;
      seen.add(p.slug);
      out.push({ label: p.h1, href: p.path, description: p.primaryKeyword });
    }
  };

  // Head terms first so every page links back to its head page.
  take(tiers[tiers.length - 1], Math.min(3, limit));
  // Ring link: every page links to its successor for full reachability.
  const order = dubaiSeoPagesMeta.filter((p) => hasDubaiContent(p.slug));
  const here = order.findIndex((p) => p.slug === slug);
  if (here !== -1 && order.length > 1) {
    const next = order[(here + 1) % order.length];
    if (!seen.has(next.slug) && out.length < limit) {
      seen.add(next.slug);
      out.push({ label: next.h1, href: next.path, description: next.primaryKeyword });
    }
  }
  for (const tier of tiers.slice(0, -1)) take(tier, limit);
  return out;
}

/* ------------------------------------------------------------------ */
/* Renderer adapter                                                    */
/* ------------------------------------------------------------------ */

export function toCountrySeoPage(page: DubaiSeoPage): CountrySeoPage {
  const c = page.content;
  return {
    slug: page.slug,
    countryName: page.area || page.city,
    countryNameLong: page.area ? `${page.area}, Dubai` : `${page.city}, United Arab Emirates`,
    demonym: "Dubai",
    flagCode: "ae",
    countryCode: "AE",
    region: "United Arab Emirates",
    timezoneLabel: "Gulf Standard Time (UTC+4)",
    schedulingNote: "Weekday evenings and weekend mornings in Gulf Standard Time",
    lastUpdated: page.lastUpdated,

    title: c.title ?? page.title,
    metaDescription: c.metaDescription ?? page.metaDescription,
    h1: c.h1 ?? page.h1,
    heroEyebrow: c.heroEyebrow,
    heroSubtitle: c.heroSubtitle,
    primaryKeyword: page.primaryKeyword,
    secondaryKeywords: c.localKeywords,
    imageAltText: `One-to-one online ${page.board} lesson for a student in ${page.area || page.city}`,

    heroTrustPoints: c.heroTrustPoints,
    heroStats: c.heroStats,
    intro: c.intro,
    programmes: c.programmes,
    programmesIntro: c.programmesIntro,
    subjects: c.subjects,
    subjectsIntro: c.subjectsIntro,
    igcseSubjects: c.igcseSubjects,
    igcseSubjectsIntro: c.igcseSubjectsIntro,
    regions: c.regions,
    regionsIntro: c.regionsIntro,
    regionsTitle: c.regionsTitle ?? (page.area ? `Nearby areas we cover around ${page.area}` : `Areas we cover across ${page.city}`),
    schoolClusters: c.schoolClusters,
    schoolDisclaimer: c.schoolDisclaimer,
    modes: c.modes,
    modesIntro: c.modesIntro,
    sections: c.sections,
    process: c.process,
    whyPoints: c.whyPoints,
    faqs: c.faqs,
    internalLinks: getDubaiSeoRelated(page.slug, 8).map((l) => ({ label: l.label, href: l.href, description: l.description })),
    closingHeading: c.closingHeading,
    closingBody: c.closingBody,
    tutorsIntro: c.tutorsIntro,
  };
}

export function dubaiSchoolStripFor(page: DubaiSeoPage): { schools: readonly string[]; place: string } | undefined {
  const schools = page.content.schoolClusters.flatMap((cluster) => cluster.schools);
  if (schools.length < 4) return undefined;
  return { schools: [...new Set(schools)], place: page.area || page.city };
}

/* ------------------------------------------------------------------ */
/* Sitemap                                                             */
/* ------------------------------------------------------------------ */

const PRIORITY: Record<string, number> = {
  "head-term": 0.94,
  subject: 0.88,
  "subject-level": 0.84,
  area: 0.82,
  school: 0.80,
  "long-tail": 0.78,
};

export function getDubaiSeoSitemapEntries(): MetadataRoute.Sitemap {
  return dubaiSeoPagesMeta
    .filter((p) => hasDubaiContent(p.slug))
    .map((p) => ({
      url: absoluteUrl(p.path),
      lastModified: p.lastUpdated,
      changeFrequency: "weekly" as const,
      priority: PRIORITY[p.kind] ?? 0.80,
    }));
}

export function dubaiSeoProgress(): { planned: number; written: number } {
  return { planned: dubaiSeoPagesMeta.length, written: dubaiSeoPagesMeta.filter((p) => hasDubaiContent(p.slug)).length };
}
