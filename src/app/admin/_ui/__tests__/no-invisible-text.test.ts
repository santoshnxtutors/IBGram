/**
 * The console was previously dark-themed, and the migration to light surfaces
 * left white text on white backgrounds in a dozen places. These scan the whole
 * admin tree so that class of bug cannot come back silently.
 *
 * Three rules:
 *   1. No legacy dark-theme utility classes survive anywhere.
 *   2. A solid brand fill always carries white text — never --ac-ink, and never
 *      nothing (which would inherit --ac-ink and vanish).
 *   3. Nothing paints white text onto a light surface token.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ADMIN = path.join(process.cwd(), "src", "app", "admin");

function adminFiles(dir: string = ADMIN): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...adminFiles(full));
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

function readAll(): Array<{ file: string; text: string }> {
  return adminFiles().map((file) => ({ file: path.relative(process.cwd(), file), text: readFileSync(file, "utf8") }));
}

/** Solid fills: anything placed on these must be white. */
const SOLID_FILLS = [
  "--ac-navy-500",
  "--ac-navy-700",
  "--ac-navy-900",
  "--ac-danger",
  "--ac-green-600",
  "--ac-azure-500",
  "--ac-orange-500",
];

const SOLID_BG = new RegExp(`bg-\\[var\\((${SOLID_FILLS.map((f) => f.replace(/-/g, "\\-")).join("|")})\\)\\]`);
const DARK_INK_TEXT = /\btext-\[var\(--ac-ink(?:-[23])?\)\]/;
const ANY_TEXT_CLASS = /\btext-(?:\[|white\b)/;

describe("no invisible text in the admin console", () => {
  const files = readAll();

  it("finds admin source to scan", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("has no legacy dark-theme utility classes", () => {
    const banned: Array<[string, RegExp]> = [
      // text-white is not banned: it is required on a solid fill. Rules below
      // catch the only bad case, which is white on a light surface.
      ["text-slate-*", /\btext-slate-\d{2,3}\b/],
      ["bg-white/<alpha>", /\bbg-white\/\[?[\d.]+\]?/],
      ["border-white/<alpha>", /\bborder-white\/\[?[\d.]+\]?/],
      ["text-emerald-*", /\btext-emerald-\d{2,3}\b/],
      ["text-amber-*", /\btext-amber-\d{2,3}\b/],
      ["text-rose-*", /\btext-rose-\d{2,3}\b/],
      ["text-sky-*", /\btext-sky-\d{2,3}\b/],
      ["bg-black/<alpha>", /\bbg-black\/\[?[\d.]+\]?/],
      ["shadow-black", /\bshadow-black\/\d+/],
      ["dark hex fill", /\bbg-\[#0[0-9a-f]{5}\]/i],
    ];

    const offences: string[] = [];
    for (const { file, text } of files) {
      for (const [name, pattern] of banned) {
        text.split("\n").forEach((line, index) => {
          if (pattern.test(line)) offences.push(`${file}:${index + 1} uses ${name}`);
        });
      }
    }
    expect(offences).toEqual([]);
  });

  /**
   * The exact bug the dark-to-light sweep introduced: `bg-emerald-300
   * text-slate-950` became a navy fill with near-black text.
   */
  it("never puts dark ink on a solid brand fill", () => {
    const offences: string[] = [];
    for (const { file, text } of files) {
      text.split("\n").forEach((line, index) => {
        if (SOLID_BG.test(line) && DARK_INK_TEXT.test(line)) {
          offences.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(offences).toEqual([]);
  });

  /**
   * A solid fill with no text colour at all inherits --ac-ink and disappears
   * just as badly as an explicit one.
   */
  it("always states a text colour on a solid brand fill", () => {
    const offences: string[] = [];
    for (const { file, text } of files) {
      text.split("\n").forEach((line, index) => {
        if (!SOLID_BG.test(line)) return;
        // Only class strings matter; a style={{ background }} object is checked by eye.
        if (!/class(?:Name)?=|^\s*(?:const|let)\s+\w+\s*=\s*["'`]/.test(line)) return;
        // Bar and chart fills are passed as a `tone`/`color`/`fill` prop and
        // never have text on them, so they need no text colour.
        if (/\b(?:tone|color|colour|fill)\s*[:=]/.test(line)) return;
        // A self-closing element (a dot, a rule, a bar) has no text children.
        if (/\/>\s*$/.test(line)) return;
        if (!ANY_TEXT_CLASS.test(line)) {
          offences.push(`${file}:${index + 1} — solid fill with no text colour`);
        }
      });
    }
    expect(offences).toEqual([]);
  });

  it("never puts white text on a light surface token", () => {
    const lightSurface = /bg-\[var\(--ac-(?:surface|surface-2|canvas|[a-z]+-50)\)\]/;
    const offences: string[] = [];
    for (const { file, text } of files) {
      text.split("\n").forEach((line, index) => {
        if (lightSurface.test(line) && /\btext-white\b/.test(line)) {
          offences.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(offences).toEqual([]);
  });
});
