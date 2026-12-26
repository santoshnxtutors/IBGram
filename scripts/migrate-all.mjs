/**
 * Apply every pending migration, in order, once each.
 *
 *   node scripts/migrate-all.mjs                  # dry run — what WOULD apply
 *   node scripts/migrate-all.mjs --write          # apply the pending ones
 *   node scripts/migrate-all.mjs --baseline       # record all as applied, run none
 *   node scripts/migrate-all.mjs --only phase12   # restrict to matching paths
 *
 * ## Why this exists beside the two single-file runners
 *
 * `apply-sql.mjs` applies ONE file and has no memory, so "which of these
 * thirty-two have already run?" was answered by reading a 1,400-line notes
 * file and hoping. That is the step where a migration gets run twice or
 * skipped, and both are discovered later, on production, by a 500.
 *
 * So this keeps a ledger — `_migration_log`, one row per file, with the file's
 * SHA-256. A file that has run is skipped. A file that has run and then
 * CHANGED is reported loudly and not re-run: editing an applied migration
 * means the database and the repository now disagree about history, and
 * silently applying the new version would make that permanent.
 *
 * ## Ordering
 *
 * Explicit, in `ORDER` below, because alphabetical puts `phase10` before
 * `phase2` and a migration that adds a foreign key to a table the previous
 * phase creates then fails. An unknown directory is an ERROR rather than a
 * guess: whoever adds one knows where it belongs, and this file does not.
 *
 * ## What it refuses
 *
 * Anything destructive — DROP TABLE/COLUMN, TRUNCATE, DELETE FROM. The one
 * deliberately destructive migration in the tree (`phase7/003-drop-conversation.sql`,
 * which runs 90 days after the read path moves) is meant to be run by a person
 * at `psql` who has read it and taken a backup first. A script that will drop
 * a table if you pass the right flag is a script that will eventually drop a
 * table because somebody pasted the wrong line.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { config } from "dotenv";
import { PrismaClient } from "@prisma/client";

config({ path: ".env" });

const ROOT = path.join(process.cwd(), "database", "migrations");

/**
 * Directory order. Add a new folder here, at the point it must run.
 *
 * The two dated folders come first: they are the original Prisma-style
 * migrations that created the CMS and jobs tables everything else builds on.
 */
const ORDER = [
  "20260529_phase2_cms_marketing",
  "20260606_jobs_and_applications",
  "20260606_job_application_photo",
  "phase1a",
  "phase2",
  "phase3",
  "phase4",
  "phase5",
  "phase6",
  "phase7",
  "phase8",
  "phase9",
  "phase10",
  "phase11",
  "phase12",
  "phase13",
  "teacher",
  "student",
  "phase14",
  "phase15",
  "phase16",
  "phase17",
  "resources",
];

const WRITE = process.argv.includes("--write");
const BASELINE = process.argv.includes("--baseline");
const onlyAt = process.argv.indexOf("--only");
const ONLY = onlyAt === -1 ? null : process.argv[onlyAt + 1];

if (WRITE && BASELINE) {
  console.error("--write and --baseline do opposite things. Pick one.");
  process.exit(1);
}

/* -------------------------------------------------------------------------- */
/* Finding the files                                                          */
/* -------------------------------------------------------------------------- */

