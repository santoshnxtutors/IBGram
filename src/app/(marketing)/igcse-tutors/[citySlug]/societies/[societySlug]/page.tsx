import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcsePlaceName, getIgcseTutorCityPage, getIgcseTutorSocietyStaticParams } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { prerenderSlice } from "@/lib/seo/prerender";

type IgcseTutorSocietyProps = {
  params: Promise<{ citySlug: string; societySlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getIgcseTutorSocietyStaticParams());
}

export async function generateMetadata({ params }: IgcseTutorSocietyProps): Promise<Metadata> {
  const { citySlug, societySlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/societies/${societySlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["society"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(dbPath, ["society"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();
  const placeName = getIgcsePlaceName(page.citySlug, societySlug, "society");

  return withGscKeywords<Metadata>({
    title: buildIgcseTutorMetadataTitle(page.cityName, placeName),
    description: `Review IGCSE tutors near ${placeName}, ${page.cityName}, with locality, city and online fallback matching.`,
    keywords: [`IGCSE tutors near ${placeName}`, `IGCSE home tutors ${placeName}`, `IGCSE tutors in ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/societies/${societySlug}/` },
  });
}

export default async function IgcseTutorSocietyPage({ params }: IgcseTutorSocietyProps) {
  const { citySlug, societySlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/societies/${societySlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["society"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(dbPath, ["society"]);
  if (localPage) return <GeneratedPageRenderer page={withSiblingLinks(localPage)} />;

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return <IgcseTutorAvailabilityPage page={page} pageType="society" placeName={getIgcsePlaceName(page.citySlug, societySlug, "society")} societySlug={societySlug} />;
}
