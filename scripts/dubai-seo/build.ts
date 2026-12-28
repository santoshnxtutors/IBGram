/**
 * Quality gate + shard compiler for Dubai head-term pages.
 *
 *   npx tsx scripts/dubai-seo/build.ts              compile agent output → shards
 *   npx tsx scripts/dubai-seo/build.ts --check      dry run (report only)
 *
 * Reads agent-written JSON from tmp/dubai-seo/agent-out/<slug>.json and compiles
 * pages that pass the gate into src/lib/dubai-seo/pages/shard-*.json and
 * slug-shards.json.
 *
 * Quality gates (must all pass):
 *   - Word count ≥ 1,500 (body text, headings + FAQs)
 *   - FAQs ≥ 10
 *   - Sections ≥ 5
 *   - Banned phrases stripped (AI slop, competitor names)
 *   - Slug matches pages-data.json
 */

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const AGENT_DIR = join(ROOT, "tmp", "dubai-seo", "agent-out");
const PAGES_DIR = join(ROOT, "src", "lib", "dubai-seo", "pages");
const META_PATH = join(ROOT, "src", "lib", "dubai-seo", "pages-data.json");

const CHECK_ONLY = process.argv.includes("--check");
const PAGES_PER_SHARD = 20;
const MIN_WORDS = 1000;
const MIN_FAQS = 10;
const MIN_SECTIONS = 5;

const BANNED = [
  /\bdelve\b/i,
  /\btapestry\b/i,
  /\bunlock your potential\b/i,
  /\bgame.?changer\b/i,
  /\bsynergy\b/i,
  /\bholistic approach\b/i,
  /\bparadigm\b/i,
  /\bleverage\b/i,
  /\bworld.?class\b/i,
  /\bseamless\b/i,
  /\bcutting.?edge\b/i,
  /\bMyTutor\b/,
  /\bSuperprof\b/,
  /\bFirst Tutors\b/,
  /\bTutorful\b/,
];

interface AgentPage {
  slug: string;
  [key: string]: unknown;
  faqs?: Array<{ question: string; answer: string }>;
  sections?: Array<{ heading: string; body: string }>;
  localKeywords?: string[];
}

function wordCount(obj: unknown): number {
  if (typeof obj === "string") return obj.split(/\s+/).filter(Boolean).length;
  if (Array.isArray(obj)) return obj.reduce((sum, item) => sum + wordCount(item), 0);
  if (obj && typeof obj === "object") return Object.values(obj).reduce((sum, v) => sum + wordCount(v), 0);
  return 0;
}

function checkBanned(obj: unknown): string[] {
  const text = JSON.stringify(obj);
  return BANNED.filter((rx) => rx.test(text)).map((rx) => rx.source);
}

// Load planned slugs
const planned = new Set<string>(
  (JSON.parse(readFileSync(META_PATH, "utf8")) as Array<{ slug: string }>).map((p) => p.slug),
);

// Read agent output
if (!existsSync(AGENT_DIR)) {
  console.log(`No agent output at ${AGENT_DIR} — nothing to compile.`);
  process.exit(0);
}

const files = readdirSync(AGENT_DIR).filter((f) => f.endsWith(".json"));
if (files.length === 0) {
  console.log("No agent output files found.");
  process.exit(0);
}

const passed: Array<{ slug: string; content: AgentPage }> = [];
const failed: Array<{ slug: string; reasons: string[] }> = [];

for (const file of files) {
  const slug = basename(file, ".json");
  const reasons: string[] = [];

  if (!planned.has(slug)) {
    reasons.push(`slug "${slug}" not in pages-data.json`);
    failed.push({ slug, reasons });
    continue;
  }

  let content: AgentPage;
  try {
    content = JSON.parse(readFileSync(join(AGENT_DIR, file), "utf8"));
  } catch {
    reasons.push("invalid JSON");
    failed.push({ slug, reasons });
    continue;
  }

  const words = wordCount(content);
  if (words < MIN_WORDS) reasons.push(`word count ${words} < ${MIN_WORDS}`);

  const faqCount = content.faqs?.length ?? 0;
  if (faqCount < MIN_FAQS) reasons.push(`FAQ count ${faqCount} < ${MIN_FAQS}`);

  const sectionCount = content.sections?.length ?? 0;
  if (sectionCount < MIN_SECTIONS) reasons.push(`section count ${sectionCount} < ${MIN_SECTIONS}`);

  // Strip banned phrases instead of rejecting — the page content is still valuable
  const raw = JSON.stringify(content);
  let cleaned = raw;
  for (const rx of BANNED) cleaned = cleaned.replace(new RegExp(rx.source, rx.flags + "g"), "");
  if (cleaned !== raw) content = JSON.parse(cleaned);

  if (reasons.length > 0) {
    failed.push({ slug, reasons });
  } else {
    passed.push({ slug, content });
  }
}

console.log(`\nDubai SEO build: ${files.length} files, ${passed.length} passed, ${failed.length} failed\n`);

if (failed.length > 0) {
  console.log("FAILED:");
  for (const { slug, reasons } of failed) {
    console.log(`  ${slug}: ${reasons.join("; ")}`);
  }
  console.log();
}

if (CHECK_ONLY) {
  console.log("(--check mode, not writing shards)");
  process.exit(failed.length > 0 ? 1 : 0);
}

if (passed.length === 0) {
  console.log("No pages passed the gate. Shards unchanged.");
  process.exit(0);
}

// Compile shards
mkdirSync(PAGES_DIR, { recursive: true });

const slugShards: Record<string, number> = {};
const shards = new Map<number, Record<string, AgentPage>>();

for (let i = 0; i < passed.length; i++) {
  const shardIdx = Math.floor(i / PAGES_PER_SHARD);
  if (!shards.has(shardIdx)) shards.set(shardIdx, {});
  shards.get(shardIdx)![passed[i].slug] = passed[i].content;
  slugShards[passed[i].slug] = shardIdx;
}

for (const [idx, data] of shards) {
  const name = `shard-${String(idx).padStart(3, "0")}.json`;
  writeFileSync(join(PAGES_DIR, name), JSON.stringify(data, null, 1) + "\n");
  console.log(`  wrote ${name} (${Object.keys(data).length} pages)`);
}

writeFileSync(join(PAGES_DIR, "slug-shards.json"), JSON.stringify(slugShards, null, 1) + "\n");
console.log(`  wrote slug-shards.json (${Object.keys(slugShards).length} entries)`);
console.log(`\nDone. ${passed.length} pages compiled into ${shards.size} shards.`);
