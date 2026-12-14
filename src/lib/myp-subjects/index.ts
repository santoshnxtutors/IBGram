import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import type { Tutor } from "@/lib/tutor-data";
import type { GeneratedInternalLink, GeneratedSeoPage } from "@/lib/page-generator/types";
import { getMypSubjectCatalogEntry, mypSubjectCatalog, type MypSubjectCatalogEntry } from "./catalog";
import { mypSubjectContents } from "./registry";
import { relatedLink } from "@/lib/page-generator/from-content";
import { mypSubjectAnchor, mypSubjectPageId, mypSubjectPath, mypSubjectToGeneratedPage, type MypSubjectContent } from "./to-generated-page";

export { mypSubjectCatalog, getMypSubjectCatalogEntry } from "./catalog";
export type { MypSubjectCatalogEntry } from "./catalog";
export { mypSubjectPath } from "./to-generated-page";

const contentBySlug = new Map<string, MypSubjectContent>(mypSubjectContents.map((content) => [content.slug, content]));

/** Only subjects with hand-authored content are routed, linked and put in the sitemap. */
export const liveMypSubjectSlugs: string[] = mypSubjectCatalog.filter((entry) => contentBySlug.has(entry.slug)).map((entry) => entry.slug);

export function getMypSubjectPage(slug: string): GeneratedSeoPage | null {
  const entry = getMypSubjectCatalogEntry(slug);
  const content = entry ? contentBySlug.get(entry.slug) : undefined;
  return entry && content ? mypSubjectToGeneratedPage(content, entry) : null;
}

export function getMypSubjectSitemapEntries(): MetadataRoute.Sitemap {
  return liveMypSubjectSlugs.map((slug) => ({
    url: absoluteUrl(mypSubjectPath(slug)),
    lastModified: contentBySlug.get(slug)?.lastUpdated ?? "2026-12-14",
    changeFrequency: "weekly" as const,
    priority: 0.8,
  }));
}

/** Links from a parent page (/programmes/myp/) down to every live subject page. */
export function mypSubjectLinksFrom(sourcePageId: string): GeneratedInternalLink[] {
  return liveMypSubjectSlugs.map((slug, index) => {
    const entry = getMypSubjectCatalogEntry(slug) as MypSubjectCatalogEntry;
    return { ...relatedLink(sourcePageId, index, { pageId: mypSubjectPageId(slug), path: mypSubjectPath(slug), anchor: mypSubjectAnchor(entry), context: "MYP subject tutor page" }, "high"), linkId: `${sourcePageId}_MYP_SUBJECT_${index + 1}` };
  });
}

/** IB tutors whose subject or tags match this MYP subject. An entry with no tags (online) takes any IB tutor. */
export function filterTutorsForMypSubject(tutors: Tutor[], entry: MypSubjectCatalogEntry): Tutor[] {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const needles = entry.tutorTags.map(normalize).filter(Boolean);
  return tutors.filter((tutor) => {
    if (tutor.curriculum !== "IB" && tutor.curriculum !== "Both") return false;
    if (needles.length === 0) return true;
    const haystacks = [tutor.subject ?? "", ...(tutor.tags ?? [])].map(normalize);
    return needles.some((needle) => haystacks.some((hay) => hay === needle || hay.includes(needle)));
  });
}
