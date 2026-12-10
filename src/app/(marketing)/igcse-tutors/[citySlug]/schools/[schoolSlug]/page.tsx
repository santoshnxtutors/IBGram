import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcsePlaceName, getIgcseTutorCityPage, getIgcseTutorSchoolStaticParams } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute, withSiblingLinks } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { prerenderSlice } from "@/lib/seo/prerender";

type IgcseTutorSchoolProps = {
  params: Promise<{ citySlug: string; schoolSlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getIgcseTutorSchoolStaticParams());
}

export async function generateMetadata({ params }: IgcseTutorSchoolProps): Promise<Metadata> {
  const { citySlug, schoolSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/schools/${schoolSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["school"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(dbPath, ["school"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();
  const placeName = getIgcsePlaceName(page.citySlug, schoolSlug, "school");

  return withGscKeywords<Metadata>({
    title: buildIgcseTutorMetadataTitle(page.cityName, placeName),
    description: `Review IGCSE tutors near ${placeName}, ${page.cityName}. School names are used only for nearby support context, not affiliation claims.`,
    keywords: [`IGCSE tutors near ${placeName}`, `IGCSE tutor support ${placeName}`, `IGCSE tutors in ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/schools/${schoolSlug}/` },
  });
}

export default async function IgcseTutorSchoolPage({ params }: IgcseTutorSchoolProps) {
  const { citySlug, schoolSlug } = await params;
  const dbPath = `/igcse-tutors/${citySlug}/schools/${schoolSlug}/`;
  const dbPage = await getDbGeneratedSeoPageByPath(dbPath, ["school"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(dbPath, ["school"]);
  if (localPage) return <GeneratedPageRenderer page={withSiblingLinks(localPage)} />;

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return <IgcseTutorAvailabilityPage page={page} pageType="school" placeName={getIgcsePlaceName(page.citySlug, schoolSlug, "school")} schoolSlug={schoolSlug} />;
}
