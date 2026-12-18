import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcsePlaceName, getIgcseSubjectSlugs, getIgcseTutorCityPage } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

type IgcseTutorSubjectProps = {
  params: Promise<{ citySlug: string; subjectSlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export async function generateMetadata({ params }: IgcseTutorSubjectProps): Promise<Metadata> {
  const { citySlug, subjectSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/${subjectSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["subject"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(dbPath, ["subject", "programme"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page || !getIgcseSubjectSlugs().includes(subjectSlug)) notFound();
  const subjectName = getIgcsePlaceName(page.citySlug, subjectSlug, "subject");

  return withGscKeywords<Metadata>({
    title: `${subjectName} ${buildIgcseTutorMetadataTitle(page.cityName)}`,
    description: `Find ${subjectName} IGCSE tutors in ${page.cityName} with city, local and online availability reviewed by IB Gram.`,
    keywords: [`${subjectName} IGCSE tutor in ${page.cityName}`, `IGCSE ${subjectName} tutor`, `IGCSE tutors in ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/${subjectSlug}/` },
  });
}

export default async function IgcseTutorSubjectPage({ params }: IgcseTutorSubjectProps) {
  const { citySlug, subjectSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/${subjectSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["subject"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(dbPath, ["subject", "programme"]);
  if (localPage) return <GeneratedPageRenderer page={withSiblingLinks(localPage)} />;

  const page = getIgcseTutorCityPage(citySlug);
  // Only the subjects the sitemap lists: any other slug was a 200 soft 404.
  if (!page || !getIgcseSubjectSlugs().includes(subjectSlug)) notFound();

  const subjectName = getIgcsePlaceName(page.citySlug, subjectSlug, "subject");
  return <IgcseTutorAvailabilityPage page={page} pageType="subject" placeName={`${subjectName} in ${page.cityName}`} subjectSlug={subjectSlug} />;
}
