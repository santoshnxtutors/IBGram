/**
 * Validate, and optionally import, IBGram Resources content files.
 *
 *   npx tsx scripts/resources/import.ts resources-content/dp-mock.json          validate only, no database
 *   npx tsx scripts/resources/import.ts --write resources-content/*.json        validate, then write
 *
 * Content lives in /resources-content/ (gitignored): the repository is public
 * and a question bank in it is a question bank given away. The database is
 * the only other copy, so keep the folder backed up.
 *
 * `.env` DATABASE_URL is the LIVE database. --write upserts products by slug
 * and questions by code, in one transaction per file.
 */
import { readFileSync } from "node:fs";

import { config } from "dotenv";
import { PrismaClient } from "@prisma/client";

import { importResources } from "../../src/lib/resources/importer";
import { validateImport } from "../../src/lib/resources/validate";

config();

const args = process.argv.slice(2);
const write = args.includes("--write");
const files = args.filter((arg) => !arg.startsWith("--"));

async function main() {
  if (files.length === 0) {
    console.error("Usage: npx tsx scripts/resources/import.ts [--write] <file.json>...");
    process.exit(2);
  }
  const db = write ? new PrismaClient() : null;
  let failed = 0;
  try {
    for (const path of files) {
      let json: unknown;
      try {
        json = JSON.parse(readFileSync(path, "utf8"));
      } catch (error) {
        failed += 1;
        console.log(`✗ ${path}: not valid JSON (${error instanceof Error ? error.message : error})`);
        continue;
      }
      const result = db ? await importResources(db, json, { write: true }) : { ...validateImport(json), written: false };
      const status = result.errors.length ? "✗" : "✓";
      console.log(`${status} ${path}: ${result.questions} questions, ${result.marks} marks${"written" in result && result.written ? " — written" : ""}`);
      if ("created" in result && result.written) {
        const r = result as { created: number; updated: number; retired: number; deleted: number };
        console.log(`  created ${r.created}, updated ${r.updated}, retired ${r.retired}, deleted ${r.deleted}`);
      }
      for (const error of result.errors) console.log(`  error: ${error}`);
      for (const warning of result.warnings) console.log(`  warning: ${warning}`);
      if (result.errors.length) failed += 1;
    }
  } finally {
    await db?.$disconnect();
  }
  process.exit(failed ? 1 : 0);
}

void main();
