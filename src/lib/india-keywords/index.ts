import type { MetadataRoute } from "next";
import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import { generatedPageToSitemapEntry } from "@/lib/seo/sitemap-utils";
import { contentToGeneratedPage, relatedLink } from "@/lib/page-generator/from-content";
import pagesJson from "./pages.json";
import { ibFees } from "./extra/ib-fees";

/**
 * The 100 India keyword pages (plus extraPages below), written and gated by scripts/india-keywords/build.ts and drawn with
 * the same renderer as the Gurgaon hub pages. They live at /india/<slug>/ and are served by
 * /india/[slug]. Kept out of the generated-pages store so no city route can claim them.
 */
/**
 * Hand-authored pages kept beside pages.json rather than inside it, because build.ts --write
 * regenerates the whole file. /india/ib-fees/ answers "ib fees" (~720 Indian impressions a month,
 * 0 clicks, Dec 2026) that only tuition pages were ranking for. Gate: scripts/india-keywords/check-extra.ts.
 */
const IB_FEES_ID = "IBG_INDIA_IB_FEES";
const ibFeesLinks = [
  { pageId: "IBG_INDIA_IB_TUITION_CLASSES", path: "/india/ib-tuition-classes/", anchor: "IB tuition classes in India", context: "One-to-one, batch and crash-course formats compared." },
  { pageId: "IBG_INDIA_IB_PRIVATE_TUITION", path: "/india/ib-private-tuition/", anchor: "IB private tuition in India", context: "How private one-to-one IB tuition is arranged." },
  { pageId: "IBG_MUMBAI_IB_TUITION_FEES", path: "/mumbai/ib-tuition-fees/", anchor: "IB tuition fees in Mumbai", context: "Hourly rates for IB tutors in Mumbai." },
  { pageId: "IBG_GURGAON_IB_TUTOR_FEES", path: "/gurgaon/ib-tutor-fees/", anchor: "IB tutor fees in Gurgaon", context: "Hourly rates for IB tutors in Gurugram." },
  { pageId: "IBG_BLOG_IB_MATHS_TUTOR_FEES", path: "/blog/ib-maths-private-tutor-fees-india-what-parents-should-expect/", anchor: "IB Maths private tutor fees", context: "What an IB Maths tutor costs and why." },
  { pageId: "IBG_PROGRAMMES_DP", path: "/programmes/dp/", anchor: "IB Diploma tutoring", context: "The two Diploma years, where fees peak." },
  { pageId: "IBG_PROGRAMMES_MYP", path: "/programmes/myp/", anchor: "IB MYP tutoring", context: "Middle Years Programme support." },
  { pageId: "IBG_CONTACT", path: "/contact-us/", anchor: "ask for a written fee quote", context: "Rates are quoted in writing before booking." },
];
const extraPages: GeneratedSeoPage[] = [
  contentToGeneratedPage(ibFees, {
    path: "/india/ib-fees/",
    pageId: IB_FEES_ID,
    focus: "IB fees in India",
    breadcrumbTitle: "IB Fees in India",
    trail: [["India", "/india/"]],
    serviceType: "IB tutoring",
    educationalLevel: "IB Primary Years, Middle Years and Diploma Programmes",
    programmes: ["PYP", "MYP", "DP"],
    links: ibFeesLinks.map((target, index) => relatedLink(IB_FEES_ID, index, target)),
    disclaimer:
      "IB Gram is an independent tutoring platform and is not affiliated with or endorsed by the International Baccalaureate Organization. Fees shown are approximate; confirm current figures with the school.",
  }),
];

/**
 * Fee-sensitive IB searches ("ib private tuition", "ibdp tuition") link to the fees page. On 14 Dec
 * it had one inbound link, from /india/, which is not enough for Google to treat it as important.
 */
const FEE_INTENT = /^(ib|ibdp)-.*(tuition|private)/;
const feesLink = (page: GeneratedSeoPage) => ({
  ...relatedLink(page.pageId, page.internalLinks.length, {
    pageId: IB_FEES_ID,
    path: "/india/ib-fees/",
    anchor: "IB fees in India",
    context: "School fees, exam fees and tutoring rates, compared in one place.",
  }),
  linkId: `${page.pageId}_IB_FEES`,
});

const pages = [
  ...(pagesJson as unknown as GeneratedSeoPage[]).map((page) =>
    FEE_INTENT.test(page.slug) ? { ...page, internalLinks: [...page.internalLinks, feesLink(page)] } : page,
  ),
  ...extraPages,
];
const bySlug = new Map(pages.map((page) => [page.slug, page]));

export const indiaKeywordSlugs = [...bySlug.keys()];

export function getIndiaKeywordPage(slug: string): GeneratedSeoPage | undefined {
  return bySlug.get(slug);
}

/** Which directory section a page belongs to on /india/. Driven by the slug, which encodes the family. */
function groupFor(page: GeneratedSeoPage): string {
  const { slug, pageType } = page;
  if (pageType === "subject") return slug.startsWith("igcse-") ? "IGCSE subject tutors" : "IB subject and core tutors";
  if (slug.startsWith("ib-igcse-")) return "IB and IGCSE together";
  if (slug.startsWith("ibdp-") || slug.startsWith("ib-diploma-")) return "IB Diploma Programme tutors";
  if (slug.startsWith("ib-myp-")) return "IB Middle Years Programme tutors";
  if (slug.startsWith("ib-pyp-")) return "IB Primary Years Programme tutors";
  if (slug.startsWith("igcse-")) return "IGCSE tutors and tuition";
  return "IB tutors and tuition";
}

/** Grouped links for the /india/ directory, in the order the sections should read. */
const GROUP_ORDER = [
  "IB tutors and tuition",
  "IGCSE tutors and tuition",
  "IB and IGCSE together",
  "IB Diploma Programme tutors",
  "IB Middle Years Programme tutors",
  "IB Primary Years Programme tutors",
  "IB subject and core tutors",
  "IGCSE subject tutors",
];

export function getIndiaKeywordDirectory(): Array<{ name: string; links: Array<{ label: string; href: string }> }> {
  const groups = new Map<string, Array<{ label: string; href: string }>>();
  for (const page of pages) {
    const name = groupFor(page);
    groups.set(name, [...(groups.get(name) ?? []), { label: page.breadcrumbTitle, href: `/india/${page.slug}/` }]);
  }
  return GROUP_ORDER.filter((name) => groups.has(name)).map((name) => ({ name, links: groups.get(name) as Array<{ label: string; href: string }> }));
}

export function getIndiaKeywordSitemapEntries(): MetadataRoute.Sitemap {
  return pages.map(generatedPageToSitemapEntry);
}
