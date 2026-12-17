import { ResourcesGrid } from "@/components/home/ResourcesGrid";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CityAcademicIntro } from "@/components/seo-city/CityAcademicIntro";
import { CityAreas } from "@/components/seo-city/CityAreas";
import { CityFAQ } from "@/components/seo-city/CityFAQ";
import { CityFinalCTA } from "@/components/seo-city/CityFinalCTA";
import { CityHero } from "@/components/seo-city/CityHero";
import { CityInternalLinks } from "@/components/seo-city/CityInternalLinks";
import { CityPrograms } from "@/components/seo-city/CityPrograms";
import { CitySchools } from "@/components/seo-city/CitySchools";
import { CitySubjects } from "@/components/seo-city/CitySubjects";
import { CityTestimonials } from "@/components/seo-city/CityTestimonials";
import { CityTrustBar } from "@/components/seo-city/CityTrustBar";
import { CityTutorMatching } from "@/components/seo-city/CityTutorMatching";
import { CityTutoringModes } from "@/components/seo-city/CityTutoringModes";
import { CityVerification } from "@/components/seo-city/CityVerification";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { IconSprite } from "@/components/ui/Icon";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { getGeneratedPageForRoute, getGeneratedStaticParamsForTypes } from "@/lib/generated-pages/routes";
import { getDbGeneratedSeoPageByPath } from "@/lib/cms/generated-pages-db";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { getCitySeoPageBySlug, getLiveCitySeoPages } from "@/lib/seo/city-pages";
import { getIndexingDecision } from "@/lib/seo/indexing";
import { buildCityMetadata } from "@/lib/seo/metadata";
import { buildCitySchema } from "@/lib/seo/schema";
import { prerenderSlice } from "@/lib/seo/prerender";

type CityPageProps = {
  params: Promise<{ citySlug: string }>;
};

export const dynamicParams = true;
export const revalidate = 86400;

export function generateStaticParams() {
  return prerenderSlice([
    ...getLiveCitySeoPages().map((page) => ({ citySlug: page.citySlug })),
    ...getGeneratedStaticParamsForTypes(["city"]).map(({ citySlug }) => ({ citySlug })),
  ]);
}

export async function generateMetadata({ params }: CityPageProps): Promise<Metadata> {
  const { citySlug } = await params;
  // 1. DB-first (Phase 3): published GeneratedPage row wins
  const dbPage = await getDbGeneratedSeoPageByPath(`/ib-tutors/${citySlug}/`, ["city"]);
  if (dbPage) return buildGeneratedMetadata(dbPage);

  // 2. Local generated-pages JSON store
  const generatedPage = getGeneratedPageForRoute(`/ib-tutors/${citySlug}/`, ["city"]);
  if (generatedPage) return buildGeneratedMetadata(generatedPage);

  // 3. Static city SEO seed
  const page = getCitySeoPageBySlug(citySlug);

  if (!page || page.status !== "live") {
    notFound();
  }

  return buildCityMetadata(page, getIndexingDecision(page));
}

export default async function CitySeoPage({ params }: CityPageProps) {
  const { citySlug } = await params;
  // 1. DB-first
  const dbPage = await getDbGeneratedSeoPageByPath(`/ib-tutors/${citySlug}/`, ["city"]);
  if (dbPage) return <GeneratedPageRenderer page={dbPage} />;

  // 2. Local generated-pages JSON store
  const generatedPage = getGeneratedPageForRoute(`/ib-tutors/${citySlug}/`, ["city"]);
  if (generatedPage) return <GeneratedPageRenderer page={generatedPage} />;

  // 3. Static city SEO seed
  const page = getCitySeoPageBySlug(citySlug);

  if (!page || page.status !== "live") {
    notFound();
  }

  const schema = buildCitySchema(page);

  return (
    <div className="min-h-screen bg-background">
      <JsonLd data={schema} />
      {/* The seo-city sections draw their icons from this sprite via `<use href="#i-*">`,
          which only resolves against a symbol in the same document. Exactly one per page:
          the generated-page branches above return before reaching here. */}
      <IconSprite />
      <CityHero page={page} />
      <ResourcesGrid />
      <CityTrustBar page={page} />
      <CityAcademicIntro page={page} />
      <CityPrograms page={page} />
      <CitySubjects page={page} />
      <CityTutorMatching page={page} />
      <CityAreas page={page} />
      <CitySchools page={page} />
      <CityTutoringModes page={page} />
      <CityVerification page={page} />
      <CityTestimonials page={page} />
      <CityInternalLinks page={page} />
      <CityFAQ page={page} />
      <CityFinalCTA page={page} />
    </div>
  );
}
