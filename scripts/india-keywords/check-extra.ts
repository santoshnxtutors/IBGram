/**
 * Gate for the hand-authored /india/<slug>/ pages in src/lib/india-keywords/extra/ (not the 100
 * build.ts pages, which have their own gate). Same render-safety rules as the MYP and IGCSE gates.
 *
 *   npx tsx scripts/india-keywords/check-extra.ts ib-fees
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ContentPage } from "../../src/lib/page-generator/from-content";

const slug = process.argv[2];
const exportName = slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const file = path.join(process.cwd(), "src", "lib", "india-keywords", "extra", `${slug}.ts`);
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
const UNIQUE = ["programmes", "subjects", "local_areas", "schools", "verification", "matching_process", "tutoring_modes"];
const BANNED = ["guaranteed", "100% success", "#1 ", "no. 1 ", "best tutors in", "we are the best", "official ib partner", "endorsed by the ib"];

async function main() {
  const c = (await import(new URL(`file:///${file.replace(/\\/g, "/")}`).href))[exportName] as ContentPage;
  if (!c) throw new Error(`${slug}.ts must export "${exportName}"`);
  const raw = readFileSync(file, "utf8");
  const text = [c.heroSubtitle, c.introSummary, ...c.blocks.flatMap((b) => [b.heading, b.body, ...b.items]), c.comparison.intro, ...c.comparison.rows.flatMap((r) => [r.label, ...r.cells]), ...c.faqs.flatMap((f) => [f.question, f.answer]), c.finalCta].join(" ");
  const issues: string[] = [];
  const need = (ok: boolean, msg: string) => ok || issues.push(msg);

  need(c.slug === slug, `slug must be "${slug}"`);
  need(words(text) >= 4000, `only ${words(text)} words, needs 4000+`);
  need(c.blocks.length >= 10, `only ${c.blocks.length} blocks, needs 10+`);
  need(c.faqs.length >= 14, `only ${c.faqs.length} FAQs, needs 14+`);
  need(c.secondaryKeywords.length >= 12, "needs 12+ secondary keywords");
  UNIQUE.forEach((t) => need(c.blocks.filter((b) => b.type === t).length === 1, `block type "${t}" must appear exactly once`));
  c.blocks.forEach((b) => {
    need(words(b.body) >= 150, `block "${b.heading}" body is ${words(b.body)} words, needs 150+`);
    need(b.items.length >= 4, `block "${b.heading}" needs 4+ items`);
    need(dupes(b.items).length === 0, `block "${b.heading}" repeats an item`);
  });
  need(dupes(c.blocks.filter((b) => !UNIQUE.includes(b.type)).map((b) => `${b.type}-${b.heading}`)).length === 0, "two blocks share a type and heading");
  need(dupes(c.faqs.map((f) => f.question)).length === 0, "duplicate FAQ question");
  need(dupes(c.comparison.rows.map((r) => r.label)).length === 0, "duplicate comparison row label");
  c.faqs.forEach((f) => {
    need(words(f.answer) >= 55, `FAQ "${f.question.slice(0, 48)}" answer needs 55+ words`);
    need(f.question.trim().endsWith("?"), `FAQ "${f.question.slice(0, 48)}" is not a question`);
  });
  need(c.comparison.rows.length >= 4, "comparison table needs 4+ rows");
  c.comparison.rows.forEach((r) => need(r.cells.length === c.comparison.columns.length, `row "${r.label}" cell count != columns`));
  need(c.metaTitle.length <= 60, `metaTitle is ${c.metaTitle.length} chars, max 60`);
  need(c.metaDescription.length >= 120 && c.metaDescription.length <= 160, `metaDescription is ${c.metaDescription.length} chars, needs 120-160`);
  const kw = c.primaryKeyword.toLowerCase();
  (["metaTitle", "metaDescription", "h1"] as const).forEach((f) => need(c[f].toLowerCase().includes(kw), `${f} does not contain "${c.primaryKeyword}"`));
  const lower = text.toLowerCase();
  BANNED.forEach((p) => need(!lower.includes(p), `banned claim: "${p.trim()}"`));
  need(c.lastUpdated === "2026-12-14", 'lastUpdated must be "2026-12-14"');
  need(!raw.includes("\r\n"), "file has CRLF line endings");

  if (issues.length) {
    console.error(`FAIL ${slug}\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`PASS ${slug}: ${words(text)} words, ${c.blocks.length} blocks, ${c.faqs.length} FAQs`);
}

void main();
