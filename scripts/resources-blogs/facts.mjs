/**
 * Builds scripts/resources-blogs/FACTS.md + facts.json from the gitignored resources-content/ folder:
 * what every live Resources product contains, for the blog writers. Metadata only (titles, topic
 * names, key ideas, counts, mock summaries): never a question stem, part or solution, because the
 * repository is public and the bank is paid content.
 *
 *   node scripts/resources-blogs/facts.mjs
 *
 * Product model (src/lib/resources): a 4-5 suite owns the questions; a year or Standard product
 * points at it with details.pool + details.years (+ details.tier "standard"); a bundle lists
 * details.includes. Topics carry year and extended (Extended-only); mocks carry year, tier, elite.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const CONTENT = join(ROOT, "resources-content");
const OUT = import.meta.dirname;

const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const access = (days) => (days >= 700 ? "two school years (24 months)" : days >= 360 ? "12 months" : `${days} days`);
/** A floor a writer can say as "more than": 3,322 -> "3,300+". */
const floor = (n) => (n >= 1000 ? `${(Math.floor(n / 100) * 100).toLocaleString("en")}+` : n >= 100 ? `${Math.floor(n / 10) * 10}+` : String(n));

const files = [];
for (const entry of readdirSync(CONTENT, { withFileTypes: true })) {
  if (entry.isDirectory()) {
    for (const f of readdirSync(join(CONTENT, entry.name))) if (f.endsWith(".json")) files.push(join(CONTENT, entry.name, f));
  } else if (entry.name.endsWith(".json")) {
    files.push(join(CONTENT, entry.name));
  }
}

const products = new Map();
const questions = new Map(); // owning product slug -> question metadata (no text)
for (const file of files) {
  const j = read(file);
  const p = j.product;
  if (!p?.slug) continue;
  const had = products.get(p.slug);
  // The full file (no `only`) carries the content tree; partial files repeat a thinner product.
  if (!had || (j.only === undefined && p.content)) products.set(p.slug, { ...had, ...p });
  const qs = (j.questions ?? []).map((q) => ({
    mode: q.mode ?? null,
    topic: q.topic ?? null,
    mock: q.mock ?? null,
    extended: !!q.extended,
    criteria: q.criteria ?? [...new Set((q.parts ?? []).map((pt) => pt.criterion).filter(Boolean))],
    calculator: q.calculator ?? null,
    kinds: [...new Set((q.parts ?? []).map((pt) => pt.kind).filter(Boolean))],
    marks: (q.parts ?? []).reduce((n, pt) => n + (Number(pt.marks) || 0), 0),
  }));
  if (qs.length) questions.set(p.slug, [...(questions.get(p.slug) ?? []), ...qs]);
}

const tally = (arr, key) => {
  const m = new Map();
  for (const x of arr) for (const v of [].concat(key(x))) if (v !== null && v !== undefined && v !== "") m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
};

/** Topics, mocks and questions one product opens. */
function scope(p) {
  const pool = p.details?.pool ? products.get(p.details.pool) : p;
  const years = p.details?.years ?? null;
  const standard = p.details?.tier === "standard";
  const c = pool?.content ?? {};
  const topics = (c.branches ?? [])
    .flatMap((b) => (b.topics ?? []).map((t) => ({ branch: b.title, key: `${b.slug}/${t.slug}`, ...t })))
    .filter((t) => (!years || t.year == null || years.includes(t.year)) && !(standard && t.extended));
  const mocks = (c.mocks ?? []).filter(
    (m) => (!years || m.year == null || years.includes(m.year)) && (standard ? m.tier !== "extended" : m.tier !== "standard"),
  );
  const topicKeys = new Set(topics.map((t) => t.key));
  const mockKeys = new Set(mocks.map((m) => m.key));
  const qs = (questions.get(pool?.slug) ?? []).filter((q) =>
    q.mock ? mockKeys.has(q.mock) : (!q.topic || topicKeys.has(q.topic)) && !(standard && q.extended),
  );
  return { pool, topics, mocks, qs, skills: c.skills ?? [], standard };
}

const facts = [];
const ordered = [...products.values()].sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || a.slug.localeCompare(b.slug));
for (const p of ordered) {
  const own = p.kind === "bundle" ? null : scope(p);
  const included = p.details?.includes ?? null;
  const bundleQs = included ? included.flatMap((s) => (products.get(s) ? scope(products.get(s)).qs : [])) : null;
  const qs = own ? own.qs : bundleQs ?? [];
  facts.push({
    slug: p.slug,
    url: `/resources/${p.slug}/`,
    kind: p.kind,
    programme: p.programme ?? null,
    subject: p.subject ?? null,
    level: p.level ?? null,
    code: p.code ?? null,
    title: p.title,
    summary: p.summary ?? null,
    // Bundle descriptions quote prices; prices never go in a post.
    description: (p.description ?? "").replace(/\s*Bought one by one[^.]*\.([^.]*cost[^.]*\.)?/i, "").trim(),
    access: access(p.accessDays ?? 365),
    years: p.details?.years ?? null,
    tier: p.details?.tier ?? (p.slug.includes("extended") ? "extended" : null),
    pool: p.details?.pool ?? null,
    includes: included,
    outline: p.details?.outline ?? [],
    questions: qs.length ? floor(qs.length) : null,
    modes: tally(qs, (q) => q.mode).map(([k, n]) => `${k} ${floor(n)}`),
    criteria: tally(qs, (q) => q.criteria).map(([k, n]) => `${k} ${floor(n)}`),
    answerTypes: tally(qs, (q) => q.kinds).map(([k]) => k),
    calculator: qs.length ? `${Math.round((qs.filter((q) => q.calculator).length / qs.length) * 100)}% of questions allow a calculator` : null,
    topics: (own?.topics ?? []).map((t) => ({ branch: t.branch, title: t.title, year: t.year ?? null, extendedOnly: !!t.extended, keyIdeas: t.keyIdeas ?? null, subtopics: (t.subtopics ?? []).filter((s) => !(own.standard && s.extended === true)).map((s) => s.title) })),
    skills: (own?.skills ?? []).map((s) => ({ title: s.title, subs: (s.subs ?? []).map((x) => x.title) })),
    mocks: (own?.mocks ?? []).map((m) => ({ title: m.title, year: m.year ?? null, minutes: m.minutes ?? null, levelUp: !!m.elite, summary: m.summary ?? null })),
    otherContent: own && p.content ? Object.keys(p.content).filter((k) => !["branches", "skills", "mocks"].includes(k)) : [],
  });
}

