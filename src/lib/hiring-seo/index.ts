import type { Metadata, MetadataRoute } from "next";
import { absoluteUrl, SITE_URL } from "@/lib/seo/slug-utils";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { resolveMetaDescription } from "@/lib/seo/meta-description";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import type { JsonLdObject } from "@/lib/seo/schema";
import type { HiringPage, HiringPageMeta, HiringPageContent, RegistryEntry } from "./types";
import pagesDataJson from "./pages-data.json";
import registryJson from "./registry.json";

const pagesData = pagesDataJson as HiringPageMeta[];
const registry = registryJson as RegistryEntry[];

const OG_IMAGE = absoluteUrl("/images/ib-gram-city-og.png");
const ORG_ID = `${SITE_URL}/#organization`;

const COUNTRY_NAMES: Record<string, string> = {
  IN: "India", GB: "United Kingdom", US: "United States", AE: "United Arab Emirates",
  CA: "Canada", AU: "Australia", SG: "Singapore", HK: "Hong Kong", IE: "Ireland",
  NZ: "New Zealand", NL: "Netherlands", CH: "Switzerland", DE: "Germany", FR: "France",
  ES: "Spain", SA: "Saudi Arabia", QA: "Qatar", MY: "Malaysia", ZA: "South Africa",
  LK: "Sri Lanka", IT: "Italy", JP: "Japan", KE: "Kenya", EG: "Egypt", BH: "Bahrain",
  PK: "Pakistan", BE: "Belgium", SE: "Sweden", DK: "Denmark", NO: "Norway", FI: "Finland",
  PT: "Portugal", AT: "Austria", PL: "Poland", CZ: "Czech Republic", KR: "South Korea",
  TH: "Thailand", ID: "Indonesia", PH: "Philippines", VN: "Vietnam", NG: "Nigeria",
  MX: "Mexico", BR: "Brazil", AR: "Argentina", CO: "Colombia", CL: "Chile", PE: "Peru",
  EC: "Ecuador", CR: "Costa Rica", PA: "Panama", UY: "Uruguay", GR: "Greece", HU: "Hungary",
  RO: "Romania", HR: "Croatia", BG: "Bulgaria", SK: "Slovakia", SI: "Slovenia", LT: "Lithuania",
  LV: "Latvia", EE: "Estonia", LU: "Luxembourg", MT: "Malta", CY: "Cyprus", IS: "Iceland",
  TW: "Taiwan", CN: "China", KH: "Cambodia", MM: "Myanmar", LA: "Laos", MN: "Mongolia",
  NP: "Nepal", BD: "Bangladesh", UZ: "Uzbekistan", KZ: "Kazakhstan", GH: "Ghana",
  TZ: "Tanzania", UG: "Uganda", ET: "Ethiopia", MA: "Morocco", TN: "Tunisia", SN: "Senegal",
  CI: "Ivory Coast", MZ: "Mozambique", ZM: "Zambia", ZW: "Zimbabwe", BW: "Botswana",
  NA: "Namibia", MU: "Mauritius", RW: "Rwanda", JO: "Jordan", OM: "Oman", KW: "Kuwait",
  LB: "Lebanon", TR: "Turkey", IL: "Israel",
};

const metaBySlug = new Map(pagesData.map((p) => [p.slug, p]));
const metaByPath = new Map(pagesData.map((p) => [p.path, p]));
const registryBySlug = new Map(registry.map((r) => [r.slug, r]));

export const hiringPageSlugs: string[] = pagesData.map((p) => p.slug);

export function getHiringPageMeta(slug: string): HiringPageMeta | undefined {
  return metaBySlug.get(slug);
}

export function resolveHiringPath(segments: string[]): HiringPageMeta | undefined {
  const joined = segments.join("/");
  const path = joined ? `/tutor-jobs/${joined}/` : "/tutor-jobs/";
  return metaByPath.get(path);
}

const contentIndex: Record<string, boolean> = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("./pages/index.json") as Record<string, boolean>;
  } catch {
    return {};
  }
})();

export function hasHiringContent(slug: string): boolean {
  return !!contentIndex[slug];
}

export async function getHiringPage(slug: string): Promise<HiringPage | undefined> {
  const meta = metaBySlug.get(slug);
  if (!meta) return undefined;
  if (!hasHiringContent(slug)) return undefined;
  try {
    const content: HiringPageContent = (await import(`./pages/${slug}.json`)).default;
    return { ...meta, content };
  } catch {
    return undefined;
  }
}