function discover() {
  const dirs = readdirSync(ROOT).filter((name) => statSync(path.join(ROOT, name)).isDirectory());

  const unknown = dirs.filter((name) => !ORDER.includes(name));
  if (unknown.length > 0) {
    console.error("");
    console.error("Unknown migration folder(s): " + unknown.join(", "));
    console.error("Add them to ORDER in scripts/migrate-all.mjs, at the point they must run.");
    console.error("Guessing an order here is how a foreign key lands before its table.");
    process.exit(1);
  }

  const found = [];
  for (const dir of ORDER) {
    if (!dirs.includes(dir)) continue;
    const full = path.join(ROOT, dir);
    // Within a folder, numbered filenames sort correctly: 001, 002, 003.
    for (const name of readdirSync(full).filter((n) => n.endsWith(".sql")).sort()) {
      found.push({
        id: `${dir}/${name}`,
        path: path.join(full, name),
      });
    }
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/* Splitting                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Split SQL into statements, respecting strings, comments and dollar-quoting.
 *
 * `sql.split(";")` is what the older runner did, and it shredded a
 * `DO $$ ... $$;` block into fragments that each failed with a syntax error
 * nobody could place. The statement COUNT is the tell — a file with one DO
 * block reporting fourteen statements is a file about to be half-applied.
 *
 * So this is a small scanner rather than a regex. It tracks exactly four
 * things, which is all PostgreSQL needs here: a single-quoted string (where
 * '' is an escaped quote), a double-quoted identifier, a -- line comment, a
 * block comment, and a dollar-quoted body whose opening tag must be matched
 * exactly to close it.
 */
export function statements(sql) {
  const out = [];
  let buf = "";
  let at = 0;

  while (at < sql.length) {
    const rest = sql.slice(at);

    // -- line comment
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", at);
      const stop = end === -1 ? sql.length : end;
      buf += sql.slice(at, stop);
      at = stop;
      continue;
    }

    // /* block comment */ — PostgreSQL nests these, so count depth.
    if (rest.startsWith("/*")) {
      let depth = 1;
      let scan = at + 2;
      while (scan < sql.length && depth > 0) {
        if (sql.startsWith("/*", scan)) { depth += 1; scan += 2; }
        else if (sql.startsWith("*/", scan)) { depth -= 1; scan += 2; }
        else scan += 1;
      }
      buf += sql.slice(at, scan);
      at = scan;
      continue;
    }

    // 'string literal', where '' is an escaped quote
    if (rest[0] === "'") {
      let scan = at + 1;
      while (scan < sql.length) {
        if (sql[scan] === "'" && sql[scan + 1] === "'") { scan += 2; continue; }
        if (sql[scan] === "'") { scan += 1; break; }
        scan += 1;
      }
      buf += sql.slice(at, scan);
      at = scan;
      continue;
    }

    // "quoted identifier"
    if (rest[0] === '"') {
      let scan = at + 1;
      while (scan < sql.length) {
        if (sql[scan] === '"' && sql[scan + 1] === '"') { scan += 2; continue; }
        if (sql[scan] === '"') { scan += 1; break; }
        scan += 1;
      }
      buf += sql.slice(at, scan);
      at = scan;
      continue;
    }

    // $tag$ ... $tag$ — the one the old runner got wrong.
    const dollar = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
    if (dollar) {
      const tag = dollar[0];
      const close = sql.indexOf(tag, at + tag.length);
      const stop = close === -1 ? sql.length : close + tag.length;
      buf += sql.slice(at, stop);
      at = stop;
      continue;
    }

    if (sql[at] === ";") {
      const trimmed = stripComments(buf);
      if (trimmed) out.push(trimmed);
      buf = "";
      at += 1;
      continue;
    }

    buf += sql[at];
    at += 1;
  }

  const tail = stripComments(buf);
  if (tail) out.push(tail);
  return out;
}

/** A statement that is only comments and whitespace is not a statement. */
function stripComments(part) {
  const bare = part
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*--.*$/gm, "")
    .trim();
  return bare ? part.trim() : "";
}

/**
 * What this refuses: statements that LOSE DATA.
 *
 * Narrowed deliberately. The first version also refused DROP INDEX, DROP
 * CONSTRAINT and DROP VIEW, and that refused `phase5/003` — a routine foreign
 * key alteration which drops a constraint and immediately re-adds it with
 * ON DELETE SET NULL. Nothing is lost by that, and a guard that blocks safe,
 * ordinary migrations is a guard people learn to route around, which is how
 * the genuinely dangerous one gets waved through too.
 *
 * An index, a constraint and a view are all rebuildable from the schema. A
 * table, a column and a row are not. Only the second list belongs here.
 */
const DESTRUCTIVE = /\b(DROP\s+(TABLE|COLUMN|SCHEMA|DATABASE)|TRUNCATE|DELETE\s+FROM)\b/i;

