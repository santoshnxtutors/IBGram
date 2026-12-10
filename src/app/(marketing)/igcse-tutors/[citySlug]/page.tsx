import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IgcseTutorAvailabilityPage } from "@/components/tutors/IgcseTutorAvailabilityPage";
import { buildIgcseTutorMetadataTitle, getIgcseTutorCityPage, getIgcseTutorCityStaticParams } from "@/lib/tutors/igcse-route-helpers";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { getGeneratedPageForRoute } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { prerenderSlice } from "@/lib/seo/prerender";

type IgcseTutorCityProps = {
  params: Promise<{ citySlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice(getIgcseTutorCityStaticParams());
}

export async function generateMetadata({ params }: IgcseTutorCityProps): Promise<Metadata> {
  const { citySlug } = await params;

  // DB-first: published GeneratedPage row wins
  const dbPage = await getDbGeneratedSeoPageByPath(`/igcse-tutors/${citySlug}/`, ["city"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);
  const localPage = getGeneratedPageForRoute(`/igcse-tutors/${citySlug}/`, ["city"]);
  if (localPage) return buildGeneratedMetadata(localPage);

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return withGscKeywords<Metadata>({
    title: buildIgcseTutorMetadataTitle(page.cityName),
    description: `Find IGCSE tutors in ${page.cityName} with city, home, online and hybrid availability reviewed by IB Gram.`,
    keywords: [`IGCSE tutors in ${page.cityName}`, `IGCSE home tutors ${page.cityName}`, `online IGCSE tutor ${page.cityName}`],
    alternates: { canonical: `/igcse-tutors/${page.citySlug}/` },
  });
}

export default async function IgcseTutorCityPage({ params }: IgcseTutorCityProps) {
  const { citySlug } = await params;

  // DB-first
  const dbPage = await getDbGeneratedSeoPageByPath(`/igcse-tutors/${citySlug}/`, ["city"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;
  const localPage = getGeneratedPageForRoute(`/igcse-tutors/${citySlug}/`, ["city"]);
  if (localPage) return <GeneratedPageRenderer page={localPage} />;

  const page = getIgcseTutorCityPage(citySlug);
  if (!page) notFound();

  return <IgcseTutorAvailabilityPage page={page} pageType="city" />;
}
