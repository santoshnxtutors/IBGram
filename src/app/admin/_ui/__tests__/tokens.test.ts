/**
 * The console promises "fully visible text". This proves it rather than
 * claiming it: every text token is measured against every surface it can sit
 * on, and the orange-as-text trap is asserted shut.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(path.join(__dirname, "..", "tokens.css"), "utf8");

/**
 * Where the light palette ends.
 *
 * `tokens.css` carries TWO palettes under the same token NAMES: the console's
 * light one, and `[data-studio-theme="dark"]` for the classroom's dark room
 * (tokens.css explains why that one surface earns an exception). A whole-file
 * scan therefore kept whichever value came LAST and measured
 * `--ac-navy-500: #3b74d4` (dark) against `--ac-canvas: #f6f8fb` (light) —
 * two colours from two palettes that never meet on a screen, reported as a
 * contrast failure that does not exist.
 *
 * That is worse than a false alarm. It made this suite red for a fault it
 * could not point at, and a contrast test nobody believes is a contrast test
 * nobody reads.
 *
 * Matched at the START of a line, because the comment above the block names
 * the selector too and `indexOf` would stop there.
 */
const DARK_AT = CSS.search(/^\[data-studio-theme="dark"\]/m);

/** The cut has to be found, or the scoping below is silently a no-op. */
export const LIGHT_CSS = CSS.slice(0, DARK_AT < 0 ? CSS.length : DARK_AT);

it("still knows where the dark palette begins", () => {
  // If the Studio block is renamed or moved, every assertion in this file
  // quietly goes back to measuring a mix of the two palettes.
  expect(DARK_AT, "[data-studio-theme=\"dark\"] not found at the start of a line in tokens.css").toBeGreaterThan(0);
});

/** Pull `--name: #rrggbb;` declarations out of the light palette. */
function tokens(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of LIGHT_CSS.matchAll(/(--ac-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    found[match[1]!] = match[2]!.toLowerCase();
  }
  return found;
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const r = srgbToLinear(parseInt(value.slice(0, 2), 16));
  const g = srgbToLinear(parseInt(value.slice(2, 4), 16));
  const b = srgbToLinear(parseInt(value.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

const T = tokens();
const SURFACES = ["--ac-canvas", "--ac-surface", "--ac-surface-2"] as const;

describe("console tokens", () => {
  it("defines every token the components reference", () => {
    const required = [
      "--ac-navy-900", "--ac-navy-700", "--ac-navy-500", "--ac-navy-50",
      "--ac-azure-600", "--ac-azure-500", "--ac-azure-50",
      "--ac-orange-500", "--ac-orange-50",
      "--ac-green-600", "--ac-green-50",
      "--ac-canvas", "--ac-surface", "--ac-surface-2", "--ac-line", "--ac-line-strong",
      "--ac-ink", "--ac-ink-2", "--ac-ink-3",
      "--ac-danger", "--ac-warn", "--ac-ok", "--ac-info",
    ];
    for (const token of required) {
      expect(T[token], `${token} is missing from tokens.css`).toBeDefined();
    }
  });

  describe.each(["--ac-ink", "--ac-ink-2", "--ac-ink-3"])("%s", (inkToken) => {
    it.each(SURFACES)("passes WCAG AA on %s", (surface) => {
      const ratio = contrast(T[inkToken]!, T[surface]!);
      expect(ratio, `${inkToken} on ${surface} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    });
  });

  // These carry meaning as text (a status word, a link, a heading), so they are
  // held to the same bar as body copy.
  describe.each(["--ac-danger", "--ac-warn", "--ac-ok", "--ac-info", "--ac-navy-500", "--ac-navy-700", "--ac-navy-900"])(
    "%s",
    (statusToken) => {
      it.each(SURFACES)("passes WCAG AA as text on %s", (surface) => {
        const ratio = contrast(T[statusToken]!, T[surface]!);
        expect(ratio, `${statusToken} on ${surface} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      });
    },
  );

  it("keeps status text readable on its own wash", () => {
    const pairs: Array<[string, string]> = [
      ["--ac-danger", "--ac-danger-50"],
      ["--ac-warn", "--ac-warn-50"],
      ["--ac-ok", "--ac-ok-50"],
      ["--ac-info", "--ac-info-50"],
      ["--ac-navy-700", "--ac-azure-50"],
    ];
    for (const [fg, bg] of pairs) {
      const ratio = contrast(T[fg]!, T[bg]!);
      expect(ratio, `${fg} on ${bg} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("white reads on every filled surface", () => {
    for (const fill of ["--ac-navy-500", "--ac-navy-700", "--ac-navy-900", "--ac-danger"]) {
      const ratio = contrast("#ffffff", T[fill]!);
      expect(ratio, `white on ${fill} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  /**
   * The trap this codebase would otherwise fall into: #F6871F is ~2.3:1 on
   * white. It is a fill — dots, bars, spines, badge backgrounds — and --ac-warn
   * is the text-safe orange. If someone ever "fixes" --ac-warn to the brand
   * orange, this fails.
   */
  it("treats brand orange as a fill, never as text", () => {
    const asText = contrast(T["--ac-orange-500"]!, T["--ac-surface"]!);
    expect(asText).toBeLessThan(4.5);
    expect(T["--ac-warn"]).not.toBe(T["--ac-orange-500"]);
    expect(contrast(T["--ac-warn"]!, T["--ac-surface"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps hairlines visible against their surfaces without becoming text", () => {
    // A border only needs 3:1, but it must be distinguishable at all.
    expect(contrast(T["--ac-line"]!, T["--ac-surface"]!)).toBeGreaterThan(1.1);
    expect(contrast(T["--ac-line-strong"]!, T["--ac-surface"]!)).toBeGreaterThan(1.4);
  });

  it("ships no dark-theme override", () => {
    // Light only was a deliberate scope decision; a stray dark block would
    // silently reintroduce a second set of contrast pairs nobody verifies.
    expect(CSS).not.toMatch(/prefers-color-scheme:\s*dark/);
    expect(CSS).not.toMatch(/\[data-theme="dark"\]/);
  });

  /**
   * Elevation in this system is a 1px --ac-line, never a drop shadow. The only
   * exceptions are the overlay token, the focus token, `none`, and `inset`
   * shadows — an inset cannot lift anything off the page, so it is a ring or a
   * divider rather than elevation.
   */
  it("uses a drop shadow only for overlays", () => {
    const shadows = CSS.match(/box-shadow:[^;]+;/g) ?? [];
    for (const shadow of shadows) {
      const allowed =
        shadow.includes("var(--ac-shadow-overlay)") ||
        shadow.includes("var(--ac-focus)") ||
        /box-shadow:\s*none\s*;/.test(shadow) ||
        // Every segment must be inset for it to count as a ring, not elevation.
        shadow
          .replace(/^box-shadow:/, "")
          .replace(/;$/, "")
          .split(/,(?![^(]*\))/)
          .every((segment) => segment.trim().startsWith("inset"));
      expect(allowed, `unexpected raw drop shadow: ${shadow}`).toBe(true);
    }
  });
});
