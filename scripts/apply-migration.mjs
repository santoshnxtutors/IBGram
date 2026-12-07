#!/usr/bin/env node
/**
 * Applies one generated migration file in a SINGLE transaction.
 *
 *   node scripts/apply-migration.mjs database/migrations/phase2/001-ledger-views-bulk-export.sql
 *   node scripts/apply-migration.mjs <file> --dry-run
 *
 * Why not `prisma db execute --file`: that runs the statements as-is, and the
 * generated SQL carries no BEGIN/COMMIT, so each statement autocommits. A
 * failure on statement 30 of 38 leaves a half-built schema that the next run
 * then collides with. Here everything commits together or nothing does.
 *
 * Three guards, in order:
 *   1. Refuses any file containing DROP / TRUNCATE / DELETE FROM / ALTER COLUMN.
 *   2. Reports which of the file's own tables already exist, and refuses a
 *      partial state rather than guessing.
 *   3. Runs inside one transaction, so a mid-file failure rolls back.
 */
import { existsSync, readFileSync } from "node:fs";

import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

dotenv.config({ quiet: true });

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const file = args.find((arg) => !arg.startsWith("--"));

if (!file) {
  console.error("Usage: node scripts/apply-migration.mjs <path-to.sql> [--dry-run]");
  process.exit(1);
}
if (!existsSync(file)) {
  console.error(`Cannot find ${file}. Run this from the repository root.`);
  process.exit(1);
}

const sql = readFileSync(file, "utf8");

/**
 * Split SQL into statements, respecting dollar-quoted bodies.
 *
 * This used to be `sql.split(/;\s*$/m)` with the comment "No function bodies
 * and no DO blocks, so splitting on that is safe for these files." That
 * assumption stopped being true and nothing caught it, because the failure
 * does not look like a parser bug — it looks like a database problem.
 *
 * A `DO $$ ... END $$;` block contains semicolons INSIDE its body. Splitting
 * on them shreds one valid statement into a handful of invalid fragments, the
 * first of which Postgres rejects. The whole migration then rolls back with a
 * raw `$executeRawUnsafe` error that names neither the file nor the real
 * cause. The tell was in the dry-run all along: it reported Phase 11 as "21
 * statements" when the file contains 12.
 *
 * It silently blocked THREE migrations — phase8/003 (ReviewRequest),
 * phase9/001 (GscIndexRequest) and phase11/001 (the Studio) — which is why
 * those tables were missing from a database whose other migrations had all
 * applied cleanly.
 *
 * The scanner below tracks the three contexts in which a `;` is not a
 * statement boundary: inside `$tag$ ... $tag$`, inside a `'...'` literal, and
 * inside a `-- ...` line comment. Anything else splits as before.
 */
