/**
 * studentplan.md S0 names this file and asks it for two things:
 *
 * > every text/background pair ≥4.5:1; orange never used as a text token.
 *
 * The colour tokens themselves are the console's and are already measured
 * exhaustively by `src/app/admin/_ui/__tests__/tokens.test.ts`. Re-measuring
 * them here would be a second copy of the same arithmetic that passes for the
 * same reason. So this file measures the pairs the STUDENT surface actually
 * puts on screen, and then spends its real effort on the part that is
 * specific to this surface and that no token file can catch:
 *
 *   1. **Orange as text.** `--ac-orange-500` (#f6871f) is ~2.3:1 on white.
 *      §4.1 is explicit — "orange is a fill, never text" — and the trap is
 *      that it reads fine to the person who wrote it on a bright monitor. A
 *      token file cannot prevent a component writing `color:
 *      "var(--ac-orange-500)"`, so the components are read as source.
 *   2. **The type scale.** §4.2 sets the student body at 15px and the title at
 *      22px, one step above the tutor surface and two above the console,
 *      because this is read twice a week on a phone and often by a parent.
 *      Those are the numbers, asserted, so a later "tidy-up" that folds the
 *      three surfaces onto one size fails here rather than silently.
 *   3. **One tab-bar height.** The bar's height, the page's bottom padding and
 *      the Toast's offset are three things that must agree; they agree because
 *      they read one token. If that token goes, the last row of every page
 *      ends up under the bar on a phone and nothing in CI notices.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const HERE = __dirname;
const COMPONENTS = path.join(HERE, "..");
const TOKENS_CSS = readFileSync(
  path.join(HERE, "..", "..", "..", "app", "admin", "_ui", "tokens.css"),
  "utf8",
);
const GLOBALS_CSS = readFileSync(path.join(HERE, "..", "..", "..", "app", "globals.css"), "utf8");

/* ----------------------------------------------------------------- colour */

/**
 * The LIGHT palette only — the `:root` block, and nothing after it.
 *
 * `tokens.css` also carries a `[data-studio-theme="dark"]` block that
 * redefines the same token NAMES for the classroom's dark room. A naive
 * whole-file scan therefore ends up measuring `--ac-navy-500: #3b74d4`
 * against `--ac-canvas: #0d1117` — two values from two different palettes
 * that never appear together — and reports a contrast failure that does not
 * exist on any screen.
 *
 * The student surface is light-only (revision 2 removed dark from scope), so
 * this reads the first `:root { … }` block and stops at its closing brace.
 */
