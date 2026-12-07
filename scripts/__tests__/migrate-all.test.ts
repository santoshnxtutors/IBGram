import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error - plain .mjs, no declaration file; only `statements` is used.
import { statements } from "../migrate-all.mjs";

/**
 * The splitter is the part of the runner that can quietly ruin a database.
 *
 * `sql.split(";")` was what an earlier runner in this repo did, and it shredded
 * a `DO $$ ... $$;` block into fragments that each failed with a syntax error
 * nobody could place — half a migration applied, the ledger unable to record
 * honestly which half. The statement COUNT is the tell, which is why most of
 * these assert on it.
 */

describe("splitting statements", () => {
  it("splits ordinary statements on the semicolon", () => {
    const parts = statements(`alter table "Tutor" add column "x" int;\nalter table "Tutor" add column "y" int;`);
    expect(parts).toHaveLength(2);
  });

  it("keeps a DO $$ ... $$ block whole", () => {
    /** The exact shape that broke before. */
    const sql = `
      do $$
      begin
        if not exists (select 1 from pg_type where typname = 'thing') then
          create type thing as enum ('a', 'b');
        end if;
      end
      $$;
      alter table "Tutor" add column "kind" thing;
    `;
    const parts = statements(sql);
    expect(parts, "the DO block was shredded").toHaveLength(2);
    expect(parts[0]).toContain("create type thing");
    expect(parts[0]!.match(/\$\$/g), "unbalanced dollar quotes").toHaveLength(2);
  });

  it("keeps a tagged $body$ function whole", () => {
    const sql = `
      create or replace function touch() returns trigger as $body$
      begin
        new."updatedAt" = now();
        return new;
      end;
      $body$ language plpgsql;
      select 1;
    `;
    expect(statements(sql)).toHaveLength(2);
  });

  it("does not split on a semicolon inside a string", () => {
    const parts = statements(`insert into "SiteSetting" ("key","value") values ('a', 'x; y'); select 1;`);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("x; y");
  });

  it("handles an escaped quote inside a string", () => {
    // 'it''s' must not end the literal at the doubled quote.
    const parts = statements(`insert into t (a) values ('it''s; fine'); select 1;`);
    expect(parts).toHaveLength(2);
  });

  it("does not split on a semicolon inside a comment", () => {
    const parts = statements(`-- drop everything; really\nselect 1;\n/* also; this */\nselect 2;`);
    expect(parts).toHaveLength(2);
  });

  it("drops a chunk that is only a comment", () => {
    // Otherwise the runner sends a comment to the server as a statement and
    // the count no longer matches what a reader sees in the file.
    expect(statements(`-- just a note\n\n/* and another */\n`)).toEqual([]);
  });

  it("keeps a trailing statement with no final semicolon", () => {
    expect(statements(`select 1;\nselect 2`)).toHaveLength(2);
  });

  it("handles a quoted identifier containing a semicolon", () => {
    expect(statements(`alter table "odd;name" add column a int; select 1;`)).toHaveLength(2);
  });

  it("survives an unterminated dollar quote instead of looping forever", () => {
    // Malformed input is a file to reject, not a hang.
    expect(() => statements(`do $$ begin null;`)).not.toThrow();
  });
});

describe("every migration in the tree parses", () => {
  const ROOT = path.join(process.cwd(), "database", "migrations");
  const files: string[] = [];
  for (const dir of readdirSync(ROOT)) {
    const full = path.join(ROOT, dir);
    if (!statSync(full).isDirectory()) continue;
    for (const name of readdirSync(full)) {
      if (name.endsWith(".sql")) files.push(path.join(full, name));
    }
  }

  it("finds the migration tree", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files.map((file) => [path.relative(ROOT, file), file]))(
    "%s splits into whole statements",
    (_name, file) => {
      const parts = statements(readFileSync(file, "utf8"));
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) {
        // A fragment with an odd number of $$ is a shredded block — the exact
        // failure this scanner replaced.
        const dollars = part.match(/\$\$/g)?.length ?? 0;
        expect(dollars % 2, `shredded dollar-quoted block in ${_name}`).toBe(0);
        /**
         * Balanced single quotes, same reasoning — but counted on the CODE
         * only. These files are heavily commented and English has apostrophes
         * in it, so counting quotes across a comment reports every "don't" as
         * a severed string literal.
         */
        const code = part.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ");
        const quotes = (code.match(/'/g)?.length ?? 0) - (code.match(/''/g)?.length ?? 0) * 2;
        expect(quotes % 2, `unbalanced string literal in ${_name}`).toBe(0);
      }
    },
  );
});

describe("the declared order", () => {
  const source = readFileSync(path.join(process.cwd(), "scripts", "migrate-all.mjs"), "utf8");
  const declared = (source.match(/const ORDER = \[([\s\S]*?)\];/)?.[1] ?? "")
    .split(",")
    .map((line) => line.replace(/["'\s]/g, ""))
    .filter(Boolean);

  it("lists every folder on disk", () => {
    /**
     * The runner exits rather than guessing where an unlisted folder goes.
     * This fails at development time instead, which is the cheaper place.
     */
    const ROOT = path.join(process.cwd(), "database", "migrations");
    const onDisk = readdirSync(ROOT).filter((name) => statSync(path.join(ROOT, name)).isDirectory());
    expect(onDisk.filter((name) => !declared.includes(name))).toEqual([]);
  });

  it("puts phase2 before phase10, which alphabetical does not", () => {
    expect(declared.indexOf("phase2")).toBeLessThan(declared.indexOf("phase10"));
    expect(declared.indexOf("phase9")).toBeLessThan(declared.indexOf("phase10"));
  });
});