function splitStatements(text) {
  const out = [];
  let start = 0;
  let i = 0;
  /** The open dollar-quote tag, e.g. "$$" or "$body$", or null at top level. */
  let dollarTag = null;
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < text.length) {
    const rest = text.slice(i);

    if (inLineComment) {
      if (text[i] === "\n") inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (rest.startsWith("*/")) {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (dollarTag) {
      if (rest.startsWith(dollarTag)) {
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      i += 1;
      continue;
    }
    if (inSingle) {
      // '' is an escaped quote inside a literal, not the end of one.
      if (rest.startsWith("''")) {
        i += 2;
        continue;
      }
      if (text[i] === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (rest.startsWith("--")) {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (rest.startsWith("/*")) {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (text[i] === "'") {
      inSingle = true;
      i += 1;
      continue;
    }
    // $$ or $tag$ — the tag is letters, digits and underscores.
    const dollar = /^\$[A-Za-z0-9_]*\$/.exec(rest);
    if (dollar) {
      dollarTag = dollar[0];
      i += dollarTag.length;
      continue;
    }
    if (text[i] === ";") {
      out.push(text.slice(start, i));
      i += 1;
      start = i;
      continue;
    }
    i += 1;
  }

  out.push(text.slice(start));
  return out;
}

const statements = splitStatements(sql)
  .map((chunk) => chunk.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);

/**
 * An unterminated dollar quote means the file is truncated or malformed.
 *
 * Caught here rather than sent to Postgres, because the error it returns for a
 * half-open `$$` is about syntax near the end of the file and says nothing
 * about the quote.
 */
if ((sql.match(/\$[A-Za-z0-9_]*\$/g) ?? []).length % 2 !== 0) {
  console.error(
    `${file} has an odd number of dollar-quote markers — a $$ block is not closed. Nothing was applied.`,
  );
  process.exit(1);
}

const DESTRUCTIVE = /\b(DROP|TRUNCATE|DELETE\s+FROM|ALTER\s+COLUMN)\b/i;

/**
 * The one relaxation this script is willing to call additive.
 *
 * `ALTER TABLE x ALTER COLUMN y DROP NOT NULL` trips the pattern above twice —
 * on `DROP` and on `ALTER COLUMN` — and it is the opposite of destructive. It
 * widens what the column accepts. Every existing row stays valid, no value is
 * rewritten, nothing is dropped, and the rollback is to put the NOT NULL back,
 * which succeeds as long as no null has been written since.
 *
 * Phase 7 needs exactly this: `Message.conversationId` had to become nullable
 * or support, team and broadcast threads could hold no messages at all. The
 * alternative was applying the file by hand, outside the single transaction
 * this script exists to provide — which is a worse answer than teaching the
 * guard the difference.
 *
 * Deliberately narrow. `DROP COLUMN`, `DROP TABLE`, `DROP CONSTRAINT`,
 * `DROP INDEX`, `SET NOT NULL` (which can fail on existing rows) and
 * `DROP DEFAULT` (which can break inserts that rely on it) all still refuse.
 * The regex anchors on the whole statement so that a file sneaking a second
 * clause past it — `… DROP NOT NULL, DROP COLUMN "x"` — does not match and is
 * refused as before.
 */
const SAFE_RELAXATION =
  /^ALTER\s+TABLE\s+"?[A-Za-z0-9_]+"?\s+ALTER\s+COLUMN\s+"?[A-Za-z0-9_]+"?\s+DROP\s+NOT\s+NULL$/i;

const offenders = statements.filter(
  (statement) => DESTRUCTIVE.test(statement) && !SAFE_RELAXATION.test(statement.trim()),
);
if (offenders.length) {
  console.error("REFUSING TO RUN - destructive statement(s) found:\n");
  for (const statement of offenders) console.error(`${statement.slice(0, 300)}\n---`);
  console.error("\nThis script only applies additive migrations. Review the file by hand.");
  process.exit(1);
}

/**
 * Table names the file itself creates — no hardcoded list to drift.
 *
 * `IF NOT EXISTS` is optional in the pattern because it is not optional in
 * practice: every migration in `database/migrations/` uses it. Without that
 * group the capture swallowed the first word after `CREATE TABLE` and the
 * dry-run census printed `(IF, IF, IF)` — on the one output an operator is
 * told to read before applying a migration to the production database. A
 * safety check that prints noise instead of names is a safety check nobody
 * reads twice.
 *
 * Schema-qualified names (`"ibgram_app"."Studio"`) keep only the table, since
 * the search path is set by the connection and the schema is the same for
 * every row of this listing.
 */
const tables = [
  ...sql.matchAll(/^CREATE TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?[A-Za-z0-9_]+"?\s*\.\s*)?"?([A-Za-z0-9_]+)"?/gim),
].map((m) => m[1]);

const census = (re) => (sql.match(re) || []).length;
console.log(file);
console.log(`  ${statements.length} statements, 0 destructive`);
console.log(`  CREATE TABLE   ${census(/^CREATE TABLE/gm)}  (${tables.join(", ")})`);
console.log(`  CREATE TYPE    ${census(/^CREATE TYPE/gm)}`);
console.log(`  INDEX          ${census(/^CREATE (UNIQUE )?INDEX/gm)}`);
console.log(`  ADD CONSTRAINT ${census(/ADD CONSTRAINT/gm)} (foreign keys)`);

const url = process.env.DATABASE_URL ?? "";
if (!url) {
  console.error("DATABASE_URL is not set. Check your .env file.");
  process.exit(1);
}
let host = "(unparseable)";
try {
  host = new URL(url).hostname;
} catch {
  // leave the placeholder
}
console.log(`\nTarget database host: ${host}`);

if (DRY_RUN) {
  console.log("\n--dry-run: nothing was applied.");
  process.exit(0);
}

const prisma = new PrismaClient();

// current_schema(), NOT 'public'. This database runs with search_path set to
// `ibgram_app`; a hardcoded 'public' filter reported 0 tables while they all
// existed, which made an applied migration look like it had never run.
const TABLE_QUERY = `select table_name from information_schema.tables
   where table_schema = current_schema() and table_name = any($1)`;

try {
  const existing = tables.length
    ? await prisma.$queryRawUnsafe(TABLE_QUERY, tables)
    : [];

  if (tables.length && existing.length === tables.length) {
    console.log(`\nAll ${tables.length} tables already exist - nothing to do.`);
  } else if (existing.length > 0) {
    console.error(
      `\n${existing.length} of ${tables.length} tables already exist: ${existing
        .map((row) => row.table_name)
        .join(", ")}`,
    );
    console.error("Partially applied. Resolve by hand rather than re-running this.");
    process.exitCode = 1;
  } else {
    console.log("\nApplying in one transaction...");
    await prisma.$transaction(
      async (tx) => {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
      },
      { timeout: 120_000 },
    );
    const after = await prisma.$queryRawUnsafe(TABLE_QUERY, tables);
    console.log(`APPLIED - ${after.length}/${tables.length} tables now present.`);
  }
} catch (error) {
  console.error("\nROLLED BACK - the database is unchanged.");
  console.error(
    String(error?.message ?? error)
      .split("\n")
      .slice(0, 8)
      .join("\n"),
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
