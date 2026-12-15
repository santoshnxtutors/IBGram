/**
 * Prints one writer's brief for a planned NCR post (Gurgaon or Delhi-NCR).
 *
 *   npx tsx scripts/ncr-blogs/brief.ts <slug>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Plan = { country: string; slug: string; kw: string; cluster: string; lane: string; pillar?: boolean };

const here = import.meta.dirname;
const plan: Plan[] = JSON.parse(readFileSync(join(here, "plan.json"), "utf8"));
const existing: { slug: string; title: string; country: string }[] = JSON.parse(readFileSync(join(here, "existing.json"), "utf8"));
const routes = readFileSync(join(here, "routes.txt"), "utf8").split(/\r?\n/).filter(Boolean);

const slug = process.argv[2];
const me = plan.find((p) => p.slug === slug);
if (!me) {
  console.error(`unknown slug: ${slug}`);
  process.exit(1);
}
const country = me.country; // "gurgaon" | "delhi-ncr"
const cityWords = country === "gurgaon" ? ["gurugram", "gurgaon"] : ["delhi", "noida", "ghaziabad", "faridabad", "ncr"];

console.log(`# Brief: ${me.slug}\n`);
console.log(`URL: /blog/${country}/${me.slug}/`);
console.log(`kw: ${me.kw}`);
console.log(`cluster: ${me.cluster}${me.pillar ? "  (PILLAR: link every sibling)" : ""}`);
console.log(`lane: ${me.lane}\n`);

console.log("## Cluster siblings (link at least 3; their lanes are theirs, not yours)");
for (const p of plan.filter((p) => p.cluster === me.cluster && p.slug !== me.slug)) {
  console.log(`- /blog/${p.country}/${p.slug}/  [${p.kw}]  ${p.lane}`);
}

console.log(`\n## Other new ${country} posts (link 2+ where genuinely relevant)`);
for (const p of plan.filter((p) => p.country === country && p.cluster !== me.cluster)) {
  console.log(`- /blog/${p.country}/${p.slug}/  [${p.kw}]`);
}

console.log(`\n## Live older ${country === "gurgaon" ? "Gurgaon" : "Delhi/Noida/Ghaziabad/Faridabad"} posts (link 2+; do not repeat their ground)`);
for (const e of existing.filter((e) => e.country === country)) console.log(`- /blog/${e.slug}/  ${e.title}`);

console.log("\n## Landing pages to link (4+ distinct; most relevant first)");
const score = (route: string) => cityWords.filter((w) => route.toLowerCase().includes(w)).length;
const relevant = routes
  .filter((r) => !r.startsWith("/blog/"))
  .map((r) => ({ r, s: score(r) }))
  .filter((x) => x.s > 0)
  .sort((a, b) => b.s - a.s || a.r.length - b.r.length)
  .slice(0, 40);
for (const { r } of relevant) console.log(`- ${r}`);
console.log(`More: grep scripts/ncr-blogs/routes.txt (every live non-blog URL, exact with trailing slash).`);
