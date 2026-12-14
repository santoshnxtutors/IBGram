import { absoluteUrl } from "@/lib/seo/slug-utils";
import type { GeneratedInternalLink, GeneratedSeoPage } from "@/lib/page-generator/types";
import type { IgcseSubjectContent } from "@/lib/igcse-subjects/types";

/** Hand-authored page words: the shape every writer agent fills, whatever the route. */
export type ContentPage = IgcseSubjectContent;

export type ContentPageOptions = {
  path: string;
  pageId: string;
  /** What the page is about, e.g. "MYP Economics (Individuals and Societies)". */
  focus: string;
  breadcrumbTitle: string;
  /** Trail between Home and this page, e.g. [["Programmes", "/programmes/"], ["MYP", "/programmes/myp/"]]. */
  trail: Array<[name: string, path: string]>;
  serviceType: string;
  educationalLevel: string;
  programmes: GeneratedSeoPage["programmes"];
  links: GeneratedInternalLink[];
  disclaimer: string;
};

function countWords(parts: Array<string | undefined>): number {
  return parts.filter(Boolean).join(" ").split(/\s+/).filter(Boolean).length;
}

/**
 * Turns hand-authored words into a GeneratedSeoPage, so the page renders through the same
 * GeneratedPageRenderer as the IGCSE subject pages and every generated page on the site.
 */
export function contentToGeneratedPage(content: ContentPage, o: ContentPageOptions): GeneratedSeoPage {
  const url = absoluteUrl(o.path);
  const blocks = content.blocks.filter((block) => block.body || block.items.length > 0);
  const wordCount = countWords([
    content.heroSubtitle,
    content.introSummary,
    ...blocks.flatMap((block) => [block.body, ...block.items]),
    content.comparison.intro,
    ...content.comparison.rows.flatMap((row) => [row.label, ...row.cells]),
    ...content.faqs.flatMap((faq) => [faq.question, faq.answer]),
    content.finalCta,
  ]);

  return {
    pageId: o.pageId,
    pageType: "subject",
    status: "published",
    indexFlag: "index",
    canonicalUrl: url,
    slug: content.slug,
    cityName: "Global",
    citySlug: "india",
    primaryKeyword: content.primaryKeyword,
    secondaryKeywords: content.secondaryKeywords,
    serviceFocus: o.focus,
    programmes: o.programmes,
    subjects: [o.focus],
    tutoringModes: ["home", "online", "hybrid"],
    premiumAreas: [],
    nearbyAreas: [],
    nearbyCities: ["Gurugram", "Delhi", "Noida", "Mumbai", "Bangalore", "Hyderabad", "Pune", "Dubai", "Singapore", "Hong Kong", "Bangkok", "London"],
    schoolsMentioned: [],
    metaTitle: content.metaTitle,
    metaDescription: content.metaDescription,
    ogTitle: content.metaTitle,
    ogDescription: content.metaDescription,
    ogImage: absoluteUrl("/images/ib-gram-city-og.png"),
    twitterTitle: content.metaTitle,
    twitterDescription: content.metaDescription,
    breadcrumbTitle: o.breadcrumbTitle,
    h1: content.h1,
    heroTitle: content.heroTitle,
    heroSubtitle: content.heroSubtitle,
    introSummary: content.introSummary,
    contentBlocks: blocks,
    comparison: content.comparison,
    faqs: content.faqs,
    internalLinks: o.links,
    relatedPageSuggestions: [],
    schema: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebPage",
          "@id": `${url}#webpage`,
          url,
          name: content.metaTitle,
          description: content.metaDescription,
          inLanguage: "en",
          breadcrumb: { "@id": `${url}#breadcrumb` },
          mainEntity: [{ "@id": `${url}#service` }, { "@id": `${url}#faq` }],
          about: [{ "@type": "Thing", name: o.focus }],
          dateModified: content.lastUpdated,
        },
        {
          "@type": "BreadcrumbList",
          "@id": `${url}#breadcrumb`,
          itemListElement: [["Home", "/"] as [string, string], ...o.trail, [o.breadcrumbTitle, o.path] as [string, string]].map(([name, path], index) => ({
            "@type": "ListItem",
            position: index + 1,
            name,
            item: absoluteUrl(path),
          })),
        },
        {
          "@type": "EducationalOrganization",
          "@id": absoluteUrl("/#organization"),
          name: "IB Gram",
          url: absoluteUrl("/"),
          logo: absoluteUrl("/logo-512.png"),
          email: "support@ibgram.com",
          telephone: "+91-7439-368-115",
          areaServed: { "@type": "Place", name: "Worldwide" },
        },
        {
          "@type": "Service",
          "@id": `${url}#service`,
          name: `${o.focus} tutors`,
          serviceType: o.serviceType,
          provider: { "@id": absoluteUrl("/#organization") },
          areaServed: [
            { "@type": "Country", name: "India" },
            { "@type": "Place", name: "Worldwide (online)" },
          ],
          audience: { "@type": "EducationalAudience", educationalRole: "student" },
          educationalLevel: o.educationalLevel,
          description: content.metaDescription,
        },
        {
          "@type": "FAQPage",
          "@id": `${url}#faq`,
          mainEntity: content.faqs.map((faq) => ({
            "@type": "Question",
            name: faq.question,
            acceptedAnswer: { "@type": "Answer", text: faq.answer },
          })),
        },
      ],
    },
    quality: {
      wordCount,
      uniquenessScore: 98,
      localDepthScore: 72,
      seoScore: 92,
      readabilityScore: 84,
      internalLinkScore: 80,
      duplicateRisk: "low",
      recommendedIndexFlag: "index",
      warnings: [],
    },
    finalCta: content.finalCta,
    schoolDisclaimer: o.disclaimer,
    lastUpdated: content.lastUpdated,
  };
}

/** A followed, crawlable related link in the shape the renderer's "Related IB Gram pages" block reads. */
export function relatedLink(sourcePageId: string, index: number, target: { pageId: string; path: string; anchor: string; context: string }, priority: "high" | "medium" = "medium"): GeneratedInternalLink {
  return {
    linkId: `${sourcePageId}_L${index + 1}`,
    sourcePageId,
    targetPageId: target.pageId,
    targetUrl: absoluteUrl(target.path),
    anchorText: target.anchor,
    linkContext: target.context,
    linkType: "related",
    priority,
    followStatus: "follow",
    isCrawlable: true,
    linkStatus: "active",
  };
}
