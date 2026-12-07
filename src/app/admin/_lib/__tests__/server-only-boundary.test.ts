import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * No client component may import a value from a `server-only` module.
 *
 * ## The failure this exists to prevent
 *
 * `src/app/admin/_lib/threads.ts` begins with `import "server-only"`, which is
 * correct — it reads the database. It also held three broadcast-audience
 * constants, and `BroadcastComposer.tsx`, a `"use client"` file, imported them:
 *
 *   import { AUDIENCE_LABELS, AUDIENCE_TYPES, USER_STATUSES, … } from "../_lib/threads";
 *
 * A value import is a real runtime import, so `server-only` was pulled into a
 * browser bundle and webpack refused the module. That did not break the
 * broadcast page. **Every page under `/admin` returned HTTP 500**, including
 * the dashboard, because they share one compilation and one refused module
 * fails all of it. The console was completely down.
 *
 * It survived `npm run typecheck` (exit 0), `npm run lint` (exit 0) and 2,631
 * passing tests. It had to: the import is perfectly typed and perfectly
 * linted. The rule it breaks is a **bundler boundary**, which exists only when
 * something builds a client bundle — so the only gates that could see it were
 * `next build`, twenty minutes in, or loading a page.
 *
 * `page-exports.test.ts` could not have caught it either: that test checks
 * what route files EXPORT, and this is about what an ordinary component
 * IMPORTS.
 *
 * ## What counts as a violation
 *
 * `import type { Foo } from "./server-thing"` is erased by TypeScript and
 * leaves no runtime import. It is safe, and three Phase 7 client components do
 * exactly that quite correctly.
 *
 * Everything else is a violation, including the mixed form that is easy to
 * read as type-only:
 *
 *   import { SOME_CONST, type Foo } from "./server-thing";   // ← a value import
 *
 * The rule is transitive. A client component importing module A, where A
 * imports a `server-only` module B, fails just as hard — so this walks the
 * import graph rather than checking one hop.
 */

const ROOT = process.cwd();

/** Where client components and their dependencies live. */
const ROOTS = ["src/app", "src/components", "src/lib"];

const SOURCE = /\.(ts|tsx)$/;
const SKIP_DIR = new Set(["node_modules", ".next", "__tests__", "__mocks__"]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIR.has(entry)) continue;
    const full = path.join(dir, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) walk(full, out);
    else if (SOURCE.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const FILES = ROOTS.flatMap((r) => walk(path.join(ROOT, r)));

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/**
 * Is the "use client" directive actually present?
 *
 * The DIRECTIVE, not the string. A file explaining `"use client"` in a comment
 * is not a client component, and a test that matched the text would report it
 * as one — then somebody would "fix" a file that was never wrong.
 */
function isClientComponent(source: string): boolean {
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;
    return /^["']use client["']\s*;?$/.test(line);
  }
  return false;
}

/** Same reasoning, for the module that must never reach a browser. */
function isServerOnly(source: string): boolean {
  return /^\s*import\s+["']server-only["']\s*;?\s*$/m.test(source);
}

/**
 * Is this a `"use server"` module — a server-action file?
 *
 * These are a BOUNDARY, and the walk below must stop at them. A client
 * component importing a server action is the normal, correct Next.js pattern:
 * the bundler replaces the import with an RPC stub, so nothing the action file
 * imports — `prisma`, `server-only`, anything — reaches the browser.
 *
 * The first version of this test did not know that, and reported twenty-odd
 * violations, every one of them a client component importing an ordinary
 * `*-actions.ts`. All were correct code. That matters more than the wasted
 * run: a guard that cries wolf gets switched off, and then it is not there on
 * the day it would have caught something. The one real violation would have
 * been buried in the noise.
 */
function isServerAction(source: string): boolean {
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;
    return /^["']use server["']\s*;?$/.test(line);
  }
  return false;
}

/**
 * Every import in a file, split into value imports and type-only imports.
 *
 * `import type { … } from "x"` and `import { type A, type B } from "x"` are
 * type-only. `import { A, type B } from "x"` is NOT — `A` survives to runtime
 * and drags the whole module with it, which is exactly the form that broke the
 * console.
 */
/**
 * Blank out comments, keeping offsets so nothing else shifts.
 *
 * The import matcher below has to span newlines, because a multi-line
 * `import {\n a,\n b,\n} from "x"` is ordinary. That made it span COMMENTS
 * too, and this guard misparsed in both directions:
 *
 *   - **False positive.** A file whose comment contained the word `import`
 *     had the lazy body swallow the comment AND the real `import type`
 *     statement below it, so a correct type-only import was reported as a
 *     value import. A guard that is red on correct code gets "fixed" by
 *     editing the innocent file, or switched off.
 *   - **False negative, which is the dangerous half.** A comment containing
 *     the literal `import type ` followed by a genuine VALUE import of a
 *     `server-only` module was classified type-only and passed clean — the
 *     exact HTTP-500-on-every-page failure this file exists to catch.
 *
 * Replacing with spaces rather than deleting keeps every subsequent index
 * where it was, so nothing downstream has to care that this ran.
 */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, prefix: string) => prefix + " ".repeat(m.length - prefix.length));
}

