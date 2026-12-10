import { canonicalPath } from "@/lib/seo/canonical";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import type { CourseSubjectContent } from "./subject-content";

/**
 * Renders a static CourseSubjectContent entry through the same GeneratedPageRenderer
 * layout the DB/compiled course pages use, so a page written in the static module (IB Arts
 * and the four IB programme course catalogues) does not land on a visually different template.
 */

/** `label` is the anchor text after the curriculum name: "IB Mathematics tutors". */
const SIBLING_LINKS: { slug: string; label: string }[] = [
  { slug: "mathematics", label: "Mathematics tutors" },
  { slug: "sciences", label: "Sciences tutors" },
  // The live slug. /courses/<curriculum>/individuals/ 308s here, and a link should not go through a redirect.
  { slug: "individuals-and-societies", label: "Individuals & Societies tutors" },
  { slug: "english", label: "English tutors" },
  { slug: "language", label: "Language tutors" },
  { slug: "arts", label: "Arts tutors" },
];

/** The IB programme course catalogues under /courses/ib/. IB only - IGCSE has no programmes. */
const IB_PROGRAMME_LINKS: { slug: string; label: string }[] = [
  { slug: "pyp", label: "PYP subjects and units of inquiry" },
  { slug: "myp", label: "MYP courses by subject group" },
  { slug: "dp", label: "DP subjects by group" },
  { slug: "cp", label: "CP courses and core" },
];

type CourseLink = GeneratedSeoPage["internalLinks"][number];

function courseLink(pageId: string, targetUrl: string, anchorText: string): CourseLink {
  const targetPageId = `IBG${targetUrl.replace(/[^a-z0-9]+/gi, "_").replace(/_$/, "")}`.toUpperCase();
  return {
    // Keyed on the target, so it cannot collide with a stored page's own "<pageId>_L<n>" ids.
    linkId: `${pageId}_TO_${targetPageId}`,
    sourcePageId: pageId,
    targetPageId,
    targetUrl,
    anchorText,
    linkContext: "Related course page in the same curriculum.",
    linkType: "related",
    priority: "medium",
    followStatus: "follow",
    isCrawlable: true,
    linkStatus: "active",
  };
}

/** The other subject groups in the curriculum and, for IB, the four programme course catalogues. */
function siblingCourseLinks(pageId: string, curriculumSlug: string, subjectSlug: string): CourseLink[] {
  const curriculumLabel = curriculumSlug === "igcse" ? "IGCSE" : "IB";
  // IB only: /courses/igcse/dp/ redirects, and a link to a redirect is worse than no link.
  const siblings = curriculumSlug === "ib" ? [...SIBLING_LINKS, ...IB_PROGRAMME_LINKS] : SIBLING_LINKS;
  return siblings
    .filter((item) => item.slug !== subjectSlug)
    .map((item) => courseLink(pageId, `/courses/${curriculumSlug}/${item.slug}/`, `${curriculumLabel} ${item.label}`));
}

/**
 * Stored and DB course pages carry their own internalLinks, and those never included the
 * sibling list - it was only emitted by pages rendered from the static module (IB Arts and
 * the four catalogues). That left /courses/igcse/arts/, which has no stored page of its own,
 * with no inbound link at all, and the catalogues with one. Appends the siblings a page lacks.
 */
export function withSiblingCourseLinks(page: GeneratedSeoPage, curriculum: string, subject: string): GeneratedSeoPage {
  // The sibling pages exist under these two curricula only; any other path keeps its stored links.
  if (!/^(ib|igcse)$/i.test(curriculum)) return page;
  const have = new Set(page.internalLinks.map((link) => canonicalPath(link.targetUrl)));
  const missing = siblingCourseLinks(page.pageId, curriculum.toLowerCase(), subject.toLowerCase()).filter(
    (link) => !have.has(link.targetUrl),
  );
  return missing.length > 0 ? { ...page, internalLinks: [...page.internalLinks, ...missing] } : page;
}

function countWords(parts: string[]): number {
  return parts.join(" ").split(/\s+/).filter(Boolean).length;
}

