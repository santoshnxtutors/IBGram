import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import { getVisibleTutorsForPage } from "@/lib/cms/tutor-visibility";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { resolvePageTitle } from "@/lib/seo/page-title";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import CoursePageClient from "./course-page-client";
import { CourseTutorSection } from "./course-tutor-section";
import { getCourseSubjectContent, getProgrammeCatalogueContent } from "./subject-content";
import { courseContentToGeneratedPage, withSiblingCourseLinks } from "./subject-content-page";

export const revalidate = 3600;
export const dynamicParams = true;

type CourseProps = { params: Promise<{ curriculum: string; subject: string }> };

function pathFor(curriculum: string, subject: string) {
  return `/courses/${curriculum.toLowerCase()}/${subject.toLowerCase()}/`;
}

// A DB-backed course page is only preferred over the static content module when
// it actually carries editorial content. Stub rows (the old auto-seeded ones
// with cityName: "Ib", no FAQs and almost no body) should fall through to the
// rich SubjectPageView instead of rendering a near-empty templated layout.
function isRichDbPage(page: GeneratedSeoPage): boolean {
  const wordCount = page.quality?.wordCount ?? 0;
  const hasFaqs = (page.faqs?.length ?? 0) >= 4;
  const hasBlocks = (page.contentBlocks?.length ?? 0) >= 3;
  return wordCount >= 800 && hasFaqs && hasBlocks;
}

export async function generateMetadata({ params }: CourseProps): Promise<Metadata> {
  const { curriculum, subject } = await params;
  // /courses/ib/{pyp,myp,dp,cp}/ are course catalogues from the static module. They skip the
  // database and the store, whose copy of the same path canonicalises to /programmes/<x>/.
  const isCatalogue = getProgrammeCatalogueContent(curriculum, subject) !== null;
  const dbPage = isCatalogue ? null : await getDbGeneratedSeoPageByPath(pathFor(curriculum, subject), ["subject"]);
  if (dbPage && isRichDbPage(dbPage)) return buildGeneratedMetadata(dbPage);
  const localPage = isCatalogue ? undefined : getGeneratedPageForRoute(pathFor(curriculum, subject), ["subject", "programme"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const content = getCourseSubjectContent(curriculum, subject);
  if (content) {
    return withGscKeywords<Metadata>({
      title: resolvePageTitle(content.metaTitle),
      description: content.metaDescription,
      keywords: content.metaKeywords,
      alternates: { canonical: pathFor(curriculum, subject) },
      robots: { index: true, follow: true },
      openGraph: {
        type: "article",
        url: absoluteUrl(pathFor(curriculum, subject)),
        title: content.metaTitle,
        description: content.metaDescription,
        siteName: "IB Gram",
        images: [{ url: absoluteUrl("/images/ib-gram-city-og.png"), alt: content.metaTitle }],
      },
      twitter: {
        card: "summary_large_image",
        title: content.metaTitle,
        description: content.metaDescription,
        images: [absoluteUrl("/images/ib-gram-city-og.png")],
      },
    });
  }

  return withGscKeywords<Metadata>({
    title: `${subject.replace(/-/g, " ")} tutor (${curriculum.toUpperCase()})`,
    description: `Verified ${curriculum.toUpperCase()} ${subject.replace(/-/g, " ")} tutors with home, online and hybrid options.`,
    alternates: { canonical: pathFor(curriculum, subject) },
    // Without these the page shared as the homepage: the root layout's og:url and og:title.
    // Title and description are left out so Next fills them from the two fields above.
    openGraph: {
      type: "website",
      url: absoluteUrl(pathFor(curriculum, subject)),
      siteName: "IB Gram",
      images: [{ url: absoluteUrl("/images/ib-gram-city-og.png"), alt: "IB Gram" }],
    },
    twitter: { card: "summary_large_image", images: [absoluteUrl("/images/ib-gram-city-og.png")] },
  });
}

export default async function CoursePage({ params }: CourseProps) {
  const { curriculum, subject } = await params;
  const pagePath = pathFor(curriculum, subject);
  const visibleTutors = await getVisibleTutorsForPage(pagePath);

  // Same rule as generateMetadata: the four IB programme catalogues come from the static module.
  const isCatalogue = getProgrammeCatalogueContent(curriculum, subject) !== null;
  const dbPage = isCatalogue ? null : await getDbGeneratedSeoPageByPath(pagePath, ["subject"]);
  const storePage = isCatalogue ? undefined : getGeneratedPageForRoute(pagePath, ["subject", "programme"]);
  const richPage = dbPage && isRichDbPage(dbPage) ? dbPage : storePage;
  if (richPage) {
    return (
      <>
        {/* Real tutor cards go directly under the hero. The generic tutor block in the
            renderer is suppressed so the page does not show two tutor sections, one of
            which is an empty "no match" state. */}
        <GeneratedPageRenderer page={withSiblingCourseLinks(richPage, curriculum, subject)} hideTutorMatching tutorSection={
          <CourseTutorSection curriculum={curriculum} subjectSlug={subject} tutors={visibleTutors ?? undefined} />
        } />
      </>
    );
  }

  // No generated page for this subject yet: render the static content module through the
  // same layout so it does not look like a different site section.
  const content = getCourseSubjectContent(curriculum, subject);
  if (content) {
    return (
      <GeneratedPageRenderer
        page={courseContentToGeneratedPage(curriculum, subject, content)}
        hideTutorMatching
        tutorSection={<CourseTutorSection curriculum={curriculum} subjectSlug={subject} tutors={visibleTutors ?? undefined} />}
      />
    );
  }

  // Nothing anywhere for this subject: a 404, not a generic page that Search Console files as a
  // soft 404. Every sitemap course URL has a store page or static content (checked 18 Dec 2026).
  if (!dbPage) notFound();
  return <CoursePageClient visibleTutors={visibleTutors ?? undefined} />;
}
