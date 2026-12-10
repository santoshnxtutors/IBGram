import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcsePlaceName, getIgcseTutorCityPage, getIgcseTutorSectorStaticParams } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { prerenderSlice } from "@/lib/seo/prerender";

type IgcseTutorSectorProps = {
  params: Promise<{ citySlug: string; sectorSlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getIgcseTutorSectorStaticParams());
}

export async function generateMetadata({ params }: IgcseTutorSectorProps): Promise<Metadata> {
  const { citySlug, sectorSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/sectors/${sectorSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["sector"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(dbPath, ["sector"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();
  const placeName = getIgcsePlaceName(page.citySlug, sectorSlug, "sector");

  return withGscKeywords<Metadata>({
    title: buildIgcseTutorMetadataTitle(page.cityName, placeName),
    description: `Review IGCSE tutors near ${placeName}, ${page.cityName}, with exact local matches first and online fallback after local options.`,
    keywords: [`IGCSE tutors near ${placeName}`, `IGCSE home tutors ${placeName}`, `IGCSE tutors in ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/sectors/${sectorSlug}/` },
  });
}

export default async function IgcseTutorSectorPage({ params }: IgcseTutorSectorProps) {
  const { citySlug, sectorSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/sectors/${sectorSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["sector"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(dbPath, ["sector"]);
  if (localPage) return <GeneratedPageRenderer page={withSiblingLinks(localPage)} />;

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return <IgcseTutorAvailabilityPage page={page} pageType="sector" placeName={getIgcsePlaceName(page.citySlug, sectorSlug, "sector")} sectorSlug={sectorSlug} />;
}
