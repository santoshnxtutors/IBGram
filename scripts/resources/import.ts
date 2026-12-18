/**
 * Validate, and optionally import, IBGram Resources content files.
 *
 *   npx tsx scripts/resources/import.ts resources-content/dp-mock.json          validate only, no database
 *   npx tsx scripts/resources/import.ts --write resources-content/*.json        validate, then write
 *   npx tsx scripts/resources/import.ts resources-content/myp-extended-maths-4-5/*.json
 *                                       a suite: its full file (the tree) and its per-topic and per-mock
 *                                       files together; without a database the topic files are checked
 *                                       against the tree in the full file. Put the full file first.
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
import { readSuite, type SuiteContent } from "../../src/lib/resources/suite-tree";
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
  // Validate-only: trees from the full suite files in this run, for their partial files.
  const trees = new Map<string, SuiteContent>();
  const programmes = new Map<string, string>();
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
      const file = json as { only?: unknown; product?: { slug?: string; kind?: string; content?: unknown; programme?: string } };
      if (!db && file?.product?.kind === "suite" && file.only === undefined && file.product.content && file.product.slug) {
        trees.set(file.product.slug, readSuite(file.product.content));
        if (file.product.programme) programmes.set(file.product.slug, file.product.programme);
      }
      const result = db
        ? await importResources(db, json, { write: true })
        : {
            ...validateImport(json, {
              suite: trees.get(file?.product?.slug ?? ""),
              programme: programmes.get(file?.product?.slug ?? ""),
            }),
            written: false,
          };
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