function imports(source: string): Array<{ spec: string; typeOnly: boolean }> {
  const out: Array<{ spec: string; typeOnly: boolean }> = [];
  /**
   * Anchored at a line start, over comment-free text.
   *
   * `^\s*import` with the `m` flag means a stray `import` inside prose can no
   * longer begin a match even if the comment stripper above is ever defeated
   * — two independent reasons the bug cannot come back.
   */
  const re = /^\s*import\s+(type\s+)?([^;'"]*?)\s*from\s*["']([^"']+)["']/gm;

  for (const match of withoutComments(source).matchAll(re)) {
    const declaredTypeOnly = Boolean(match[1]);
    const clause = match[2] ?? "";
    const spec = match[3]!;

    if (declaredTypeOnly) {
      out.push({ spec, typeOnly: true });
      continue;
    }

    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) {
      const names = braces[1]!
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean);
      const hasDefaultOrNamespace = clause.replace(/\{[\s\S]*\}/, "").replace(/[,\s]/g, "") !== "";
      const everyNameIsType = names.length > 0 && names.every((n) => /^type\s/.test(n));
      out.push({ spec, typeOnly: everyNameIsType && !hasDefaultOrNamespace });
      continue;
    }

    out.push({ spec, typeOnly: false });
  }

  // `import "server-only"` and other side-effect imports carry no clause and
  // are matched separately, because they have no `from`.
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']\s*;?\s*$/gm)) {
    out.push({ spec: match[1]!, typeOnly: false });
  }

  return out;
}

/** Resolve an import specifier to a file on disk, or null if it is a package. */
function resolve(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null; // a node_modules package

  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep trying */
    }
  }
  return null;
}

const sources = new Map<string, string>();
for (const file of FILES) sources.set(file, read(file));

const SERVER_ONLY = new Set(
  [...sources.entries()].filter(([, src]) => isServerOnly(src)).map(([file]) => file),
);

const SERVER_ACTIONS = new Set(
  [...sources.entries()].filter(([, src]) => isServerAction(src)).map(([file]) => file),
);

const CLIENT = [...sources.entries()].filter(([, src]) => isClientComponent(src)).map(([f]) => f);

/**
 * Walk from a client component through its VALUE imports, and report the first
 * `server-only` module it reaches.
 *
 * Type-only edges are not followed: they vanish at compile time, so they
 * cannot drag anything into a bundle.
 */