export function courseContentToGeneratedPage(
  curriculum: string,
  subject: string,
  content: CourseSubjectContent,
): GeneratedSeoPage {
  const curriculumSlug = curriculum.toLowerCase();
  const subjectSlug = subject.toLowerCase();
  const path = `/courses/${curriculumSlug}/${subjectSlug}/`;
  const url = absoluteUrl(path);
  const pageId = `IBG_COURSES_${curriculumSlug}_${subjectSlug}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  const curriculumLabel = curriculumSlug === "igcse" ? "IGCSE" : "IB";
  // "The Arts" would read as "IB The Arts" in every generated heading.
  const focus = `${curriculumLabel} ${content.subjectLabel.replace(/^The\s+/i, "")}`;
  const [para1, para2, para3, para4] = content.introParagraphs;

  const fallbackBlocks: GeneratedSeoPage["contentBlocks"] = [
    {
      type: "subjects",
      heading: `Inside ${focus}: what tutoring actually covers`,
      body: para2 ?? para1 ?? "",
      items: content.syllabusTracks.map((track) => `${track.name} — ${track.body}`),
    },
    {
      // "intro" is unclaimed by a dedicated section, so it renders as a plain
      // heading + prose + points block. "matching_process" is claimed but never drawn.
      type: "intro",
      heading: `How ${focus} sessions are planned`,
      body: para3 ?? para1 ?? "",
      items: content.studyApproach.map((item) => `${item.title} — ${item.body}`),
    },
    {
      type: "local_areas",
      heading: `Where ${focus} tutors are matched`,
      body:
        para4 ??
        `Tutor density differs by city, so matching balances subject fit against travel. Online and hybrid plans cover families outside the strongest in-person clusters without trading down on subject depth.`,
      items: content.cityNotes.map((note) => `${note.city} — ${note.body}`),
    },
    {
      type: "trust",
      heading: `What families say about ${focus} tutoring`,
      body:
        "Reviews are shared as written by families, with no score guarantees attached. Tutoring changes how a student works; it does not promise a grade, and no tutor should claim otherwise.",
      items: content.reviews.map((review) => `“${review.quote}” — ${review.label}, ${review.location}`),
    },
  ];
  // Purpose-written blocks render in the same layout as the compiled pages; the
  // derived blocks above are the fallback for subjects that do not have them yet.
  const contentBlocks = (content.pageBlocks ?? fallbackBlocks).filter(
    (block) => block.body || block.items.length > 0,
  );

  const internalLinks: GeneratedSeoPage["internalLinks"] = [
    ...siblingCourseLinks(pageId, curriculumSlug, subjectSlug),
    ...(content.relatedLinks ?? []).map((link) => courseLink(pageId, link.href, link.label)),
  ];

  return {
    pageId,
    pageType: "subject",
    status: "published",
    indexFlag: "index",
    canonicalUrl: url,
    slug: subjectSlug,
    cityName: "Global",
    citySlug: "india",
    primaryKeyword: `${focus} tutors`,
    secondaryKeywords: content.metaKeywords,
    serviceFocus: focus,
    // Empty for IGCSE, so the trust bar reads "IB & IGCSE support" and not "PYP, MYP, DP support".
    programmes: curriculumSlug === "igcse" ? [] : ["PYP", "MYP", "DP"],
    subjects: [focus],
    tutoringModes: ["home", "online", "hybrid"],
    premiumAreas: [],
    nearbyAreas: [],
    nearbyCities: content.cityNotes.map((note) => note.city),
    schoolsMentioned: [],
    metaTitle: content.metaTitle,
    metaDescription: content.metaDescription,
    ogTitle: content.metaTitle,
    ogDescription: content.metaDescription,
    ogImage: absoluteUrl("/images/ib-gram-city-og.png"),
    twitterTitle: content.metaTitle,
    twitterDescription: content.metaDescription,
    breadcrumbTitle: focus,
    h1: content.pageTitle,
    // The hero already carries pageTitle as the H1; the intro section needs its own line.
    heroTitle: content.introHeading ?? `${focus} Tutoring, Built Around Your Syllabus`,
    heroSubtitle: content.heroSummary,
    introSummary: para1 ?? content.heroSummary,
    contentBlocks,
    faqs: content.faqs,
    internalLinks,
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
          about: [{ "@type": "Thing", name: focus }],
        },
        {
          "@type": "BreadcrumbList",
          "@id": `${url}#breadcrumb`,
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
            { "@type": "ListItem", position: 2, name: "Courses", item: absoluteUrl("/courses/") },
            { "@type": "ListItem", position: 3, name: focus, item: url },
          ],
        },
        {
          "@type": "EducationalOrganization",
          "@id": absoluteUrl("/#organization"),
          name: "IB Gram",
          url: absoluteUrl("/"),
          logo: absoluteUrl("/logo-512.png"),
          email: "support@ibgram.com",
        },
        {
          "@type": "Service",
          "@id": `${url}#service`,
          name: `${focus} tutors`,
          serviceType: `${curriculumLabel} tutoring`,
          provider: { "@id": absoluteUrl("/#organization") },
          areaServed: [{ "@type": "Place", name: "Global" }],
          audience: { "@type": "EducationalAudience", educationalRole: "student" },
          educationalLevel: content.educationalLevel ?? "Grade 6 to Grade 12",
          description: content.metaDescription,
          hasOfferCatalog: {
            "@type": "OfferCatalog",
            name: `${focus} courses`,
            itemListElement: content.syllabusTracks.map((track) => ({
              "@type": "Offer",
              itemOffered: { "@type": "Course", name: track.name },
            })),
          },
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
      wordCount: countWords([
        content.heroSummary,
        ...content.introParagraphs,
        ...contentBlocks.flatMap((block) => [block.body, ...block.items]),
        ...content.faqs.flatMap((faq) => [faq.question, faq.answer]),
        content.ctaCopy,
      ]),
      uniquenessScore: 98,
      localDepthScore: 70,
      seoScore: 92,
      readabilityScore: 84,
      internalLinkScore: 75,
      duplicateRisk: "low",
      recommendedIndexFlag: "index",
      warnings: [],
    },
    finalCta: content.ctaCopy,
    schoolDisclaimer:
      "IB Gram is an independent tutoring platform and is not officially affiliated with the IB Organization, Cambridge International or Pearson Edexcel.",
    lastUpdated: new Date().toISOString().slice(0, 10),
  };
}