/**
 * A statement with its comments removed.
 *
 * Every check below has to read CODE. These migrations are heavily commented
 * and the comments discuss what the migration does — `phase7/001-threads.sql`
 * says "ADDITIVE ONLY" in a header that also explains what a later migration
 * will DROP, and was refused as destructive on the strength of its own
 * documentation. A guard that fires on prose trains people to pass the
 * override flag, which is worse than no guard.
 */
function code_of(part) {
  return part.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ");
}

const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/* -------------------------------------------------------------------------- */
/* Working out what is already there                                          */
/* -------------------------------------------------------------------------- */

/**
 * PostgreSQL's "that already exists" family.
 *
 *   42710 duplicate_object      — a type, constraint, trigger, role
 *   42P07 duplicate_table       — a table, index, view, sequence
 *   42701 duplicate_column
 *   42P06 duplicate_schema
 *   42723 duplicate_function
 *
 * Hitting one of these means the migration has run before, on a database that
 * had no ledger to say so.
 */
const ALREADY_THERE = new Set(["42710", "42P07", "42701", "42P06", "42723"]);

/** A statement that is a no-op when its object exists tells us nothing either way. */
const IDEMPOTENT = /\b(IF\s+NOT\s+EXISTS|OR\s+REPLACE|IF\s+EXISTS|ON\s+CONFLICT)\b/i;

const pgCode = (error) =>
  error?.meta?.code ?? error?.code ?? String(error?.message ?? "").match(/Code:\s*`?(\w+)`?/)?.[1] ?? null;

/** Thrown to roll a probe back once we have learned what we needed. */
class ProbeDone extends Error {}

// Prisma's default interactive-transaction timeout is 5 s; a 30-statement file
// over an SSH tunnel takes longer. Two minutes, never unbounded.
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 };

/**
 * Run a migration against the real database and roll it back, to find out
 * whether it has already been applied.
 *
 * ## Why guessing was not good enough
 *
 * The ledger is new; the database is two years old. On the first run every
 * file looks pending, so a plain `--write` tries to re-create objects that
 * exist and stops at the first one with `42710`. Asking a person which of
 * thirty-two folders are already applied is asking them to remember something
 * nobody reliably remembers, and a wrong answer in either direction is bad:
 * baseline too much and a real migration is skipped forever; baseline too
 * little and the run dies where this one did.
 *
 * The database already knows. This asks it.
 *
 * ## Why it is safe
 *
 * Everything happens inside a transaction that is ALWAYS rolled back — the
 * success path throws `ProbeDone` to guarantee it. Nothing a probe does can
 * outlive the probe, including the statements that succeed.
 *
 * ## What it cannot tell you
 *
 * A statement written `CREATE TABLE IF NOT EXISTS` succeeds whether or not the
 * table is there, so a file made entirely of those is unknowable this way.
 * That is reported as `idempotent` and simply run: re-running it is a no-op by
 * construction, which is the whole point of writing it that way.
 */
