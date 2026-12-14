import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GeneratedPageRenderer } from "@/components/generated-pages/GeneratedPageRenderer";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import { getPublicTutorsFromDb } from "@/lib/cms/public-tutors";
import { filterTutorsForMypSubject, getMypSubjectCatalogEntry, getMypSubjectPage, liveMypSubjectSlugs } from "@/lib/myp-subjects";
import { CourseTutorSection } from "../../../courses/[curriculum]/[subject]/course-tutor-section";

export const revalidate = 3600;
// No dynamicParams=false: unknown slugs 404 through notFound() below.

type Props = { params: Promise<{ subject: string }> };

export function generateStaticParams() {
  return liveMypSubjectSlugs.map((subject) => ({ subject }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = getMypSubjectPage((await params).subject);
  return page ? buildGeneratedMetadata(page) : {};
}

export default async function MypSubjectPage({ params }: Props) {
  const { subject } = await params;
  const entry = getMypSubjectCatalogEntry(subject);
  const page = getMypSubjectPage(subject);
  if (!entry || !page) notFound();

  const tutors = filterTutorsForMypSubject((await getPublicTutorsFromDb()) ?? [], entry).slice(0, 3);
  return (
    <GeneratedPageRenderer
      page={page}
      hideTutorMatching
      tutorSection={<CourseTutorSection curriculum="ib myp" subjectSlug={entry.slug.replace(/-tutor$/, "")} tutors={tutors} />}
    />
  );
}
