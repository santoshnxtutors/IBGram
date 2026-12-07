/**
 * Apply a .sql file, saying exactly which database it is going to.
 *
 *   node scripts/apply-sql.mjs <file.sql>            # dry run
 *   node scripts/apply-sql.mjs <file.sql> --write    # apply
 *
 * ## Why this exists beside `apply-migration.mjs`
 *
 * That runner reports `Target database host: (unparseable)` for a tunnelled
 * connection string. Its statement splitting is fine — it counted the Phase 12
 * migration correctly — but a tool that cannot tell you which database it is
 * about to write to is not a tool to point at production.
 *
 * This one asks the SERVER where it is: `current_database()`,
 * `current_schema()`, `inet_server_addr()`. That is the answer from the far
 * end of the socket rather than a guess from parsing a URL, so it cannot be
 * wrong in the direction that matters.
 *
 * It refuses anything destructive. These migrations are additive by design; if
 * one ever is not, it should be run by a human at `psql` who has read it.
 */
import { readFileSync } from "node:fs";
import process from "node:process";

import { config } from "dotenv";
import { PrismaClient } from "@prisma/client";

config({ path: ".env" });

const file = process.argv[2];
const WRITE = process.argv.includes("--write");

if (!file) {
  console.error("Usage: node scripts/apply-sql.mjs <file.sql> [--write]");
  process.exit(1);
}

/**
 * Split on semicolons that end a statement.
 *
 * Deliberately simple, and safe for these files because none contains a
 * `DO $$ ... $$` block or a function body — a naive split through one of those
 * shreds it into fragments that each fail, which has happened in this repo
 * before. The guard refuses such a file rather than risking it.
 */
function statements(sql) {
  if (/\$\$/.test(sql)) {
    throw new Error(
      "This file contains a $$ block. Splitting one naively shreds it — run it by hand at psql.",
    );
  }
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((part) => part.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);
}

const DESTRUCTIVE =
  /\b(DROP\s+(TABLE|COLUMN|SCHEMA|DATABASE|INDEX|CONSTRAINT)|TRUNCATE|DELETE\s+FROM)\b/i;

async function main() {
  const sql = readFileSync(file, "utf8");
  const parts = statements(sql);
  const destructive = parts.filter((part) => DESTRUCTIVE.test(part));

  // Prisma rather than `pg`: it is already a dependency, and it is the exact
  // client the application uses — so "it connected" here means the same thing
  // it will mean at runtime.
  const prisma = new PrismaClient();

  const [where] = await prisma.$queryRawUnsafe(
    "select current_database() as db, current_schema() as schema, inet_server_addr()::text as addr, inet_server_port()::int as port",
  );

  console.log("");
  console.log("File: " + file);
  console.log("  " + parts.length + " statement(s), " + destructive.length + " destructive");
  console.log("");
  console.log("Connected to:");
  console.log("  database : " + where.db);
  console.log("  schema   : " + where.schema);
  console.log("  server   : " + (where.addr ?? "(local socket)") + ":" + where.port);

  if (destructive.length > 0) {
    console.error("");
    console.error("REFUSED: this file contains a destructive statement. Run it by hand at psql.");
    for (const part of destructive) console.error("  " + part.slice(0, 110));
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  if (!WRITE) {
    console.log("");
    console.log("Would run:");
    parts.forEach((part, index) => {
      console.log("  " + (index + 1) + ". " + part.replace(/\s+/g, " ").slice(0, 120));
    });
    console.log("");
    console.log("--dry run: nothing was applied. Re-run with --write to apply.");
    console.log("");
    await prisma.$disconnect();
    return;
  }

  console.log("");
  console.log("Applying:");
  for (const [index, part] of parts.entries()) {
    const label = part.replace(/\s+/g, " ").slice(0, 80);
    try {
      const affected = await prisma.$executeRawUnsafe(part);
      console.log("  " + (index + 1) + ". OK (" + affected + " rows)  " + label);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message.split("\n").filter(Boolean).slice(-2).join(" | ")
          : String(error);
      console.error("  " + (index + 1) + ". FAILED  " + label);
      console.error("     " + detail);
      await prisma.$disconnect();
      process.exitCode = 1;
      return;
    }
  }
  console.log("");
  console.log("Done.");
  console.log("");
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