async function probe(prisma, file) {
  let failedAt = -1;
  let code = null;
  let message = "";

  try {
    await prisma.$transaction(async (tx) => {
      for (const [index, part] of file.parts.entries()) {
        try {
          await tx.$executeRawUnsafe(part);
        } catch (error) {
          failedAt = index;
          code = pgCode(error);
          message = String(error?.message ?? error).split("\n").filter(Boolean).slice(-1)[0] ?? "";
          throw new ProbeDone();
        }
      }
      // Every statement ran. Undo all of it.
      throw new ProbeDone();
    }, TX_OPTIONS);
  } catch (error) {
    if (!(error instanceof ProbeDone)) {
      // The transaction itself failed — connection, timeout, permissions.
      return { verdict: "error", at: -1, code: pgCode(error), message: String(error?.message ?? error) };
    }
  }

  if (failedAt === -1) {
    // Nothing objected, so none of its objects exist yet.
    const allIdempotent = file.parts.every((part) => IDEMPOTENT.test(part));
    return { verdict: allIdempotent ? "idempotent" : "pending", at: -1, code: null, message: "" };
  }

  if (!ALREADY_THERE.has(code)) {
    return { verdict: "error", at: failedAt, code, message };
  }

  /**
   * It objected that something exists. Whether the file is FULLY applied
   * depends on what came before the objection: statements that would have
   * created something are the ones that matter, and an `IF NOT EXISTS` before
   * it proves nothing either way.
   *
   * All-idempotent-then-duplicate is the normal shape of an applied file.
   * A real creating statement that SUCCEEDED before a duplicate means half of
   * this file is live and half is not — which no script should resolve on its
   * own.
   */
  /**
   * Only a statement that CREATES something counts.
   *
   * The first version asked "did anything non-idempotent succeed before the
   * objection", and phase5/001 opens with an `UPDATE ... WHERE NOT EXISTS`
   * data cleanup. That succeeds on an already-migrated database — it simply
   * matches no rows — so the file was reported as half-applied when it is
   * entirely applied, and the whole run stopped on it.
   *
   * A data statement succeeding tells you nothing about whether the schema
   * change ran. Only a CREATE or an ADD does.
   */
  const CREATES =
    /\b(CREATE\s+(UNIQUE\s+)?(TABLE|INDEX|TYPE|VIEW|SEQUENCE|FUNCTION|TRIGGER|SCHEMA|EXTENSION)|ALTER\s+TABLE\b[\s\S]*\bADD\b)/i;
  const before = file.parts.slice(0, failedAt);
  const createdSomething = before.some((part) => CREATES.test(code_of(part)) && !IDEMPOTENT.test(part));
  return {
    verdict: createdSomething ? "partial" : "applied",
    at: failedAt,
    code,
    message,
  };
}

/* -------------------------------------------------------------------------- */