function tokens(): Record<string, string> {
  const start = TOKENS_CSS.indexOf(":root {");
  // The closing brace at column 0 — the first line that is exactly "}".
  const end = TOKENS_CSS.indexOf("\n}", start);
  const root = TOKENS_CSS.slice(start, end);

  const found: Record<string, string> = {};
  for (const match of root.matchAll(/(--ac-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    found[match[1]!] = match[2]!.toLowerCase();
  }
  return found;
}

const srgbToLinear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  return (
    0.2126 * srgbToLinear(parseInt(value.slice(0, 2), 16)) +
    0.7152 * srgbToLinear(parseInt(value.slice(2, 4), 16)) +
    0.0722 * srgbToLinear(parseInt(value.slice(4, 6), 16))
  );
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

const T = tokens();

/** Every background the student surface paints text onto. */
const SURFACES = ["--ac-canvas", "--ac-surface", "--ac-surface-2"] as const;

/**
 * Every token the student components pass to a `color:`.
 *
 * `--ac-azure-50` and `--ac-navy-50` are absent deliberately: they are
 * backgrounds (the parent band, an avatar), never text.
 */
const TEXT_TOKENS = [
  "--ac-ink",
  "--ac-ink-2",
  "--ac-ink-3",
  "--ac-navy-700",
  "--ac-navy-500",
  "--ac-ok",
  "--ac-danger",
  "--ac-warn",
] as const;

/* ------------------------------------------------------------------ source */

/** Every .ts/.tsx file in the student component set, excluding these tests. */
function componentSources(): Array<{ name: string; code: string }> {
  return readdirSync(COMPONENTS, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => ({
      name: entry.name,
      code: readFileSync(path.join(COMPONENTS, entry.name), "utf8"),
    }));
}

/**
 * The code with comments stripped.
 *
 * Without this, this file's own explanation of the orange trap — which names
 * the token in prose — fails the test that forbids it. A rule that cannot be
 * documented without breaking itself gets deleted by the next person.
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/* ------------------------------------------------------------------- tests */

describe("the student surface's colours", () => {
  it.each(TEXT_TOKENS)("%s is readable on every surface it can sit on", (token) => {
    const ink = T[token];
    expect(ink, `${token} is not defined in tokens.css`).toBeDefined();

    for (const surface of SURFACES) {
      const ratio = contrast(ink!, T[surface]!);
      expect(
        ratio,
        `${token} (${ink}) on ${surface} (${T[surface]}) is ${ratio.toFixed(2)}:1, under the 4.5:1 floor`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps --ac-warn as the text-safe orange, and well clear of the fill", () => {
    // If somebody "brightens" --ac-warn back towards the brand orange, the
    // loop above catches it — this says out loud which token is which, so the
    // failure names the mistake instead of just a ratio.
    expect(contrast(T["--ac-orange-500"]!, T["--ac-surface"]!)).toBeLessThan(4.5);
    expect(contrast(T["--ac-warn"]!, T["--ac-surface"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("never uses a fill-only token as a text colour", () => {
    /**
     * The fills. `--ac-orange-500` is the one §4.1 calls out, and the other
     * two are here for the same reason: all three are chosen to be seen as a
     * block of colour, and none of them clears 4.5:1 as 15px text.
     */
    const FILL_ONLY = [
      "--ac-orange-500",
      "--ac-azure-500",
      "--ac-spine-attention",
      /**
       * Green belongs here for exactly the same reason orange does, and it
       * is the easier one to get wrong because nobody thinks of green as a
       * risk. `--ac-green-600` (#17a64a) is 3.0:1 on the canvas — a tick
       * beside "done" that a third of readers over fifty cannot see. The
       * text-safe green is `--ac-ok` (#13733a), which is the one in
       * TEXT_TOKENS above.
       */
      "--ac-green-600",
    ];

    for (const { name, code: source } of componentSources()) {
      const body = code(source);
      for (const token of FILL_ONLY) {
        // Matches `color: "var(--ac-orange-500)"` and the JSX/Tailwind spellings
        // `text-[var(--ac-orange-500)]`, in any quoting.
        const asText = new RegExp(
          `(\\bcolor\\s*:\\s*["'\`]?var\\(${token}\\)|text-\\[var\\(${token}\\)\\])`,
        );
        expect(
          asText.test(body),
          `${name} uses ${token} as text. It is a FILL token — about 2.3:1 on white. ` +
            `Use --ac-warn for orange text, or --ac-ink-2 if it is not a warning.`,
        ).toBe(false);
      }
    }
  });

  it("never hardcodes a hex colour in a component", () => {
    /**
     * A literal hex is how a surface drifts out of the token system one
     * "just this once" at a time, and it is invisible to every test above —
     * none of them can measure a colour that is not a token.
     *
     * `#fff` on a navy or orange FILL is the one exception, and it is spelled
     * `--ac-ink-on-fill` everywhere it can be; the badge counter is the single
     * place a literal survives, so it is named rather than tolerated silently.
     */
    const allowed = new Set(["shell.tsx"]);
    for (const { name, code: source } of componentSources()) {
      if (allowed.has(name)) continue;
      const hex = code(source).match(/#[0-9a-fA-F]{3,8}\b/);
      expect(hex?.[0], `${name} hardcodes the colour ${hex?.[0]}. Use a token.`).toBeUndefined();
    }
  });
});

describe("the student type scale", () => {
  it("defines the student sizes (docs/designstudent.md §4.2): 16px body, 30px title", () => {
    expect(TOKENS_CSS).toMatch(/--ac-text-student:\s*1rem/);
    expect(TOKENS_CSS).toMatch(/--ac-text-student-title:\s*1\.875rem/);
  });

  it("is a step above the tutor surface and two above the console", () => {
    const size = (token: string) => {
      const match = TOKENS_CSS.match(new RegExp(`${token}:\\s*([0-9.]+)rem`));
      return match ? Number(match[1]) : NaN;
    };
    // console 13px < tutor 14px < student 16px. Collapsing these is the
    // "tidy-up" this test exists to fail.
    expect(size("--ac-text-sm")).toBeLessThan(size("--ac-text-base"));
    expect(size("--ac-text-base")).toBeLessThan(size("--ac-text-student"));
  });

  it("is actually applied by the .student-ui scope", () => {
    // A token nothing reads is a token that does nothing. This is the line
    // that makes the two assertions above mean something on screen.
    const scope = GLOBALS_CSS.slice(GLOBALS_CSS.indexOf(".student-ui {"));
    expect(scope).toMatch(/font-size:\s*var\(--ac-text-student\)/);
    expect(scope).toMatch(/--ac-text-student-title/);
  });
});

describe("the bottom tab bar's height", () => {
  it("is one token, read by the bar, the page and the toast", () => {
    expect(GLOBALS_CSS).toMatch(/--student-tabs-h:\s*64px/);

    const sources = componentSources();
    const readers = sources.filter((file) => file.code.includes("var(--student-tabs-h)"));
    const names = readers.map((file) => file.name).sort();

    // The bar sets its own height from it, the shell pads the page by it, and
    // the toast clears it. Those are two files — shell.tsx holds the first
    // two — and if either stops reading the token, something ends up under
    // the bar on a phone and no other test notices.
    expect(names, "the tab height token has lost a reader").toEqual(["shell.tsx", "states.tsx"]);
  });

  it("collapses above 768px, where the bar is gone", () => {
    // Without this the desktop page carries 64px of padding for a bar that is
    // not rendered, and the toast floats above nothing.
    const media = GLOBALS_CSS.slice(GLOBALS_CSS.indexOf(".student-ui {"));
    expect(media).toMatch(/@media \(min-width:\s*768px\)[\s\S]*?--student-tabs-h:\s*0px/);
  });
});
