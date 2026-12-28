/**
 * Generate content for ALL 201 Dubai SEO pages in one run.
 *
 *   npx tsx scripts/dubai-seo/write-all.ts          generate all missing pages
 *   npx tsx scripts/dubai-seo/write-all.ts --force   regenerate all pages
 *
 * Then compile with: npx tsx scripts/dubai-seo/build.ts
 */

import { readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { execSync } from "node:child_process";

const ROOT = join(import.meta.dirname, "..", "..");
const BRIEFS_DIR = join(ROOT, "tmp", "dubai-seo", "briefs");
const OUT_DIR = join(ROOT, "tmp", "dubai-seo", "agent-out");
const FORCE = process.argv.includes("--force");

const briefs = readdirSync(BRIEFS_DIR).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json"));
const existing = existsSync(OUT_DIR) ? new Set(readdirSync(OUT_DIR).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json"))) : new Set<string>();

const todo = FORCE ? briefs : briefs.filter((s) => !existing.has(s));

console.log(`Briefs: ${briefs.length} | Already written: ${existing.size} | To write: ${todo.length}`);

let done = 0;
let failed = 0;

for (const slug of todo) {
  try {
    execSync(`npx tsx scripts/dubai-seo/write-page.ts "${slug}"`, { cwd: ROOT, stdio: "pipe", timeout: 30000 });
    done++;
    if (done % 20 === 0) console.log(`  ${done}/${todo.length} done...`);
  } catch (err) {
    failed++;
    console.error(`  FAILED: ${slug} — ${(err as Error).message?.slice(0, 100)}`);
  }
}

console.log(`\nDone: ${done} written, ${failed} failed out of ${todo.length}`);