async function main() {
  const all = discover();
  const files = ONLY ? all.filter((f) => f.id.includes(ONLY)) : all;

  if (files.length === 0) {
    console.log(ONLY ? `No migration matches "${ONLY}".` : "No migrations found.");
    return;
  }

  const prisma = new PrismaClient();

  // Ask the SERVER where it is. Parsing the URL is a guess, and the one thing
  // that must not be a guess is which database is about to be written to.
  let where;
  try {
    [where] = await prisma.$queryRawUnsafe(
      "select current_database() as db, current_schema() as schema, inet_server_addr()::text as addr, inet_server_port()::int as port",
    );
  } catch (error) {
    /**
     * Almost always the SSH tunnel, not the database.
     *
     * `DATABASE_URL` points at 127.0.0.1:5433, which is the LOCAL end of a
     * tunnel to the VPS — there is no Postgres on this machine. Prisma can
     * only report "can't reach 127.0.0.1:5433", which reads like a dead
     * server and sends people looking for one. Say what it actually is.
     */
    const unreachable = /Can't reach database server|ECONNREFUSED|P1001/i.test(
      String(error?.message ?? error),
    );
    if (!unreachable) throw error;

    console.error("");
    console.error("The database is not reachable — the SSH tunnel is almost certainly down.");
    console.error("");
    console.error("  There is no Postgres on this machine. 127.0.0.1:5433 is the local end of a");
    console.error("  tunnel to the VPS, so nothing answers there until you open it.");
    console.error("");
    console.error("  In a SEPARATE terminal, and leave it running:");
    console.error("");
    console.error("      python tunnel.py");
    console.error("");
    console.error("  It prints nothing and does not return. That is correct — it is holding the");
    console.error("  tunnel open. Then run this script again in the first terminal.");
    console.error("");
    console.error("  Check it with:  node scripts/dev-remote.mjs --check");
    console.error("");
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  console.log("");
  console.log("Connected to:");
  console.log("  database : " + where.db);
  console.log("  schema   : " + where.schema);
  console.log("  server   : " + (where.addr ?? "(local socket)") + ":" + where.port);
  console.log("");

  /**
   * The ledger lives in the application schema, not `public` — `search_path`
   * is ibgram_app here, and a table created in the wrong one is invisible on
   * the next run, which looks exactly like "nothing has ever been applied".
   *
   * Created only when we are actually going to write. A dry run that creates a
   * table is not a dry run, and the whole value of this flag is that a person
   * can point it at production to find out what it would do.
   */
  if (WRITE || BASELINE) {
    await prisma.$executeRawUnsafe(`
      create table if not exists "_migration_log" (
        "file"       text primary key,
        "sha256"     text not null,
        "applied_at" timestamptz not null default now()
      )
    `);
  }

  let log = [];
  let ledgerExists = true;
  try {
    log = await prisma.$queryRawUnsafe('select "file", "sha256" from "_migration_log"');
  } catch (error) {
    // 42P01 = undefined_table. Any other failure is a real problem.
    const code = error?.meta?.code ?? error?.code;
    if (code !== "42P01" && !String(error?.message ?? "").includes("_migration_log")) throw error;
    ledgerExists = false;
  }

  const applied = new Map(log.map((row) => [row.file, row.sha256]));

  if (!ledgerExists) {
    console.log("No ledger table yet, so every file below counts as pending.");
    console.log("");
    console.log("  If this database ALREADY has some of these migrations — and production");
    console.log("  does — record those first instead of re-running them:");
    console.log("");
    console.log("      node scripts/migrate-all.mjs --baseline --only phase8");
    console.log("");
    console.log("  then baseline each other folder you know is applied. Only after that is");
    console.log("  a plain --write safe. Guessing in either direction is a bad afternoon.");
    console.log("");
  }

  const pending = [];
  const changed = [];
  let done = 0;

  for (const file of files) {
    const sql = readFileSync(file.path, "utf8");
    const digest = sha(sql);
    const seen = applied.get(file.id);

    if (seen === undefined) {
      pending.push({ ...file, sql, digest, parts: statements(sql) });
    } else if (seen !== digest) {
      changed.push(file.id);
    } else {
      done += 1;
    }
  }

  console.log(`${files.length} migration file(s): ${done} already applied, ${pending.length} pending.`);

  if (changed.length > 0) {
    console.log("");
    console.log("CHANGED SINCE THEY WERE APPLIED — not re-run:");
    for (const id of changed) console.log("  " + id);
    console.log("");
    console.log("  The database and this repository now disagree about history. Write a NEW");
    console.log("  migration for the difference; do not edit one that has already run.");
  }

  /* ---------------------------------------------------------------- baseline */
  if (BASELINE) {
    if (pending.length === 0) {
      console.log("");
      console.log("Nothing to baseline — every file is already recorded.");
      await prisma.$disconnect();
      return;
    }
    console.log("");
    console.log("BASELINE: recording these as applied WITHOUT running them:");
    for (const file of pending) {
      console.log("  " + file.id);
      await prisma.$executeRawUnsafe(
        'insert into "_migration_log" ("file", "sha256") values ($1, $2) on conflict ("file") do nothing',
        file.id,
        file.digest,
      );
    }
    console.log("");
    console.log("Done. Only migrations added after this point will run.");
    console.log("Use this ONLY on a database that already has these objects.");
    await prisma.$disconnect();
    return;
  }

  if (pending.length === 0) {
    console.log("");
    console.log("Nothing to apply.");
    await prisma.$disconnect();
    return;
  }

  /* ------------------------------------------------------------- destructive */
  const dangerous = pending.filter((file) => file.parts.some((part) => DESTRUCTIVE.test(code_of(part))));
  if (dangerous.length > 0) {
    console.log("");
    console.log("REFUSED — these contain a destructive statement:");
    for (const file of dangerous) {
      console.log("  " + file.id);
      for (const part of file.parts.filter((p) => DESTRUCTIVE.test(code_of(p)))) {
        console.log("      " + part.replace(/\s+/g, " ").slice(0, 100));
      }
    }
    console.log("");
    console.log("  Run these by hand at psql, after a backup. Skipping them here.");
  }

  const safe = pending.filter((file) => !dangerous.includes(file));

  /* -------------------------------------------------------------- detection */
  console.log("");
  console.log(`Asking the database which of the ${safe.length} it already has...`);
  console.log("  (each is run inside a transaction and rolled back — nothing is kept)");
  console.log("");

  const alreadyThere = [];
  const toApply = [];
  const needsAPerson = [];

  for (const file of safe) {
    const result = await probe(prisma, file);
    const mark = { applied: "have it", pending: "NEW", idempotent: "NEW (re-runnable)", partial: "PARTIAL", error: "ERROR" }[
      result.verdict
    ];
    console.log(`  ${mark.padEnd(20)} ${file.id}`);

    if (result.verdict === "applied") alreadyThere.push(file);
    else if (result.verdict === "pending" || result.verdict === "idempotent") toApply.push(file);
    else needsAPerson.push({ file, result });
  }

  if (needsAPerson.length > 0) {
    console.log("");
    console.log("STOPPING — these cannot be classified safely:");
    for (const { file, result } of needsAPerson) {
      console.log("");
      console.log("  " + file.id + "  (" + result.verdict + ")");
      console.log("    statement " + (result.at + 1) + " of " + file.parts.length + ", code " + result.code);
      console.log("    " + result.message.slice(0, 160));
      if (result.verdict === "partial") {
        console.log("    Some of this file is live and some is not. Which half is a question");
        console.log("    for a person with the file open, not for this script.");
      }
    }
    console.log("");
    console.log("Nothing was applied. Resolve these, then re-run.");
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  /* --------------------------------------------------------------- dry run */
  if (!WRITE) {
    console.log("");
    if (alreadyThere.length > 0) {
      console.log(`${alreadyThere.length} already in the database — would be recorded in the ledger, not run.`);
    }
    console.log("");
    if (toApply.length === 0) {
      console.log("Nothing new to apply. Re-run with --write to record the ledger.");
    } else {
      console.log("Would apply, in this order:");
      for (const file of toApply) {
        console.log(`  ${file.id}  (${file.parts.length} statement(s))`);
        for (const part of file.parts) {
          console.log("      " + part.replace(/\s+/g, " ").slice(0, 110));
        }
      }
    }
    console.log("");
    console.log("Dry run: nothing was applied. Re-run with --write.");
    console.log("");
    await prisma.$disconnect();
    return;
  }

  /* ---------------------------------------------- record what is already in */
  if (alreadyThere.length > 0) {
    console.log("");
    console.log(`Recording ${alreadyThere.length} already-present migration(s) in the ledger:`);
    for (const file of alreadyThere) {
      await prisma.$executeRawUnsafe(
        'insert into "_migration_log" ("file", "sha256") values ($1, $2) on conflict ("file") do update set "sha256" = excluded."sha256"',
        file.id,
        file.digest,
      );
      console.log("  " + file.id);
    }
  }

  if (toApply.length === 0) {
    console.log("");
    console.log("Nothing new to apply. The ledger is now up to date.");
    console.log("");
    await prisma.$disconnect();
    return;
  }

  /* ----------------------------------------------------------------- apply */
  console.log("");
  for (const file of toApply) {
    console.log(file.id);
    try {
      /**
       * One transaction per FILE, so a migration is all-or-nothing.
       *
       * Half an applied migration is the worst state to be in: the ledger
       * cannot honestly record it either way, and the next run either skips
       * the missing half or re-runs the applied one.
       *
       * The ledger row is written INSIDE the same transaction, so the record
       * and the change commit together or not at all.
       */
      await prisma.$transaction(async (tx) => {
        for (const [index, part] of file.parts.entries()) {
          await tx.$executeRawUnsafe(part);
          console.log(`  ${index + 1}. OK  ${part.replace(/\s+/g, " ").slice(0, 80)}`);
        }
        await tx.$executeRawUnsafe(
          'insert into "_migration_log" ("file", "sha256") values ($1, $2) on conflict ("file") do update set "sha256" = excluded."sha256", "applied_at" = now()',
          file.id,
          file.digest,
        );
      }, TX_OPTIONS);
      console.log("  recorded.");
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message.split("\n").filter(Boolean).slice(-3).join(" | ")
          : String(error);
      console.error("  FAILED — rolled back, nothing from this file was applied.");
      console.error("  " + detail);
      console.error("");
      console.error("Stopping here. Later migrations may depend on this one.");
      await prisma.$disconnect();
      process.exitCode = 1;
      return;
    }
    console.log("");
  }

  console.log("Done.");
  console.log("");
  await prisma.$disconnect();
}

/**
 * Only run when invoked directly, so the splitter above can be imported and
 * tested without this reaching for a database connection.
 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
