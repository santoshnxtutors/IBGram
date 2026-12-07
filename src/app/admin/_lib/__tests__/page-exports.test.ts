import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A route file exports only what Next.js asks it for.
 *
 * `page.tsx` is a route contract, not a module. Next generates a type that
 * asserts the file's exports are a subset of the route exports, so one stray
 * helper fails the build — and it fails LATE, during `next build`'s TypeScript
 * pass, eighteen minutes in, with an error that names neither the export nor
 * the real problem:
 *
 *   Type error: Type 'OmitWithTag<typeof import(".../demand/page"), ...>'
 *   does not satisfy the constraint '{ [x: string]: never; }'.
 *     Property 'revealSubject' is incompatible with index signature.
 *
 * Three files had one. The build stops at the first, so finding them one at a
 * time would have cost three full build cycles to learn what this test says in
 * about a second. That is the whole reason it exists: the feedback was correct
 * but far too slow and far too obscure to act on.
 *
 * It is also how the helpers ended up there. Each was a pure function a test
 * wanted to call, and exporting it from the page was the shortest way to reach
 * it. The fix is always the same — move it to a sibling module and import it
 * from both — so the failure message says that outright.
 */

const ROOT = process.cwd();
const APP = "src/app";

/** Files Next.js treats as a route contract rather than an ordinary module. */
const ROUTE_FILES = new Set([
  "page.tsx",
  "page.ts",
  "layout.tsx",
  "layout.ts",
  "template.tsx",
  "default.tsx",
  "route.ts",
  "route.tsx",
  "error.tsx",
  "loading.tsx",
  "not-found.tsx",
  "global-error.tsx",
]);

/** Segment config, accepted on every route file. */
const SEGMENT_CONFIG = [
  "dynamic",
  "dynamicParams",
  "revalidate",
  "fetchCache",
  "runtime",
  "preferredRegion",
  "maxDuration",
  "experimental_ppr",
  "config",
];

const METADATA = [
  "metadata",
  "generateMetadata",
  "viewport",
  "generateViewport",
  "generateStaticParams",
  "alt",
  "size",
  "contentType",
];

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function allowedFor(file: string): Set<string> {
  const base = path.basename(file);
  const allowed = new Set(["default", ...SEGMENT_CONFIG]);
  if (base.startsWith("route.")) {
    for (const method of HTTP_METHODS) allowed.add(method);
    return allowed;
  }
  for (const name of METADATA) allowed.add(name);
  return allowed;
}

function walk(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  let entries: string[];
  try {
    entries = readdirSync(absolute);
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const entry of entries) {
    const relative = `${dir}/${entry}`;
    if (statSync(path.join(absolute, entry)).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      out.push(...walk(relative));
      continue;
    }
    if (ROUTE_FILES.has(entry)) out.push(relative);
  }
  return out;
}

const ROUTES = walk(APP);

/**
 * The value exports a file declares.
 *
 * `typeof import(...)` carries value exports only, so `export type` and
 * `export interface` are erased and genuinely safe. An `unstable_` export is
 * Next's own (`unstable_instant`, `unstable_dynamicStaleTime`) and is allowed
 * by prefix so a framework upgrade does not fail this test for adding one.
 *
 * Anything whose shape is not recognised is reported rather than ignored — a
 * parser that silently skips what it cannot read is how the next one gets
 * through.
 */
function valueExports(source: string): Array<{ name: string; line: number }> {
  const found: Array<{ name: string; line: number }> = [];

  source.split("\n").forEach((text, index) => {
    if (!/^export\b/.test(text)) return;
    const line = index + 1;

    // Type-only: erased before Next ever sees the module.
    if (/^export\s+(type|interface)\b/.test(text)) return;
    if (/^export\s+\{[^}]*\}\s*from\s+["'][^"']+["']\s*;?\s*$/.test(text)) {
      // A re-export of types is common and harmless; of values it is not, and
      // we cannot tell from this line alone. Report it so somebody looks.
      found.push({ name: text.trim(), line });
      return;
    }

    const declared =
      /^export\s+default\b/.exec(text) ? "default"
      : /^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(text)?.[1]
      ?? /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(text)?.[1]
      ?? /^export\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(text)?.[1]
      ?? null;

    if (declared) {
      found.push({ name: declared, line });
      return;
    }

    // `export { a, b }` without a source, or anything unparsed.
    const braced = /^export\s+\{([^}]*)\}/.exec(text);
    if (braced) {
      for (const part of braced[1]!.split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) found.push({ name, line });
      }
      return;
    }

    found.push({ name: text.trim(), line });
  });

  return found;
}

