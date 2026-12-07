import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No "use client" file may pull a server-only module into the browser bundle —
 * directly OR through a chain of innocent-looking imports.
 *
 * ## Why this exists beside the student module's version
 *
 * `src/components/student/__tests__/surface-rules.test.ts` has the original
 * guard, and it is right about the failure: a value import of anything marked
 * `server-only` breaks every page in the route group, and the stack points at
 * the import rather than at the page that made it. But it covers student
 * components only, checks seven hand-listed modules, and looks one hop deep.
 *
 * Twenty-odd agents are adding loaders and client components to the tutor and
 * studio modules at once. A new server-only loader is not on anybody's list,
 * and the realistic way in is not a client file importing `@/lib/db` — nobody
 * writes that — it is a client file importing a small pure-looking helper that
 * was later edited to read the database. One hop of checking cannot see that.
 *
 * So this finds every `server-only` module by itself, builds the import graph
 * of `src/`, and follows VALUE imports transitively. `import type` and
 * `export type` are erased at compile time and are skipped at every hop — that
 * distinction is the whole rule, and getting it wrong in either direction is a
 * false alarm or a missed outage.
 *
 * `next build` would also catch this, eventually. It takes minutes and runs at
 * the end; this takes seconds and names the file.
 */

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "__tests__") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXTENSIONS.some((ext) => name.endsWith(ext)) && !/\.(test|spec)\.[jt]sx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Strip comments, so an import mentioned in prose is not an import. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/**
 * Every module specifier this file VALUE-imports or VALUE-re-exports.
 *
 * Skips `import type {…}`, `import { type A, type B }` when EVERY binding is a
 * type, and `export type {…} from`. A mixed `import { type A, b }` is a value
 * import, because `b` survives compilation.
 */
function valueImports(source: string): string[] {
  const out: string[] = [];
  const body = code(source);

  const statement = /(?:^|;|\n)\s*(import|export)\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
  for (const match of body.matchAll(statement)) {
    const clause = match[2]!.trim();
    if (/^type\b/.test(clause)) continue;
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces && !/^[\w$]+\s*,/.test(clause) && !/^\*/.test(clause)) {
      const names = braces[1]!.split(",").map((s) => s.trim()).filter(Boolean);
      if (names.length > 0 && names.every((n) => /^type\s/.test(n))) continue;
    }
    out.push(match[3]!);
  }

  // Side-effect imports: `import "x";` — always a value import.
  for (const match of body.matchAll(/(?:^|;|\n)\s*import\s+["']([^"']+)["']/g)) out.push(match[1]!);

  return out;
}

function resolve(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(SRC, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(from), specifier);
  else return null; // a package; not ours to follow

  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => path.join(base, "index" + ext)),
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* not this one */
    }
  }
  return null;
}

const FILES = walk(SRC);
const SOURCE = new Map(FILES.map((file) => [file, readFileSync(file, "utf8")]));
const rel = (file: string) => path.relative(ROOT, file).replace(/\\/g, "/");

/** Files that declare themselves server-only. */
const SERVER_ONLY = new Set(
  FILES.filter((file) => /^\s*import\s+["']server-only["']/m.test(code(SOURCE.get(file)!))),
);

/** Value-import edges, resolved to files inside src/. */
const EDGES = new Map<string, string[]>(
  FILES.map((file) => [
    file,
    valueImports(SOURCE.get(file)!)
      .map((spec) => resolve(file, spec))
      .filter((target): target is string => target !== null),
  ]),
);

/**
 * A `"use server"` module is the sanctioned door through the boundary.
 *
 * A client component that imports one receives RPC stubs, not the module's
 * code — Next compiles each exported action into a reference that POSTs back
 * to the server. So whatever that file imports, `server-only` included, never
 * reaches the browser, and the walk must stop at it.
 *
 * The first draft of this test did not, and reported every client component
 * that calls a server action as a violation — a dozen false alarms in a row,
 * which is how a guard gets ignored.
 */
const isServerActionModule = (file: string) => /^\s*["']use server["']/m.test(SOURCE.get(file) ?? "");

/**
 * The path from `start` to a server-only module along value imports, or null.
 * Breadth-first, so the chain reported is the shortest — the one to fix.
 */
function pathToServerOnly(start: string): string[] | null {
  const seen = new Set<string>([start]);
  const queue: string[][] = [[start]];
  while (queue.length > 0) {
    const chain = queue.shift()!;
    for (const next of EDGES.get(chain[chain.length - 1]!) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      if (isServerActionModule(next)) continue;
      const extended = [...chain, next];
      if (SERVER_ONLY.has(next)) return extended;
      queue.push(extended);
    }
  }
  return null;
}

const isClient = (file: string) => /^\s*["']use client["']/m.test(SOURCE.get(file)!);

describe("the client/server boundary, across all of src/", () => {
  it("found the codebase it is meant to guard", () => {
    // If this drops, the walk has gone blind and the test below proves nothing.
    expect(FILES.length).toBeGreaterThan(500);
    expect(SERVER_ONLY.size, "no server-only modules found — the marker detection is broken").toBeGreaterThan(5);
    expect(FILES.filter(isClient).length).toBeGreaterThan(50);
  });

  it("recognises a type-only import as erased, and a mixed one as a value", () => {
    // The distinction the whole rule rests on. A false positive here would
    // flag every client file that uses a loader's TYPE, which is the
    // documented, correct way to share a shape across the boundary.
    expect(valueImports(`import type { A } from "@/lib/db";`)).toEqual([]);
    expect(valueImports(`import { type A, type B } from "@/lib/db";`)).toEqual([]);
    expect(valueImports(`export type { A } from "@/lib/db";`)).toEqual([]);
    expect(valueImports(`import { type A, b } from "@/lib/db";`)).toEqual(["@/lib/db"]);
    expect(valueImports(`import { prisma } from "@/lib/db";`)).toEqual(["@/lib/db"]);
    expect(valueImports(`export { x } from "./x";`)).toEqual(["./x"]);
    expect(valueImports(`import "server-only";`)).toEqual(["server-only"]);
    expect(valueImports(`// import { prisma } from "@/lib/db";`)).toEqual([]);
  });

  it("no client component reaches a server-only module, however indirectly", () => {
    const violations: string[] = [];
    for (const file of FILES.filter(isClient)) {
      const chain = pathToServerOnly(file);
      if (chain) violations.push(chain.map(rel).join("\n      -> "));
    }
    expect(
      violations,
      `A "use client" file value-imports, directly or through other modules, a file marked server-only.\n` +
        `That fails the production build and takes down every route in its group.\n` +
        `Break the chain with \`import type\`, or move the read into a server component and pass the data down as props.\n\n  ` +
        violations.join("\n\n  "),
    ).toEqual([]);
  });
});
