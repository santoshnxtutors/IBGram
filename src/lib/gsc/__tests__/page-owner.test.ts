import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildOwnerIndex, indexRecords, ownerOf, sectionOf, type OwnerIndex } from "../page-owner";

/**
 * A miniature `src/lib` in a temp directory, one file per store shape. Built
 * outside the repo on purpose: a fixture under `src/lib` would be walked by
 * the real index and put fake URLs on the production board.
 */
let root: string;
let index: OwnerIndex;

function put(relative: string, content: unknown) {
  const full = path.join(root, relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 1));
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "page-owner-"));
  // JSON store, array of records with canonicalUrl (generated-pages, keyword pages).
  put("src/lib/generated-pages/pages/ib-city.json", [
    { pageId: "IBG_IB_TUTORS_PUNE", canonicalUrl: "https://www.ibgram.com/ib-tutors/pune/", metaTitle: "IB Tutors in Pune", primaryKeyword: "ib tutors pune" },
  ]);
  put("src/lib/india-keywords/pages.json", [
    { pageId: "IBG_INDIA_KEYWORD_IB_TUTORS", canonicalUrl: "https://www.ibgram.com/india/ib-tutors/", metaTitle: "IB tutors in India" },
  ]);
  // Index keyed by `path` (Mumbai, UAE, Saudi).
  put("src/lib/mumbai-seo/pages-data.json", [{ slug: "ib-maths-tutor", path: "/mumbai/ib-maths-tutor/", title: "IB Maths Tutor in Mumbai" }]);
  // Slug-keyed shard with no path or canonicalUrl: never parsed into the index.
  put("src/lib/mumbai-seo/pages/shard-000.json", { "ib-maths-tutor": { slug: "ib-maths-tutor", heroIntro: "…" } });
  // The Gurgaon expansion: slug only, served under /gurgaon/.
  put("src/lib/gurgaon-seo/content/expansion/ib.json", [{ slug: "ib-dp-biology-home-tutor-in-dlf-phase-1-gurgaon" }]);
  // One-file-per-page TypeScript stores.
  put("src/lib/country-seo/countries/australia.ts", "export default {};");
  put("src/lib/india-cities/cities/achalpur.ts", "export default {};");
  put("src/lib/igcse-subjects/subjects/physics.ts", "export default {};");
  // Malformed JSON must not lose the rest of the walk.
  put("src/lib/broken/pages.json", '[{"canonicalUrl": "https://www.ibgram.com/broken/"');
  index = await buildOwnerIndex(root);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("buildOwnerIndex", () => {
  it("indexes canonicalUrl, path and slug-store records, and nothing else", () => {
    expect([...index.keys()].sort()).toEqual([
      "/gurgaon/ib-dp-biology-home-tutor-in-dlf-phase-1-gurgaon/",
      "/ib-tutors/pune/",
      "/india/ib-tutors/",
      "/mumbai/ib-maths-tutor/",
    ]);
  });

  it("records the file with forward slashes, relative to the repo", () => {
    expect(index.get("/ib-tutors/pune/")?.file).toBe("src/lib/generated-pages/pages/ib-city.json");
  });
});

describe("ownerOf", () => {
  it("names the JSON file and links a generated page to its editor", () => {
    expect(ownerOf("/ib-tutors/pune/", index, root)).toEqual({
      contentSet: "Generated SEO pages",
      file: "src/lib/generated-pages/pages/ib-city.json",
      pageId: "IBG_IB_TUTORS_PUNE",
      title: "IB Tutors in Pune",
      primaryKeyword: "ib tutors pune",
      editorHref: "/admin/pages/IBG_IB_TUTORS_PUNE/edit",
    });
  });

  it("gives no editor to stores /admin/pages does not list", () => {
    expect(ownerOf("/india/ib-tutors/", index, root)).toMatchObject({
      contentSet: "India keyword pages",
      pageId: "IBG_INDIA_KEYWORD_IB_TUTORS",
      editorHref: null,
    });
    expect(ownerOf("/mumbai/ib-maths-tutor/", index, root)).toMatchObject({
      contentSet: "Mumbai pages",
      file: "src/lib/mumbai-seo/pages-data.json",
      title: "IB Maths Tutor in Mumbai",
    });
  });

  it("finds file-per-page stores by name", () => {
    expect(ownerOf("/australia/", index, root)).toMatchObject({ contentSet: "Country pages", file: "src/lib/country-seo/countries/australia.ts" });
    expect(ownerOf("/achalpur/", index, root)).toMatchObject({ contentSet: "India city pages", file: "src/lib/india-cities/cities/achalpur.ts" });
    expect(ownerOf("/igcse/subject/physics/", index, root)).toMatchObject({ file: "src/lib/igcse-subjects/subjects/physics.ts" });
  });

  it("falls back to the URL's section when no file owns it", () => {
    expect(ownerOf("/blog/ib-exam-preparation-guide/", index, root)).toMatchObject({ contentSet: "Blog (database)", file: null, editorHref: null });
    expect(ownerOf("/mumbai/not-in-the-index/", index, root)).toMatchObject({ contentSet: "Mumbai pages", file: null });
    expect(ownerOf("/no-such-city/", index, root)).toMatchObject({ contentSet: "Other pages", file: null });
  });

  it("never turns a path into a file lookup outside the stores", () => {
    expect(ownerOf("/../../etc/", index, root).file).toBeNull();
    expect(ownerOf("/Australia/", index, root).file).toBeNull();
  });
});

describe("indexRecords", () => {
  it("reads `{ pages: [...] }` and slug-keyed objects, and skips junk", () => {
    const into: OwnerIndex = new Map();
    indexRecords("a.json", { pages: [{ canonicalUrl: "https://www.ibgram.com/x/" }, null, "nope", { canonicalUrl: "not a url" }] }, into);
    indexRecords("b.json", { y: { path: "/y/" }, z: { path: "relative" } }, into);
    expect([...into.keys()]).toEqual(["/x/", "/y/"]);
  });
});

describe("sectionOf", () => {
  it("names a URL's family by prefix", () => {
    expect(sectionOf("/")).toBe("Home page");
    expect(sectionOf("/uae/dubai/")).toBe("UAE pages");
    expect(sectionOf("/saudi-arabia/riyadh/")).toBe("Saudi Arabia pages");
    expect(sectionOf("/ib-tutor-in-sohna-road-gurgaon/")).toBe("Gurgaon local pages");
    expect(sectionOf("/about-us/")).toBe("Other pages");
  });
});
