// @vitest-environment node
import type { Metadata } from "next";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GeneratedInternalLinks } from "@/components/generated-pages/GeneratedInternalLinks";
import { getGeneratedPageForRoute } from "@/lib/generated-pages/routes";
import { buildGeneratedMetadata } from "@/lib/page-generator/metadata-generator";
import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import { normalizePath } from "@/lib/seo/canonical";
import { prepareJsonLd } from "@/lib/seo/schema";
import { generateMetadata } from "../page";
import { getCourseSubjectContent, getProgrammeCatalogueContent } from "../subject-content";
import { courseContentToGeneratedPage, withSiblingCourseLinks } from "../subject-content-page";

/**
 * /courses/ib/{pyp,myp,dp,cp}/ used to serve the store's page for the same path, which
 * canonicalises to /programmes/<x>/ - Search Console's "Alternate page with proper canonical
 * tag". They are now course catalogues from the static module and must stay self-canonical.
 *
 * The real store imports all 13 page shards (70 MB of JSON). Two small ones hold every page
 * this needs: the programme shard (the copies stored at /courses/ib/<x>/ and the
 * /programmes/<x>/ pages) and the subject shard (the stored IGCSE course pages).
 */
vi.mock("@/lib/generated-pages/routes", async () => {
  const { readFileSync } = await import("node:fs");
  const pages: { canonicalUrl: string }[] = ["ib-programme", "ib-subject"].flatMap((shard) =>
    JSON.parse(readFileSync(`src/lib/generated-pages/pages/${shard}.json`, "utf8")),
  );
  return {
    getGeneratedPageForRoute: (pathname: string) =>
      pages.find((page) => new URL(page.canonicalUrl).pathname === pathname),
  };
});
// The local DATABASE_URL is production: nothing here may reach it.
vi.mock("@/lib/cms/generated-pages-db", () => ({ getDbGeneratedSeoPageByPath: async () => null }));
vi.mock("@/lib/cms/tutor-visibility", () => ({ getVisibleTutorsForPage: async () => null }));
// Metadata needs none of the page's components.
vi.mock("@/components/generated-pages/GeneratedPageRenderer", () => ({ GeneratedPageRenderer: () => null }));
vi.mock("../course-page-client", () => ({ default: () => null }));
vi.mock("../course-tutor-section", () => ({ CourseTutorSection: () => null }));

/** The title as a browser tab shows it: the root layout appends the brand to a plain string. */
const rendered = (title: Metadata["title"]) =>
  typeof title === "string" ? `${title} | IB Gram` : (title as { absolute: string }).absolute;

/**
 * The paths the "Related IB Gram pages" grid really renders as anchors. The grid resolves
 * redirected targets, drops repeats and stops at 20 links, so a link in the data is not yet a
 * link on the page.
 */
const gridPaths = (page: GeneratedSeoPage) =>
  [...renderToStaticMarkup(createElement(GeneratedInternalLinks, { page })).matchAll(/<a [^>]*href="([^"]+)"/g)].map(
    (match) => normalizePath(match[1]),
  );

describe.each(["pyp", "myp", "dp", "cp"])("/courses/ib/%s/", (slug) => {
  const coursePath = `/courses/ib/${slug}/`;
  const programmePath = `/programmes/${slug}/`;
  const programme = getGeneratedPageForRoute(programmePath, ["programme"])!;

  it("is self-canonical, with a title and description of its own", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ curriculum: "ib", subject: slug }) });
    const programmeMeta = buildGeneratedMetadata(programme);

    expect(meta.alternates?.canonical).toBe(coursePath);
    expect(meta.robots).toMatchObject({ index: true, follow: true });
    expect(rendered(meta.title)).not.toBe(rendered(programmeMeta.title));
    expect(rendered(meta.title).length).toBeLessThanOrEqual(60);
    expect(meta.description).not.toBe(programmeMeta.description);
    expect(meta.description!.length).toBeGreaterThanOrEqual(140);
    expect(meta.description!.length).toBeLessThanOrEqual(158);
  });

  it("renders a catalogue for the course URL that repeats nothing from the programme page", () => {
    const content = getCourseSubjectContent("ib", slug)!;
    const page = courseContentToGeneratedPage("ib", slug, content);
    const jsonLd = JSON.stringify(prepareJsonLd(page.schema));

    expect(page.canonicalTarget).toBeUndefined();
    expect(jsonLd).toContain(`"url":"https://www.ibgram.com${coursePath}"`);
    expect(jsonLd).not.toContain("/programmes/");
    expect(page.h1).not.toBe(programme.h1);
    expect(content.faqs).toHaveLength(6);
    const programmeQuestions = programme.faqs.map((faq) => faq.question);
    expect(content.faqs.filter((faq) => programmeQuestions.includes(faq.question))).toEqual([]);
    // The overview and the tutor directory are linked; the page does not link to itself.
    const targets = gridPaths(page);
    expect(targets).toEqual(expect.arrayContaining([programmePath, "/tutors/", "/courses/ib/mathematics/"]));
    expect(targets).not.toContain(coursePath);
  });

  it("is not a catalogue under /courses/igcse/, which keeps redirecting", () => {
    expect(getProgrammeCatalogueContent("igcse", slug)).toBeNull();
  });
});

it("/courses/igcse/arts/ is a written page of its own, not the generic fallback", async () => {
  const meta = await generateMetadata({ params: Promise.resolve({ curriculum: "igcse", subject: "arts" }) });
  const content = getCourseSubjectContent("igcse", "arts")!;

  expect(meta.alternates?.canonical).toBe("/courses/igcse/arts/");
  expect(rendered(meta.title)).toContain(content.metaTitle);
  expect(rendered(meta.title)).not.toMatch(/arts tutor \(IGCSE\)/i);
  expect(rendered(meta.title).length).toBeLessThanOrEqual(60);
  expect(meta.description!.length).toBeGreaterThanOrEqual(140);
  expect(meta.description!.length).toBeLessThanOrEqual(158);
  expect(content.faqs).toHaveLength(6);
  // Its IGCSE siblings, the IGCSE hub and the tutor directory are real anchors on the page.
  expect(gridPaths(courseContentToGeneratedPage("igcse", "arts", content))).toEqual(
    expect.arrayContaining(["/courses/igcse/mathematics/", "/igcse/", "/tutors/"]),
  );
});

it("renders a link to /courses/igcse/arts/, which had no inbound link, on a stored IGCSE course page", () => {
  const stored = getGeneratedPageForRoute("/courses/igcse/mathematics/", ["subject"])!;
  const page = withSiblingCourseLinks(stored, "igcse", "mathematics");
  const paths = gridPaths(page);

  expect(paths).toContain("/courses/igcse/arts/");
  // A page the stored copy already links to is not repeated, and the page does not link to itself.
  expect(paths.filter((path) => path === "/courses/igcse/english/")).toHaveLength(1);
  expect(paths).not.toContain("/courses/igcse/mathematics/");
  // The programme catalogues are IB only: /courses/igcse/dp/ redirects.
  const added = page.internalLinks.slice(stored.internalLinks.length).map((link) => link.targetUrl);
  expect(added.filter((target) => /\/(pyp|myp|dp|cp)\/$/.test(target))).toEqual([]);
});
