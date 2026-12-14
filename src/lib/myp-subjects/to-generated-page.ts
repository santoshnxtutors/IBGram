import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import { contentToGeneratedPage, relatedLink, type ContentPage } from "@/lib/page-generator/from-content";
import { mypSubjectCatalog, type MypSubjectCatalogEntry } from "./catalog";

export type MypSubjectContent = ContentPage;

export function mypSubjectPath(slug: string): string {
  return `/programmes/myp/${slug}/`;
}

export function mypSubjectPageId(slug: string): string {
  return `IBG_MYP_SUBJECT_${slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export function mypSubjectAnchor(entry: MypSubjectCatalogEntry): string {
  return entry.slug === "online-tutor" ? "Online MYP tutor" : `MYP ${entry.shortLabel} tutor`;
}

const HUBS = [
  { pageId: "IBG_PROGRAMMES_MYP", path: "/programmes/myp/", anchor: "IB MYP tutoring", context: "Parent page covering all eight MYP subject groups, the Personal Project and eAssessment." },
  { pageId: "IBG_PROGRAMMES_DP", path: "/programmes/dp/", anchor: "IB Diploma tutoring", context: "Where MYP Year 5 students go next." },
  { pageId: "IBG_TUTORS", path: "/tutors/", anchor: "browse verified tutors", context: "Full verified tutor directory with subject and programme filters." },
  { pageId: "IBG_CONTACT", path: "/contact-us/", anchor: "ask for an MYP tutor match", context: "Conversion path for a specific subject, year and criterion." },
];

/** Same layout as the IGCSE subject pages and /programmes/myp/ itself: GeneratedPageRenderer. */
export function mypSubjectToGeneratedPage(content: MypSubjectContent, entry: MypSubjectCatalogEntry): GeneratedSeoPage {
  const pageId = mypSubjectPageId(entry.slug);
  // Nine pages, so each links to all eight others, then the hubs.
  const siblings = mypSubjectCatalog
    .filter((item) => item.slug !== entry.slug)
    .map((item) => ({ pageId: mypSubjectPageId(item.slug), path: mypSubjectPath(item.slug), anchor: `${mypSubjectAnchor(item)}s`, context: "Another MYP subject a student in the same year group is likely to need." }));

  return contentToGeneratedPage(content, {
    path: mypSubjectPath(entry.slug),
    pageId,
    focus: entry.label,
    breadcrumbTitle: mypSubjectAnchor(entry).replace(/ tutor$/, " Tutor"),
    trail: [["Programmes", "/programmes/"], ["MYP", "/programmes/myp/"]],
    serviceType: "IB MYP tutoring",
    educationalLevel: "IB Middle Years Programme, Years 1 to 5 (ages 11 to 16)",
    programmes: ["MYP"],
    links: [
      ...siblings.map((target, index) => relatedLink(pageId, index, target)),
      ...HUBS.map((target, index) => relatedLink(pageId, siblings.length + index, target, "high")),
    ],
    disclaimer:
      "IB Gram is an independent tutoring platform and is not affiliated with or endorsed by the International Baccalaureate Organization. MYP subject and criterion names are used only to describe what tutoring covers.",
  });
}