let md = `# Resources facts (generated by facts.mjs from resources-content/; do not edit by hand)\n\n`;
md += [
  "Rules for using these facts in a post:",
  "- State only what is here about what a product contains. Counts are floors: write \"more than 3,300 questions\", never an exact count.",
  "- Never quote a price in any currency. Prices change and every buyer sees their own currency: say the product page shows the current price.",
  "- Every question is ORIGINAL, written by IB Gram tutors in the style of the current guides. These are NOT IB, Cambridge or Pearson past papers and NOT official mark schemes; never imply otherwise.",
  "- Never copy or paraphrase a question from the bank. Write your own fresh examples.",
  "- Mock titles and summaries below are product facts; you may name them.",
  "",
].join("\n");
for (const f of facts) {
  md += `## ${f.title}\n\n`;
  md += `- URL (buy/see): ${f.url}\n- Kind: ${f.kind}${f.programme ? ` · ${f.programme}` : ""}${f.subject ? ` · ${f.subject}` : ""}${f.level ? ` · ${f.level}` : ""}${f.code ? ` · ${f.code}` : ""}${f.tier ? ` · ${f.tier} tier` : ""}\n`;
  md += `- Access: ${f.access}${f.years ? ` · MYP ${f.years.join(" and ")}` : ""}${f.pool ? ` · draws on /resources/${f.pool}/` : ""}\n`;
  if (f.summary) md += `- Summary: ${f.summary}\n`;
  if (f.description) md += `- Description: ${f.description}\n`;
  if (f.outline.length) md += `- Outline: ${f.outline.join("; ")}\n`;
  if (f.includes) md += `- Includes: ${f.includes.map((s) => `/resources/${s}/`).join(", ")}\n`;
  if (f.questions) md += `- Questions: ${f.questions} (${f.modes.join(", ")}). Modes: bank = topic question bank; ladder = 5-rung practice ladder; mastery = 360° mastery, six angles per skill; paper = questions inside timed mocks/tests\n`;
  if (f.criteria.length) md += `- Criteria tagged: ${f.criteria.join(", ")}\n`;
  if (f.calculator) md += `- ${f.calculator}\n`;
  if (f.answerTypes.length) md += `- Answer types the marker accepts: ${f.answerTypes.join(", ")} (num = number, expr = algebraic expression, mcq = multiple choice, chem = chemical/symbol equation, self = self-marked against the scheme)\n`;
  if (f.otherContent.length) md += `- Other content blocks: ${f.otherContent.join(", ")}\n`;
  if (f.topics.length) {
    md += `\n### Topics (${f.topics.length})\n\n| Branch | Topic | MYP year | Key ideas |\n|---|---|---|---|\n`;
    for (const t of f.topics) md += `| ${t.branch} | ${t.title}${t.extendedOnly ? " (Extended only)" : ""} | ${t.year ?? "both"} | ${(t.keyIdeas ?? "").replace(/\|/g, "/")} |\n`;
  }
  if (f.skills.length) md += `\n### Skills map\n\n${f.skills.map((s) => `- ${s.title}: ${s.subs.join("; ")}`).join("\n")}\n`;
  if (f.mocks.length) md += `\n### Timed mocks, tests and papers (${f.mocks.length})\n\n${f.mocks.map((m) => `- ${m.title}${m.year ? ` (MYP ${m.year})` : ""}${m.minutes ? `, ${m.minutes} minutes` : ""}${m.levelUp ? ", Level up paper" : ""}${m.summary ? `: ${m.summary}` : ""}`).join("\n")}\n`;
  md += "\n";
}

writeFileSync(join(OUT, "facts.json"), JSON.stringify(facts, null, 1) + "\n");
writeFileSync(join(OUT, "FACTS.md"), md);
console.log(`${facts.length} products -> FACTS.md (${Math.round(md.length / 1024)} KB), facts.json`);
for (const f of facts) console.log(`${f.slug.padEnd(38)} ${f.kind.padEnd(8)} q=${(f.questions ?? "-").padEnd(7)} topics=${String(f.topics.length).padEnd(3)} mocks=${String(f.mocks.length).padEnd(3)} ${f.otherContent.join("/")}`);