describe("route files are scanned at all", () => {
  it("finds the app's route files, so a broken walk cannot pass vacuously", () => {
    expect(ROUTES.length).toBeGreaterThan(20);
    expect(ROUTES).toContain("src/app/admin/demand/page.tsx");
    expect(ROUTES).toContain("src/app/admin/payouts/page.tsx");
  });

  it("reads real exports out of a known page", () => {
    // Proves the parser works, so an empty offender list means "clean" and not
    // "the regex matched nothing".
    const source = readFileSync(path.join(ROOT, "src/app/admin/demand/page.tsx"), "utf8");
    const names = valueExports(source).map((e) => e.name);
    expect(names).toContain("default");
    expect(names).toContain("metadata");
  });
});

describe("no route file exports a helper", () => {
  it("exports only what Next.js accepts", () => {
    const offenders: string[] = [];

    for (const file of ROUTES) {
      const allowed = allowedFor(file);
      const source = readFileSync(path.join(ROOT, file), "utf8");
      for (const { name, line } of valueExports(source)) {
        if (allowed.has(name)) continue;
        if (name.startsWith("unstable_")) continue;
        offenders.push(
          `${file}:${line}  export '${name}' — move it to a sibling module ` +
            `and import it from the page and the test`,
        );
      }
    }

    expect(offenders).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* "use server" files                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A server-actions file exports only async functions.
 *
 * Next enforces this at page-data collection, which is AFTER compiling and
 * typechecking — so `tsc` passes, the build spends twenty minutes, and then:
 *
 *   Error: Failed to collect configuration for /admin/demand
 *   [cause]: A "use server" file can only export async functions, found object.
 *
 * It names the route, not the file and not the export. The real cause was
 * `export const STAGES = [...]` in `_lib/lead-actions.ts` — an array of stage
 * labels three places legitimately need, sitting in a module with a special
 * export contract. `reconciliation/resolutions.ts` already documents this rule
 * and solves it by being its own module; `_lib/lead-stages.ts` now does too.
 *
 * The directive is detected as a DIRECTIVE, not as text. A first attempt
 * grepped for the string and flagged `resolutions.ts`, whose doc comment
 * EXPLAINS the rule and which carries no directive — so the one file that had
 * already got this right looked like the offender.
 */

/** True when the file's first statement is the `"use server"` directive. */
function hasUseServerDirective(source: string): boolean {
  let rest = source;
  for (;;) {
    const trimmed = rest.replace(/^[\s\uFEFF]+/, "");
    if (trimmed.startsWith("//")) {
      const end = trimmed.indexOf("\n");
      if (end === -1) return false;
      rest = trimmed.slice(end + 1);
      continue;
    }
    if (trimmed.startsWith("/*")) {
      const end = trimmed.indexOf("*/");
      if (end === -1) return false;
      rest = trimmed.slice(end + 2);
      continue;
    }
    return /^["']use server["']/.test(trimmed);
  }
}

function serverActionFiles(): string[] {
  const out: string[] = [];
  const stack = ["src"];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(path.join(ROOT, dir));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const relative = `${dir}/${entry}`;
      if (statSync(path.join(ROOT, relative)).isDirectory()) {
        if (entry === "__tests__" || entry === "node_modules") continue;
        stack.push(relative);
        continue;
      }
      if (!/\.tsx?$/.test(entry)) continue;
      if (hasUseServerDirective(readFileSync(path.join(ROOT, relative), "utf8"))) {
        out.push(relative);
      }
    }
  }
  return out.sort();
}

const SERVER_ACTION_FILES = serverActionFiles();

describe("server-action files are scanned at all", () => {
  it("finds them, and does not mistake a comment for a directive", () => {
    expect(SERVER_ACTION_FILES.length).toBeGreaterThan(10);
    expect(SERVER_ACTION_FILES).toContain("src/app/admin/_lib/lead-actions.ts");
    // Its doc comment contains the words; it carries no directive. The file
    // that had already solved this must not read as the one breaking it.
    expect(SERVER_ACTION_FILES).not.toContain("src/app/admin/reconciliation/resolutions.ts");
  });
});

describe("no server-action file exports a value", () => {
  it("exports only async functions", () => {
    const offenders: string[] = [];

    for (const file of SERVER_ACTION_FILES) {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      source.split("\n").forEach((text, index) => {
        if (!/^export\b/.test(text)) return;
        // Types are erased before Next ever sees the module.
        if (/^export\s+(type|interface)\b/.test(text)) return;
        // The two permitted shapes: an async function, or a const holding one.
        if (/^export\s+async\s+function\s/.test(text)) return;
        if (/^export\s+(const|let)\s+[A-Za-z_$][\w$]*\s*(:[^=]+)?=\s*async\s/.test(text)) return;
        offenders.push(
          `${file}:${index + 1}  ${text.trim().slice(0, 90)} — move it to a module ` +
            `with no "use server" directive, as _lib/lead-stages.ts does`,
        );
      });
    }

    expect(offenders).toEqual([]);
  });
});
