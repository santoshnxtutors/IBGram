import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcsePlaceName, getIgcseTutorAreaStaticParams, getIgcseTutorCityPage } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { prerenderSlice } from "@/lib/seo/prerender";

type IgcseTutorAreaProps = {
  params: Promise<{ citySlug: string; areaSlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getIgcseTutorAreaStaticParams());
}

export async function generateMetadata({ params }: IgcseTutorAreaProps): Promise<Metadata> {
  const { citySlug, areaSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/areas/${areaSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["area"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(dbPath, ["area"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();
  const placeName = getIgcsePlaceName(page.citySlug, areaSlug, "area");

  return withGscKeywords<Metadata>({
    title: buildIgcseTutorMetadataTitle(page.cityName, placeName),
    description: `Review IGCSE tutors near ${placeName}, ${page.cityName}, including home, online and hybrid support where available.`,
    keywords: [`IGCSE tutors near ${placeName}`, `IGCSE home tutors ${placeName}`, `IGCSE tutors in ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/areas/${areaSlug}/` },
  });
}

export default async function IgcseTutorAreaPage({ params }: IgcseTutorAreaProps) {
  const { citySlug, areaSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/areas/${areaSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["area"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(dbPath, ["area"]);
  if (localPage) return <GeneratedPageRenderer page={withSiblingLinks(localPage)} />;

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return <IgcseTutorAvailabilityPage page={page} pageType="area" placeName={getIgcsePlaceName(page.citySlug, areaSlug, "area")} areaSlug={areaSlug} />;
}