export function getHiringStaticParams(): Array<{ path: string[] }> {
  return pagesData.filter((p) => hasHiringContent(p.slug)).map((p) => ({ path: p.segments }));
}

export function getRegistryEntry(slug: string): RegistryEntry | undefined {
  return registryBySlug.get(slug);
}

export function isRoleOpen(slug: string): boolean {
  const entry = registryBySlug.get(slug);
  return entry?.status === "open";
}

function hiringCanonical(meta: HiringPageMeta): string {
  return absoluteUrl(meta.path);
}

export function buildHiringMetadata(meta: HiringPageMeta): Metadata {
  const canonical = hiringCanonical(meta);
  return withGscKeywords<Metadata>({
    title: resolvePageTitle(meta.title),
    description: resolveMetaDescription(meta.metaDescription),
    alternates: { canonical },
    robots: {
      index: true,
      follow: true,
      googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 },
    },
    openGraph: {
      type: "website",
      url: canonical,
      title: meta.title,
      description: meta.metaDescription,
      siteName: "IB Gram",
      locale: meta.ogLocale,
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: meta.h1 }],
    },
    twitter: { card: "summary_large_image", title: meta.title, description: meta.metaDescription, images: [OG_IMAGE] },
  });
}

export function buildHiringSchema(page: HiringPage): JsonLdObject {
  const canonical = hiringCanonical(page);
  const reg = registryBySlug.get(page.slug);
  const isLeaf = page.pageType === "leaf" || page.pageType === "india-leaf" || page.pageType === "city-leaf";
  const isOpen = reg?.status === "open";

  const graph: JsonLdObject[] = [
    {
      "@type": "EducationalOrganization",
      "@id": ORG_ID,
      name: "IB Gram",
      url: SITE_URL,
      description: "IB Gram matches IB and IGCSE students with subject-specialist tutors for online, home and hybrid lessons.",
    },
    {
      "@type": "WebPage",
      "@id": `${canonical}#webpage`,
      url: canonical,
      name: page.title,
      description: page.metaDescription,
      inLanguage: page.hreflangCode?.replace("-", "_") ?? "en",
      isPartOf: { "@id": `${SITE_URL}/#website` },
      about: { "@id": ORG_ID },
      abstract: page.content.shortAnswer,
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${canonical}#breadcrumb`,
      itemListElement: buildBreadcrumb(page),
    },
  ];

  // JobPosting only on open leaf pages
  if (isLeaf && isOpen && reg) {
    const isHome = page.city && page.pageType === "india-leaf";
    const jobPosting: JsonLdObject = {
      "@type": "JobPosting",
      "@id": `${canonical}#job`,
      title: `Online ${page.roleName ?? "IB/IGCSE"} Tutor`,
      description: page.content.opening.paragraphs.map((p) => `<p>${p}</p>`).join(""),
      datePosted: reg.datePosted,
      validThrough: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      employmentType: ["CONTRACTOR", "PART_TIME"],
      hiringOrganization: {
        "@type": "Organization",
        "@id": ORG_ID,
        name: "IB Gram",
        sameAs: SITE_URL,
        url: SITE_URL,
      },
      directApply: true,
      identifier: { "@type": "PropertyValue", name: "IB Gram", value: reg.identifier },
      industry: "Education",
      occupationalCategory: "25-3041.00 Tutors",
      educationRequirements: { "@type": "EducationalOccupationalCredential", credentialCategory: "bachelor degree" },
      experienceRequirements: { "@type": "OccupationalExperienceRequirements", monthsOfExperience: 24 },
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "USD",
        value: { "@type": "QuantitativeValue", minValue: 15, maxValue: 80, unitText: "HOUR" },
      },
      url: canonical,
    };

    jobPosting.jobLocationType = "TELECOMMUTE";
    const cc = page.countryCode ?? "IN";
    jobPosting.applicantLocationRequirements = {
      "@type": "Country",
      name: COUNTRY_NAMES[cc] ?? cc,
    };

    if (isHome || page.pageType === "city-leaf") {
      const cityName = page.city ? page.city.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : "";
      jobPosting.jobLocation = {
        "@type": "Place",
        address: {
          "@type": "PostalAddress",
          addressLocality: cityName,
          addressRegion: cityName,
          addressCountry: COUNTRY_NAMES[cc] ?? cc,
        },
      };
    }

    graph.push(jobPosting);
  }

  // FAQPage for AI engines (no rich result since May 2026)
  if (page.content.faqs.length > 0) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${canonical}#faq`,
      mainEntity: page.content.faqs.map((faq) => ({
        "@type": "Question",
        name: faq.question,
        acceptedAnswer: { "@type": "Answer", text: faq.answer },
      })),
    });
  }

  // Hubs get ItemList
  if (!isLeaf) {
    const children = pagesData.filter((p) => {
      if (page.pageType === "master-hub") return p.pageType === "country-hub" || p.pageType === "india-hub";
      if (page.pageType === "country-hub") return p.country === page.country && (p.pageType === "leaf" || p.pageType === "programme-hub");
      if (page.pageType === "programme-hub") return p.country === page.country && p.programme === page.programme && p.pageType === "leaf";
      if (page.pageType === "subject-hub") return p.roleSlug === page.roleSlug && p.pageType === "leaf";
      if (page.pageType === "india-hub") return p.country === "india" && p.pageType !== "india-hub";
      if (page.pageType === "india-city-hub") return p.city === page.city && p.pageType === "india-leaf";
      if (page.pageType === "city-hub") return p.city === page.city && p.pageType === "city-leaf";
      return false;
    });
    graph.push({
      "@type": "CollectionPage",
      "@id": `${canonical}#collection`,
      mainEntity: {
        "@type": "ItemList",
        itemListElement: children.slice(0, 100).map((child, i) => ({
          "@type": "ListItem",
          position: i + 1,
          url: absoluteUrl(child.path),
          name: child.h1,
        })),
      },
    });
  }

  return { "@context": "https://schema.org", "@graph": graph };
}

