/**
 * Gate for the 100 planned NCR posts (50 Gurgaon + 50 Delhi-NCR) in scripts/ncr-blogs/posts/<slug>.md.
 *
 *   npx tsx scripts/ncr-blogs/check.ts <slug>     one post, prints PASS or the problems
 *   npx tsx scripts/ncr-blogs/check.ts --all      every written post + inbound-link counts
 *   ... --all --hashes                             also "PASS <slug> <sha256>" per passing post (write.ts)
 *
 * File format: a JSON header between two `---` lines, then the markdown body.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Plan = { country: string; slug: string; kw: string; cluster: string; lane: string; pillar?: boolean };
type Header = {
  slug: string;
  title: string;
  metaTitle: string;
  metaDescription: string;
  excerpt: string;
  metaKeywords: string[];
  tags: string[];
};

const here = import.meta.dirname;
const POSTS = join(here, "posts");
const plan: Plan[] = JSON.parse(readFileSync(join(here, "plan.json"), "utf8"));
const existing: { slug: string; body: string; country: string }[] = JSON.parse(readFileSync(join(here, "existing.json"), "utf8"));
const routes = new Set(readFileSync(join(here, "routes.txt"), "utf8").split(/\r?\n/).filter(Boolean));
const generalBlog = readdirSync(join(here, "..", "blog-rewrite", "posts")).map((f) => `/blog/${f.replace(/\.md$/, "")}/`);

const newPathsByCountry = (c: string) => new Set(plan.filter((p) => p.country === c).map((p) => `/blog/${c}/${p.slug}/`));
const oldPaths = new Set(existing.map((e) => `/blog/${e.slug}/`));
const validLink = (h: string) =>
  routes.has(h) ||
  newPathsByCountry("gurgaon").has(h) ||
  newPathsByCountry("delhi-ncr").has(h) ||
  oldPaths.has(h) ||
  generalBlog.includes(h);

const EXTERNAL_OK = new Set([
  "https://www.ibo.org/",
  "https://www.ibo.org/programmes/diploma-programme/",
  "https://www.ibo.org/programmes/middle-years-programme/",
  "https://www.ibo.org/programmes/primary-years-programme/",
  "https://www.cambridgeinternational.org/",
  "https://qualifications.pearson.com/",
]);

const FIGURE_KINDS = ["bars", "steps", "stats", "timeline", "line", "donut", "compare", "calendar"];

const BANNED = [
  "in today's fast-paced", "delve", "unlock", "navigate the complexities", "it is important to note", "it's worth noting",
  "in conclusion", "in summary", "moreover", "furthermore", "additionally", "firstly", "the landscape of",
  "educational landscape", "tapestry", "a testament to", "elevate your", "seamless", "robust solution", "leverage the",
  "game-changer", "game changer", "look no further", "rest assured", "dive into", "embark on", "at the end of the day",
  "cutting-edge", "state-of-the-art", "world-class", "unparalleled", "plethora", "myriad of", "harness the power",
  "revolutionise", "revolutionize", "paradigm shift", "in the realm of", "boasts a", "nestled", "vibrant city",
  "bustling", "in essence", "crucially", "notably", "first and foremost", "the key takeaway", "one thing is clear",
  "in the heart of", "stands as a", "plays a vital role", "academic journey", "learning journey", "empower",
  "we understand that", "top-notch", "second to none", "one-stop", "hassle-free", "peace of mind", "needless to say",
  "top-rated", "number one", "no. 1", "#1 ", "tailored to your", "unleash", "supercharge", "ever-evolving",
];

/** Sentence-level liabilities. A sentence that negates the claim is fine. */
const LIABILITIES: Array<[RegExp, string]> = [
  [/\b(approved|accredited|licensed|endorsed|certified|authorised|authorized|recognised|recognized) by (the )?(ibo|international baccalaureate|cambridge|pearson|cbse|ministry)\b.*ib gram|ib gram.*\b(approved|accredited|licensed|endorsed|certified|authorised|authorized) by\b/i, "claims board/regulator approval"],
  [/\b(we|our tutors?|ib gram|a tutor) (will |can |could )?(write|complete|produce|do) (your|the|their|his|her) (child's )?(ia|internal assessment|extended essay|ee|tok essay|coursework|personal project)\b/i, "offers to write coursework"],
  [/\bguarantee(s|d)?\b[^.]{0,40}\b(7|grade|score|result|a\*|improvement|pass|points|admission|place)/i, "grade/result guarantee"],
  [/\b\d[\d,]*\+? (students|families|parents|tutors|learners) (have |has )?(trust|use|chose|choose|taught|helped|rely|enrolled|joined)/i, "IB Gram counts"],
  [/\bib gram\b[^.]{0,60}\b(partner|partnered|partnership) with\b/i, "claims a school partnership"],
  [/\bib gram'?s? (office|centre|center|branch) (in|at) /i, "claims a branch office"],
  [/\b(aggregate ?rating|4\.\d ?(\/ ?5|stars|out of 5))/i, "rating claim"],
  [/\bwithin \d+ (minutes?|mins?|hours?) (guaranteed|every time|always)\b/i, "response-time guarantee"],
  [/\b(every|all) (our )?tutors? (is|are) (an? )?(ib examiner|ib moderator|cambridge examiner)\b/i, "unverifiable examiner claim"],
];
/** A question or a quoted line reports a claim, it does not make it. */
const REPORTED = /\?["”']?$|^["“][^"”]+["”][.!]?$/;
const NEGATION =
  /\b(not|never|no|n't|cannot|without|nobody|no one|none|neither|nor|rather than|instead of|refuse|won't|will not|doesn't|does not|don't|do not)\b/i;

const shingleCache = new Map<string, Set<string>>();
function shingles(key: string, text: string): Set<string> {
  const hit = shingleCache.get(key);
  if (hit) return hit;
  const w = text
    .toLowerCase()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 8 <= w.length; i++) out.add(w.slice(i, i + 8).join(" "));
  shingleCache.set(key, out);
  return out;
}

type Parsed = { header: Header; body: string; hash: string };
const parsedCache = new Map<string, Parsed | string>();
function parse(slug: string): Parsed | string {
  if (!parsedCache.has(slug)) parsedCache.set(slug, parseFile(slug));
  return parsedCache.get(slug)!;
}

function parseFile(slug: string): Parsed | string {
  const file = join(POSTS, `${slug}.md`);
  if (!existsSync(file)) return "file missing";
  const raw = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const hash = createHash("sha256").update(raw).digest("hex");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return "header must sit between two --- lines at the top";
  try {
    return { header: JSON.parse(m[1]) as Header, body: m[2].trim(), hash };
  } catch (e) {
    return `header is not valid JSON: ${(e as Error).message}`;
  }
}

const countWords = (s: string) =>
  s
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/[|#*>`_]+/g, " ")
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w)).length;
const links = (body: string) => [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);

function check(slug: string, allBodies: Map<string, string>): string[] {
  const me = plan.find((p) => p.slug === slug);
  if (!me) return [`${slug} is not in plan.json`];
  const country = me.country;
  const parsed = parse(slug);
  if (typeof parsed === "string") return [parsed];
  const { header: h, body } = parsed;
  const bad: string[] = [];
  const kw = me.kw.toLowerCase();
  const lower = body.toLowerCase();

  // Header
  if (h.slug !== slug) bad.push(`header slug must be "${slug}"`);
  const len = (v: unknown) => (typeof v === "string" ? v.length : -1);
  if (len(h.title) < 40 || len(h.title) > 110) bad.push(`title ${len(h.title)} chars (40-110)`);
  if (len(h.metaTitle) < 30 || len(h.metaTitle) > 62) bad.push(`metaTitle ${len(h.metaTitle)} chars (30-62)`);
  if (len(h.metaDescription) < 130 || len(h.metaDescription) > 165) bad.push(`metaDescription ${len(h.metaDescription)} chars (130-165)`);
  if (len(h.excerpt) < 120 || len(h.excerpt) > 320) bad.push(`excerpt ${len(h.excerpt)} chars (120-320)`);
  if (!Array.isArray(h.metaKeywords) || h.metaKeywords.length < 5 || h.metaKeywords.length > 12) bad.push("metaKeywords needs 5-12 entries");
  else if (!h.metaKeywords.some((k) => k.toLowerCase() === kw)) bad.push(`metaKeywords must include "${me.kw}" exactly`);
  if (!Array.isArray(h.tags) || h.tags.length < 4 || h.tags.length > 8) bad.push("tags needs 4-8 entries");
  else if (!h.tags.includes(country)) bad.push(`tags must include "${country}"`);
  if (!h.title?.toLowerCase().includes(kw) && !h.metaTitle?.toLowerCase().includes(kw)) bad.push("keyword must appear in title or metaTitle");
  if (!h.metaDescription?.toLowerCase().includes(kw)) bad.push("keyword must appear in metaDescription");

  // Length and structure
  const words = countWords(body);
  if (words < 4000) bad.push(`body ${words} words (min 4,000)`);
  if (/^#\s/m.test(body)) bad.push("no H1 (# ) in the body");
  const h2s = [...body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());
  if (h2s.length < 12) bad.push(`${h2s.length} H2s (min 12)`);
  if (h2s.filter((t) => t.endsWith("?")).length < 3) bad.push("need 3+ H2s phrased as questions");
  const first100 = body.split(/\s+/).slice(0, 100).join(" ").toLowerCase();
  if (!first100.includes(kw)) bad.push(`keyword "${me.kw}" must appear in the first 100 words`);
  const kwCount = lower.split(kw).length - 1;
  if (kwCount < 4 || kwCount > 22) bad.push(`keyword appears ${kwCount}x (4-22)`);
  const tables = body.match(/^\s*\|[\s:|-]+\|\s*$/gm)?.length ?? 0;
  if (tables < 3) bad.push(`${tables} tables (min 3)`);
  if (!/^1\.\s/m.test(body)) bad.push("needs a numbered list");

  // Figures
  const figs = [...body.matchAll(/^:::([a-z]+)\s+\S.*$/gm)].map((m) => m[1]);
  const data = figs.filter((k) => FIGURE_KINDS.includes(k));
  const unknown = figs.filter((k) => !FIGURE_KINDS.includes(k) && k !== "quiz" && k !== "checklist");
  if (unknown.length) bad.push(`unknown figure kinds: ${[...new Set(unknown)].join(", ")}`);
  if (data.length < 6) bad.push(`${data.length} data figures (min 6)`);
  if (new Set(data).size < 4) bad.push(`${new Set(data).size} figure kinds (min 4 different)`);
  if (!figs.includes("quiz")) bad.push("needs one :::quiz block");
  if (!figs.includes("checklist")) bad.push("needs one :::checklist block");
  const opens = (body.match(/^:::[a-z]+\s+\S/gm) ?? []).length;
  const closes = (body.match(/^:::\s*$/gm) ?? []).length;
  if (opens !== closes) bad.push(`${opens} figure openings vs ${closes} ":::" closings`);
  for (const block of body.matchAll(/^:::(quiz|checklist)\s+.+\n([\s\S]*?)^:::\s*$/gm)) {
    const lines = block[2].split("\n").map((l) => l.trim()).filter(Boolean);
    const rows = lines.filter((l) => l.includes("|"));
    const cells = rows.map((r) => r.split("|").map((c) => c.trim()));
    if (lines.some((l) => l.startsWith("|") || l.endsWith("|"))) bad.push(`${block[1]} lines must not start or end with "|"`);
    if (block[1] === "quiz") {
      if (rows.length < 3 || rows.length > 6) bad.push(`quiz has ${rows.length} questions (3-6)`);
      if (cells.some((c) => c.length < 3 || c.some((x) => !x))) bad.push("each quiz row: question | correct | wrong (| wrong...), no empty cells");
      if (cells.some((c) => new Set(c.slice(1).map((x) => x.toLowerCase())).size !== c.length - 1)) bad.push("quiz options in a row must all differ");
      if (new Set(cells.map((c) => c[0].toLowerCase())).size !== cells.length) bad.push("quiz questions must all differ");
      if (lines.length - rows.length > 1) bad.push("a quiz takes at most one note line (a line without |)");
    } else {
      if (rows.length < 5 || rows.length > 12) bad.push(`checklist has ${rows.length} items (5-12)`);
      if (lines.length !== rows.length) bad.push("every checklist line must be item | detail");
      if (cells.some((c) => c.length !== 2 || !c[0])) bad.push("each checklist row: item | detail (exactly one |)");
    }
  }

  // FAQ
  const faq = body.split(/^## /m).find((s) => s.startsWith("Frequently Asked Questions"));
  if (!faq) bad.push('needs "## Frequently Asked Questions"');
  else {
    const qs = [...faq.matchAll(/^###\s+(.+)$/gm)].map((m) => m[1].trim());
    if (qs.length < 10 || qs.length > 15) bad.push(`${qs.length} FAQs (10-15)`);
    if (qs.some((q) => !q.endsWith("?"))) bad.push("every FAQ heading must end with ?");
  }

  // Links
  const all = links(body);
  const internal = all.filter((l) => l.startsWith("/"));
  const external = all.filter((l) => /^https?:/.test(l));
  const broken = [...new Set(internal.filter((l) => !validLink(l)))];
  if (broken.length) bad.push(`links not live or not trailing-slashed: ${broken.join(" ")}`);
  const badExt = external.filter((l) => !EXTERNAL_OK.has(l));
  if (badExt.length) bad.push(`external links not on the allow-list: ${badExt.join(" ")}`);
  if (external.length > 3) bad.push(`${external.length} external links (max 3)`);
  if (internal.length < 16) bad.push(`${internal.length} internal links (min 16)`);
  const myBlogs = new Set(internal.filter((l) => l.startsWith(`/blog/${country}/`) && l !== `/blog/${country}/${slug}/`));
  if (myBlogs.size < 7) bad.push(`${myBlogs.size} distinct /blog/${country}/ posts linked (min 7)`);
  const siblings = plan.filter((p) => p.cluster === me.cluster && p.slug !== slug).map((p) => `/blog/${p.country}/${p.slug}/`);
  const sibLinked = siblings.filter((s) => myBlogs.has(s) || internal.includes(s));
  if (sibLinked.length < Math.min(3, siblings.length)) bad.push(`${sibLinked.length} cluster siblings linked (min 3)`);
  if (me.pillar && sibLinked.length < siblings.length) {
    bad.push(`pillar must link every sibling; missing ${siblings.filter((s) => !sibLinked.includes(s)).join(" ")}`);
  }
  const myOld = new Set(existing.filter((e) => e.country === country).map((e) => `/blog/${e.slug}/`));
  if ([...internal].filter((l) => myOld.has(l)).length < 2) bad.push(`link 2+ of the older live ${country} posts`);
  const landing = new Set(internal.filter((l) => !l.startsWith("/blog/")));
  if (landing.size < 4) bad.push(`${landing.size} distinct non-blog landing pages linked (min 4)`);
  if (!internal.includes("/contact-us/")) bad.push("link /contact-us/ in the closing CTA");
  if (internal.includes(`/blog/${country}/${slug}/`)) bad.push("do not link the post to itself");

  // Voice and honesty
  for (const phrase of BANNED) if (lower.includes(phrase)) bad.push(`banned phrase: "${phrase}"`);
  const dashes = (body.match(/—/g) ?? []).length;
  if (dashes > 12) bad.push(`${dashes} em dashes (max 12)`);
  const sentences = body.split(/(?<=[.!?])\s+|\n+|\s*\|\s*/).filter((s) => s.trim());
  for (const [re, why] of LIABILITIES) {
    const hit = sentences.find((s) => re.test(s) && !NEGATION.test(s) && !REPORTED.test(s.trim()));
    if (hit) bad.push(`${why}: "${hit.slice(0, 140)}"`);
  }
  if (!/not affiliated/i.test(body)) bad.push('state once that IB Gram is "not affiliated" with the IB, Cambridge, Pearson or schools named');

  // Uniqueness against every other post, new and old
  const mine = shingles(slug, body);
  for (const [other, text] of allBodies) {
    if (other === slug) continue;
    const theirs = shingles(other, text);
    let shared = 0;
    for (const s of mine) if (theirs.has(s)) shared++;
    const pct = mine.size ? (shared / mine.size) * 100 : 0;
    if (pct > 8) bad.push(`shares ${pct.toFixed(1)}% of 8-word phrases with ${other} (max 8%)`);
  }
  return bad;
}

function corpus(): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of existing) m.set(`old:${e.slug}`, e.body);
  if (existsSync(POSTS)) {
    for (const f of readdirSync(POSTS).filter((f) => f.endsWith(".md"))) {
      const p = parse(f.replace(/\.md$/, ""));
      if (typeof p !== "string") m.set(f.replace(/\.md$/, ""), p.body);
    }
  }
  return m;
}

const arg = process.argv[2];
const HASHES = process.argv.includes("--hashes");
const bodies = corpus();
if (arg === "--all") {
  const written = plan.filter((p) => bodies.has(p.slug));
  const inbound = new Map<string, number>(plan.map((p) => [p.slug, 0]));
  let pass = 0;
  for (const p of written) {
    for (const l of new Set(links(bodies.get(p.slug)!))) {
      const m = l.match(/^\/blog\/(gurgaon|delhi-ncr)\/([^/]+)\/$/);
      if (m && inbound.has(m[2]) && m[2] !== p.slug) inbound.set(m[2], inbound.get(m[2])! + 1);
    }
    const bad = check(p.slug, bodies);
    if (bad.length === 0) {
      pass++;
      const parsed = parse(p.slug);
      if (HASHES && typeof parsed !== "string") console.log(`PASS ${p.slug} ${parsed.hash}`);
    } else console.log(`FAIL ${p.slug}\n  - ${bad.join("\n  - ")}`);
  }
  const words = written.map((p) => countWords(bodies.get(p.slug)!)).sort((a, b) => a - b);
  console.log(`\n${pass}/${written.length} written posts pass; ${plan.length - written.length} not written yet`);
  if (words.length) console.log(`words: min ${words[0]}, median ${words[Math.floor(words.length / 2)]}, max ${words.at(-1)}`);
  const weak = [...inbound].filter(([, n]) => n < 3).map(([s, n]) => `${s}(${n})`);
  console.log(`posts with <3 inbound links from other new posts: ${weak.length}${weak.length && weak.length <= 60 ? `\n  ${weak.join(" ")}` : ""}`);
} else if (arg) {
  const bad = check(arg, bodies);
  console.log(bad.length ? `FAIL ${arg}\n  - ${bad.join("\n  - ")}` : `PASS ${arg} (${countWords(bodies.get(arg) ?? "")} words)`);
  if (bad.length) process.exitCode = 1;
} else {
  console.error("usage: check.ts <slug> | --all");
  process.exitCode = 1;
}
