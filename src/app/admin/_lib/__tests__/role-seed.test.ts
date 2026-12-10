// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Plain .mjs; allowJs types it. Only the runner's own splitter is used.
import { statements } from "../../../../../scripts/migrate-all.mjs";
import { DEFAULT_ROLES, DEFAULT_ROLE_FOR_LEVEL } from "../capabilities";

/**
 * The phase17 migration seeds the default roles with the same fixed ids
 * `DEFAULT_ROLES` uses, and gives every existing person the role for their
 * level. Two copies of one list drift; this fails the build the day they do.
 *
 * Read from the file itself, and split with the runner's own splitter, so what
 * is asserted is what `scripts/migrate-all.mjs --write` would send.
 */

const ROOT = process.cwd();
const SQL = readFileSync(path.join(ROOT, "database/migrations/phase17/001-access-hierarchy.sql"), "utf8");
const RUNNER = readFileSync(path.join(ROOT, "scripts/migrate-all.mjs"), "utf8");
const PARTS: string[] = statements(SQL);

const unquote = (value: string) => value.replace(/''/g, "'");
const strings = (list: string) => [...list.matchAll(/'((?:[^']|'')*)'/g)].map((m) => unquote(m[1]!));
const partWith = (needle: string) => {
  const found = PARTS.filter((part) => part.includes(needle));
  expect(found, `exactly one statement contains ${needle}`).toHaveLength(1);
  return found[0]!;
};

describe("the seeded roles", () => {
  const insert = partWith('INSERT INTO "AccessRole"');
  const ROW =
    /\(\s*'((?:[^']|'')*)',\s*'((?:[^']|'')*)',\s*'((?:[^']|'')*)',\s*ARRAY\[([^\]]*)\]::TEXT\[\],\s*(true|false),\s*CURRENT_TIMESTAMP\s*\)/g;
  const rows = [...insert.matchAll(ROW)].map((m) => ({
    id: unquote(m[1]!),
    name: unquote(m[2]!),
    description: unquote(m[3]!),
    capabilities: strings(m[4]!),
    isSystem: m[5] === "true",
  }));

  it("parses every row, so one the pattern misses cannot pass unnoticed", () => {
    expect(rows.length).toBe((insert.match(/\('role_/g) ?? []).length);
    expect(rows.length).toBeGreaterThan(0);
  });

  it("are exactly DEFAULT_ROLES: ids, names, descriptions and capabilities in order", () => {
    expect(rows).toEqual(
      DEFAULT_ROLES.map((role) => ({
        id: role.id,
        name: role.name,
        description: role.description,
        capabilities: [...role.capabilities],
        isSystem: true,
      })),
    );
  });

  it("are safe to run twice", () => {
    expect(insert).toMatch(/ON CONFLICT DO NOTHING\s*$/);
  });
});

describe("giving existing people their level's role", () => {
  const assign = partWith('SET "roleId" = CASE');

  it("maps each level to the role DEFAULT_ROLE_FOR_LEVEL names", () => {
    const pairs = Object.fromEntries([...assign.matchAll(/WHEN\s+'(\w+)'\s+THEN\s+'(\w+)'/g)].map((m) => [m[1], m[2]]));
    expect(pairs).toEqual(DEFAULT_ROLE_FOR_LEVEL);
  });

  it("leaves owners and anyone who already has a role alone", () => {
    expect(assign).toMatch(/WHERE "roleId" IS NULL AND "level"::text <> 'owner'\s*$/);
  });

  it("never rewrites a viewer's level: the old release, still serving while this runs, would read an operator as one", () => {
    expect(PARTS.some((part) => /SET\s+"level"/i.test(part))).toBe(false);
  });
});

describe("running beside live traffic", () => {
  it("sets a lock_timeout first, so it fails fast instead of queueing live queries behind a lock", () => {
    const firstCode = PARTS.find((part) => part.replace(/^\s*--.*$/gm, "").trim() !== "") ?? "";
    expect(firstCode.replace(/^\s*--.*$/gm, "").trim()).toBe("SET LOCAL lock_timeout = '5s'");
  });
});

describe("the runner", () => {
  it("knows phase17, after phase16", () => {
    const declared = (RUNNER.match(/const ORDER = \[([\s\S]*?)\];/)?.[1] ?? "")
      .split(",")
      .map((line) => line.replace(/["'\s]/g, ""))
      .filter(Boolean);
    expect(declared).toContain("phase16");
    expect(declared.indexOf("phase17")).toBeGreaterThan(declared.indexOf("phase16"));
  });

  it("splits the file into whole statements: the DO block and the trigger function each stay one", () => {
    for (const part of PARTS) expect((part.match(/\$\$/g)?.length ?? 0) % 2, part.slice(0, 60)).toBe(0);
    expect(partWith("DO $$")).toMatch(/END \$\$$/);
    expect(partWith("CREATE OR REPLACE FUNCTION ibgram_access_audit_is_final")).toMatch(/\$\$ LANGUAGE plpgsql$/);
  });

  it("passes its destructive-statement check, so it runs without the manual path", () => {
    // Taken from the runner's source: it exports only the splitter.
    const literal = RUNNER.match(/const DESTRUCTIVE = (\/.+\/[a-z]*);/)?.[1];
    const body = RUNNER.match(/function code_of\(part\) \{([\s\S]*?)\n\}/)?.[1];
    expect(literal && body, "DESTRUCTIVE or code_of was renamed in scripts/migrate-all.mjs").toBeTruthy();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    const destructive = new Function(`return ${literal}`)() as RegExp;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    const codeOf = new Function("part", body!) as (part: string) => string;
    expect(destructive.test("DROP TABLE x"), "the extracted check is live").toBe(true);
    expect(PARTS.filter((part) => destructive.test(codeOf(part)))).toEqual([]);
  });
});
