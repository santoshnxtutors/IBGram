import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The migration runner's statement splitter.
 *
 * This is parser logic in the one tool that writes to the production database,
 * and its failure mode is the worst kind: it does not look like a parser bug.
 *
 * The original implementation was `sql.split(/;\s*$/m)`, with the comment
 * *"No function bodies and no DO blocks, so splitting on that is safe for
 * these files."* That stopped being true the moment a migration used
 * `DO $$ ... END $$;` to add foreign keys idempotently — a block whose body
 * contains semicolons. Splitting on them shredded one valid statement into
 * invalid fragments, Postgres rejected the first, and the whole migration
 * rolled back with a raw `$executeRawUnsafe` error naming neither the file nor
 * the cause.
 *
 * It silently blocked **three** migrations — `phase8/003` (ReviewRequest),
 * `phase9/001` (GscIndexRequest) and `phase11/001` (the Studio) — and the only
 * visible symptom was tables missing from a database whose other migrations
 * had applied cleanly. The dry-run had been reporting the tell for weeks:
 * "21 statements" for a file containing 12.
 *
 * The function is extracted from the script's source rather than imported,
 * because `apply-migration.mjs` connects to the live database at module scope.
 * Importing it to test a pure function would open a production connection on
 * every test run.
 */

const SCRIPT = path.join(process.cwd(), "scripts", "apply-migration.mjs");

function loadSplitter(): (sql: string) => string[] {
  const source = readFileSync(SCRIPT, "utf8");
  const start = source.indexOf("function splitStatements");
  const end = source.indexOf("const statements = splitStatements");
  expect(start, "splitStatements has been renamed or removed").toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = source.slice(start, end);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function(`${body}; return splitStatements;`)() as (sql: string) => string[];
}

const split = loadSplitter();

/** What the script itself does after splitting: drop comment-only chunks. */
const clean = (sql: string) =>
  split(sql)
    .map((chunk) => chunk.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);

describe("ordinary statements", () => {
  it("splits on top-level semicolons", () => {
    expect(clean("CREATE TABLE a (id TEXT); CREATE TABLE b (id TEXT);")).toHaveLength(2);
  });

  it("does not invent a trailing empty statement", () => {
    expect(clean("SELECT 1;\n\n")).toEqual(["SELECT 1"]);
  });

  it("accepts a final statement with no trailing semicolon", () => {
    expect(clean("SELECT 1;\nSELECT 2")).toHaveLength(2);
  });
});

describe("dollar-quoted blocks", () => {
  it("keeps a DO block whole despite the semicolons inside it", () => {
    /**
     * The regression. Four statements inside the body; the old splitter
     * produced five fragments from this and Postgres rejected the first.
     */
    const sql = `
CREATE TABLE "A" ("id" TEXT);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'x') THEN
    ALTER TABLE "A" ADD CONSTRAINT "x" FOREIGN KEY ("id") REFERENCES "B"("id");
  END IF;
END $$;
CREATE INDEX "i" ON "A" ("id");
`;
    const parts = clean(sql);
    expect(parts).toHaveLength(3);
    expect(parts[1]).toContain("DO $$");
    expect(parts[1]).toContain("END $$");
    expect(parts[1]).toContain("ADD CONSTRAINT");
  });

  it("handles a tagged dollar quote", () => {
    const sql = `DO $body$ BEGIN PERFORM 1; END $body$;\nSELECT 2;`;
    const parts = clean(sql);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("$body$");
  });

  it("does not treat a different tag as the closer", () => {
    // `$a$ ... $b$ ... $a$` closes on $a$, not on the first dollar it meets.
    const sql = `DO $a$ SELECT '$b$'; SELECT 1; $a$;\nSELECT 2;`;
    expect(clean(sql)).toHaveLength(2);
  });
});

describe("string literals and comments", () => {
  it("ignores a semicolon inside a string", () => {
    expect(clean(`INSERT INTO a VALUES ('one; two');`)).toHaveLength(1);
  });

  it("handles an escaped quote inside a string", () => {
    expect(clean(`INSERT INTO a VALUES ('it''s; fine');\nSELECT 1;`)).toHaveLength(2);
  });

  it("ignores a semicolon inside a line comment", () => {
    expect(clean(`SELECT 1 -- a; comment\n;`)).toHaveLength(1);
  });

  it("ignores a semicolon inside a block comment", () => {
    expect(clean(`/* a; comment */ SELECT 1;`)).toHaveLength(1);
  });
});

describe("the real migrations", () => {
  /**
   * Counted against the files themselves, so a future migration that adds a
   * DO block cannot quietly reintroduce the bug.
   */
  it.each([
    ["phase11/001-studio.sql", 12],
    ["phase8/001-teaching-operations.sql", 25],
  ])("%s splits into %i statements", (file, expected) => {
    const sql = readFileSync(path.join(process.cwd(), "database", "migrations", file), "utf8");
    expect(clean(sql)).toHaveLength(expected);
  });

  it("keeps all four Studio foreign keys in one block", () => {
    const sql = readFileSync(
      path.join(process.cwd(), "database", "migrations", "phase11", "001-studio.sql"),
      "utf8",
    );
    const doBlock = clean(sql).find((part) => part.includes("DO $$"));
    expect(doBlock, "the Studio DO block was split apart again").toBeDefined();
    expect(doBlock!.match(/ADD CONSTRAINT/g)).toHaveLength(4);
  });

  it("never splits a statement so that it contains an unbalanced dollar quote", () => {
    // The shape of the original bug, asserted directly: every fragment must
    // have an even number of $$ markers, or it cannot be valid on its own.
    for (const file of ["phase11/001-studio.sql", "phase8/003-reviews-moderation.sql"]) {
      const sql = readFileSync(path.join(process.cwd(), "database", "migrations", file), "utf8");
      for (const part of clean(sql)) {
        const markers = part.match(/\$[A-Za-z0-9_]*\$/g) ?? [];
        expect(markers.length % 2, `${file}: fragment has an unclosed dollar quote`).toBe(0);
      }
    }
  });
});