function buildBreadcrumb(page: HiringPageMeta): JsonLdObject[] {
  const items: JsonLdObject[] = [
    { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
    { "@type": "ListItem", position: 2, name: "Tutor Jobs", item: absoluteUrl("/tutor-jobs/") },
  ];
  if (page.country && page.country !== "india") {
    const countryName = page.country.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    items.push({ "@type": "ListItem", position: 3, name: countryName, item: absoluteUrl(`/tutor-jobs/${page.country}/`) });
    if (page.city) {
      const cityName = page.city.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      items.push({ "@type": "ListItem", position: 4, name: cityName, item: absoluteUrl(`/tutor-jobs/${page.country}/${page.city}/`) });
      if (page.roleName) items.push({ "@type": "ListItem", position: 5, name: page.roleName, item: absoluteUrl(page.path) });
    } else if (page.roleName) items.push({ "@type": "ListItem", position: 4, name: page.roleName, item: absoluteUrl(page.path) });
    else if (page.programme) items.push({ "@type": "ListItem", position: 4, name: page.programme.toUpperCase(), item: absoluteUrl(page.path) });
  } else if (page.country === "india") {
    items.push({ "@type": "ListItem", position: 3, name: "India", item: absoluteUrl("/tutor-jobs/india/") });
    if (page.city) {
      items.push({ "@type": "ListItem", position: 4, name: page.city.charAt(0).toUpperCase() + page.city.slice(1), item: absoluteUrl(`/tutor-jobs/india/${page.city}/`) });
      if (page.roleName) items.push({ "@type": "ListItem", position: 5, name: page.roleName, item: absoluteUrl(page.path) });
    } else if (page.roleName) {
      items.push({ "@type": "ListItem", position: 4, name: page.roleName, item: absoluteUrl(page.path) });
    }
  } else if (page.roleSlug) {
    items.push({ "@type": "ListItem", position: 3, name: page.roleName ?? page.roleSlug, item: absoluteUrl(page.path) });
  }
  return items;
}

export function getHiringSitemapEntries(): MetadataRoute.Sitemap {
  return pagesData
    .filter((p) => hasHiringContent(p.slug))
    .map((p) => ({
      url: absoluteUrl(p.path),
      lastModified: new Date().toISOString().slice(0, 10),
      changeFrequency: "weekly" as const,
      priority: p.pageType.includes("hub") ? 0.8 : 0.7,
    }));
}

export function getAllHiringPages(): HiringPageMeta[] {
  return pagesData;
}
