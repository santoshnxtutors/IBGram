import { notFound } from "next/navigation";
import type { Metadata } from "next";
import {
  resolveHiringPath,
  getHiringPage,
  getHiringStaticParams,
  buildHiringMetadata,
  buildHiringSchema,
  hasHiringContent,
} from "@/lib/hiring-seo";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { HiringPageRenderer } from "@/components/hiring-seo/HiringPageRenderer";

export const revalidate = 86400;

interface Props {
  params: Promise<{ path?: string[] }>;
}

export async function generateStaticParams() {
  return [{ path: undefined }, ...getHiringStaticParams()];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { path } = await params;
  const segments = path ?? [];
  const meta = resolveHiringPath(segments);
  if (!meta || !hasHiringContent(meta.slug)) return {};
  return buildHiringMetadata(meta);
}

export default async function TutorJobsPage({ params }: Props) {
  const { path } = await params;
  const segments = path ?? [];
  const meta = resolveHiringPath(segments);
  if (!meta) notFound();

  const page = await getHiringPage(meta.slug);
  if (!page) notFound();

  const schema = buildHiringSchema(page);

  return (
    <>
      <JsonLd data={schema} />
      <HiringPageRenderer page={page} />
    </>
  );
}