function reachesServerOnly(entry: string): string[] | null {
  const seen = new Set<string>([entry]);
  const queue: Array<{ file: string; path: string[] }> = [{ file: entry, path: [entry] }];

  while (queue.length > 0) {
    const { file, path: trail } = queue.shift()!;
    const source = sources.get(file);
    if (source === undefined) continue;

    for (const imported of imports(source)) {
      if (imported.typeOnly) continue;

      const target = resolve(file, imported.spec);
      if (!target || seen.has(target)) continue;
      seen.add(target);

      const next = [...trail, target];
      if (SERVER_ONLY.has(target)) return next;

      // A `"use server"` file is where the walk stops. Next turns it into an
      // RPC stub, so whatever it imports never reaches the browser.
      if (SERVER_ACTIONS.has(target)) continue;

      queue.push({ file: target, path: next });
    }
  }
  return null;
}

const rel = (file: string) => path.relative(ROOT, file).replace(/\\/g, "/");

describe("the server-only boundary", () => {
  it("found client components and server-only modules to check", () => {
    // A rule that matches nothing passes for ever and proves nothing. If the
    // directive detection breaks, this fails rather than the suite going
    // quietly green.
    expect(CLIENT.length, "no client components found — the detector is broken").toBeGreaterThan(5);
    expect(SERVER_ONLY.size, "no server-only modules found — the detector is broken").toBeGreaterThan(5);
    expect(
      SERVER_ACTIONS.size,
      'no "use server" modules found — the boundary detector is broken, and every client ' +
        "component importing a server action would be reported as a violation",
    ).toBeGreaterThan(5);
  });

  it("no client component reaches a server-only module through a value import", () => {
    const violations: string[] = [];

    for (const file of CLIENT) {
      const trail = reachesServerOnly(file);
      if (!trail) continue;

      const chain = trail.map(rel).join("\n        -> ");
      violations.push(
        `  ${rel(file)}\n     imports (at runtime):\n        ${chain}\n` +
          `     which is "server-only".\n` +
          `     Fix: move the shared constants/types into a sibling module with no\n` +
          `     server-only import, re-export them from the server module, and point the\n` +
          `     client component at the sibling. See src/app/admin/_lib/threads-shared.ts.`,
      );
    }

    expect(
      violations,
      `\n\n${violations.length} client component(s) pull "server-only" into a browser bundle.\n` +
        `webpack refuses the module, and because every page under a route group shares one\n` +
        `compilation, this returns HTTP 500 on ALL of them — not just the page that did it.\n\n` +
        `${violations.join("\n\n")}\n`,
    ).toEqual([]);
  });

  it("treats a mixed value-and-type import as a value import", () => {
    // The form that broke the console reads as type-only at a glance:
    //   import { AUDIENCE_TYPES, type AudienceFilter } from "../_lib/threads";
    // `AUDIENCE_TYPES` survives compilation and drags the module with it.
    const mixed = imports(`import { SOME_CONST, type Foo } from "./x";`);
    expect(mixed[0]!.typeOnly).toBe(false);

    const pureType = imports(`import type { Foo } from "./x";`);
    expect(pureType[0]!.typeOnly).toBe(true);

    const allInlineTypes = imports(`import { type A, type B } from "./x";`);
    expect(allInlineTypes[0]!.typeOnly).toBe(true);

    const defaultImport = imports(`import X from "./x";`);
    expect(defaultImport[0]!.typeOnly).toBe(false);
  });

  it("detects the directive, not the string", () => {
    expect(isClientComponent(`"use client";\nexport const a = 1;`)).toBe(true);
    expect(isClientComponent(`'use client'\nexport const a = 1;`)).toBe(true);
    // A file that merely mentions it is not a client component, and reporting
    // one would send somebody to "fix" a file that was never wrong.
    expect(isClientComponent(`// explains "use client" in a comment\nexport const a = 1;`)).toBe(false);
    expect(isClientComponent(`/**\n * "use client" in a doc block\n */\nexport const a = 1;`)).toBe(false);
    expect(isClientComponent(`export const note = '"use client"';`)).toBe(false);
  });
});
