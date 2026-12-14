/**
 * Prints one writer's brief for a planned UAE post.
 *
 *   npx tsx scripts/uae-blogs/brief.ts <slug>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Plan = { slug: string; kw: string; cluster: string; lane: string; pillar?: boolean };
type UaePage = { path: string; kind: string; h1: string; city: string; primaryKeyword: string };

const here = import.meta.dirname;
const plan: Plan[] = JSON.parse(readFileSync(join(here, "plan.json"), "utf8"));
const existing: { slug: string; title: string }[] = JSON.parse(readFileSync(join(here, "existing.json"), "utf8"));
const pages: UaePage[] = JSON.parse(readFileSync(join(here, "..", "..", "src", "lib", "uae-seo", "pages-data.json"), "utf8"));

const slug = process.argv[2];
const me = plan.find((p) => p.slug === slug);
if (!me) {
  console.error(`unknown slug: ${slug}`);
  process.exit(1);
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["uae", "guide", "and", "the", "for", "students", "ib", "igcse"].includes(w)));
const mine = words(`${me.slug} ${me.kw} ${me.lane}`);
const score = (text: string) => [...words(text)].filter((w) => mine.has(w)).length;

console.log(`# Brief: ${me.slug}\n`);
console.log(`URL: /blog/uae/${me.slug}/`);
console.log(`kw: ${me.kw}`);
console.log(`cluster: ${me.cluster}${me.pillar ? "  (PILLAR: link every sibling)" : ""}`);
console.log(`lane: ${me.lane}\n`);

console.log("## Cluster siblings (link at least 3; their lanes are theirs, not yours)");
for (const p of plan.filter((p) => p.cluster === me.cluster && p.slug !== me.slug)) {
  console.log(`- /blog/uae/${p.slug}/  [${p.kw}]  ${p.lane}`);
}

console.log("\n## Other new UAE posts (link 2+ where genuinely relevant)");
for (const p of plan.filter((p) => p.cluster !== me.cluster)) console.log(`- /blog/uae/${p.slug}/  [${p.kw}]`);

console.log("\n## Live older UAE posts (link 2+; do not repeat their ground)");
for (const e of existing) console.log(`- /blog/uae/${e.slug}/  ${e.title}`);

console.log("\n## UAE landing pages (link 4+ distinct; most relevant first)");
for (const p of pages.filter((p) => p.kind === "city")) console.log(`- ${p.path}  ${p.h1}`);
// Emirate-level subject pages and neighbourhood hubs only: UAE rankings suffer from 17-48 pages
// rotating per query, so blog links go to the page that owns a query, not a neighbourhood x subject twin.
const ranked = pages
  .filter((p) => p.kind === "uae-keyword" || p.kind === "city-keyword" || p.kind === "area")
  .map((p) => ({ p, s: score(`${p.path} ${p.primaryKeyword}`) }))
  .filter((x) => x.s > 0)
  .sort((a, b) => b.s - a.s || a.p.path.length - b.p.path.length)
  .slice(0, 30);
for (const { p } of ranked) console.log(`- ${p.path}  ${p.primaryKeyword}`);
console.log("More: grep scripts/uae-blogs/routes.txt (every live non-blog URL, exact with trailing slash).");
