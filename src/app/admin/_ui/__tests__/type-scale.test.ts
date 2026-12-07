import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A size token must be written so Tailwind emits a SIZE.
 *
 * Tailwind v4 cannot know what type a bare CSS variable holds, so for the
 * ambiguous `text-` utility it guesses colour. `text-[var(--ac-text-lg)]`
 * therefore compiles to `color: var(--ac-text-lg)` — a length where a colour
 * belongs, which the browser drops. The console's whole type scale (11 to 24
 * px) silently failed to apply in 871 places across 144 files, and nothing
 * looked broken: the text simply inherited whatever size its parent had.
 *
 * The `length:` hint is what makes it a font size:
 *
 *   text-[var(--ac-text-lg)]          ->  color: var(--ac-text-lg)      wrong
 *   text-[length:var(--ac-text-lg)]   ->  font-size: var(--ac-text-lg)  right
 *
 * Checked against Tailwind's own compiler, not assumed. The same rule holds for
 * the shorthand: `text-(--ac-text-lg)` is colour, `text-(length:--ac-text-lg)`
 * is size.
 */

const SRC = path.join(process.cwd(), "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !full.includes(`${path.sep}__tests__${path.sep}`)) out.push(full);
  }
  return out;
}

const AMBIGUOUS = /text-\[var\(--ac-text-[a-z0-9-]+\)\]|text-\(--ac-text-[a-z0-9-]+\)/g;

describe("the type scale", () => {
  it("never writes a size token in the form Tailwind compiles to a colour", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const match of line.matchAll(AMBIGUOUS)) {
          offenders.push(`${path.relative(process.cwd(), file)}:${index + 1}  ${match[0]}`);
        }
      });
    }
    expect(
      offenders,
      `These set a COLOUR, not a size. Write text-[length:var(--ac-text-…)] instead.\n  ${offenders.slice(0, 20).join("\n  ")}`,
    ).toEqual([]);
  });
});
