/**
 * Prints one writer's brief for a planned Resources post.
 *
 *   npx tsx scripts/resources-blogs/brief.ts <slug>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Plan = { slug: string; kw: string; cluster: string; lane: string; products: string[]; pillar?: boolean };
type Fact = { slug: string; title: string; includes: string[] | null; pool: string | null };

const here = import.meta.dirname;
const plan: Plan[] = JSON.parse(readFileSync(join(here, "plan.json"), "utf8"));
const facts: Fact[] = JSON.parse(readFileSync(join(here, "facts.json"), "utf8"));
const factsMd = readFileSync(join(here, "FACTS.md"), "utf8");
const live: { path: string; title: string }[] = JSON.parse(readFileSync(join(here, "live-posts.json"), "utf8"));
const routes = readFileSync(join(here, "routes.txt"), "utf8").split(/\r?\n/).filter(Boolean);

const slug = process.argv[2];
const me = plan.find((p) => p.slug === slug);
if (!me) {
  console.error(`unknown slug: ${slug}`);
  process.exit(1);
}

const STOP = new Set(["and", "the", "for", "with", "your", "what", "how", "guide", "practice", "questions", "ib", "igcse", "myp", "tutor", "tutors", "blog"]);
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));
const mine = words(`${me.slug} ${me.kw} ${me.lane} ${me.cluster}`);
const score = (text: string) => [...words(text)].filter((w) => mine.has(w)).length;

/** The FACTS.md section for one product ("## <title>" up to the next "## "). */
function section(productSlug: string): string {
  const f = facts.find((x) => x.slug === productSlug);
  if (!f) return `(no facts for ${productSlug})`;
  const start = factsMd.indexOf(`## ${f.title}\n`);
  if (start < 0) return `(no FACTS.md section for ${f.title})`;
  const next = factsMd.indexOf("\n## ", start + 3);
  return factsMd.slice(start, next < 0 ? undefined : next).trim();
}

console.log(`# Brief: ${me.slug}\n`);
console.log(`URL: /blog/${me.slug}/`);
console.log(`kw: ${me.kw}`);
console.log(`cluster: ${me.cluster}${me.pillar ? "  (PILLAR: link every sibling in a 'Related guides' H2)" : ""}`);
console.log(`lane: ${me.lane}\n`);

console.log("## Products you must link and describe (facts are the only source)\n");
const shown = new Set<string>();
for (const p of me.products) {
  console.log(section(p) + "\n");
  shown.add(p);
  const f = facts.find((x) => x.slug === p);
  // A bundle or year product draws on other products: show their facts too, briefly.
  for (const extra of [...(f?.includes ?? []), ...(f?.pool ? [f.pool] : [])]) {
    if (shown.has(extra)) continue;
    shown.add(extra);
    console.log(`(context, linked from ${p}) ` + section(extra).split("\n### ")[0] + "\n");
  }
}

console.log("## Cluster siblings (link at least 3, or all if fewer; their lanes are theirs, not yours)");
for (const p of plan.filter((p) => p.cluster === me.cluster && p.slug !== me.slug)) {
  console.log(`- /blog/${p.slug}/  [${p.kw}]  ${p.lane}`);
}
console.log("\n## Other new posts in this batch (link 2+ where genuinely relevant)");
for (const p of plan.filter((p) => p.cluster !== me.cluster)) console.log(`- /blog/${p.slug}/  [${p.kw}]`);

console.log("\n## Older live posts most related to your lane (link 2+; do not repeat their ground)");
const general = live.filter((p) => !/^\/blog\/[^/]+\/[^/]+\/$/.test(p.path));
for (const p of general.map((p) => ({ p, s: score(`${p.path} ${p.title}`) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 20)) {
  console.log(`- ${p.p.path}  ${p.p.title}`);
}

console.log("\n## Landing pages (link 3+ distinct; most relevant first)");
const landing = routes.filter((r) => /^\/(programmes|courses|igcse|ib-tutors|igcse-tutors|india|online)/.test(r) && !r.startsWith("/resources/"));
for (const r of landing.map((r) => ({ r, s: score(r) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.r.length - b.r.length).slice(0, 25)) {
  console.log(`- ${r.r}`);
}
console.log("- /programmes/myp/  /programmes/dp/  /igcse/  /resources/  (always valid)");
console.log("\nMore: grep scripts/resources-blogs/routes.txt (every live non-blog URL, exact with trailing slash).");
