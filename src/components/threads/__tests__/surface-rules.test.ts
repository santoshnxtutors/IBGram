/**
 * The house rules, held against the chat itself.
 *
 * `src/components/student/__tests__/surface-rules.test.ts` reads the student
 * routes and `src/components/tutor/__tests__/surface-rules.test.ts` reads the
 * tutor routes plus the `components/dashboard/` panels they import. Neither
 * follows an import into this folder — and this folder is the biggest single
 * thing either surface renders: `/student/messages` and `/tutor/messages` both
 * put `DashboardThreads` on screen. That is how the chat kept the retired look
 * (the marketing kit's semantic colours, `dark:` variants, gradients, the
 * shadcn `Button`) after every page around it had moved to the tokens, with
 * both guards green.
 *
 * So this reads every component here and asserts what the two surface guards
 * assert, plus the one thing peculiar to this folder: it draws ONLY with the
 * `--ac` tokens. The light palette is the contract (the dashboard is light
 * only), and a semantic colour here is a second palette nobody measured.
 *
 * None of these is a style preference. Each is a defect that has shipped in
 * this repo, and each is invisible to typecheck and to every other test.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = path.join(__dirname, "..");
const SRC = path.join(DIR, "..", "..");

type SourceFile = { name: string; code: string; raw: string };

/** Comments stripped, so a file explaining a rule does not break it. */
const strip = (raw: string) => raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ALL: SourceFile[] = readdirSync(DIR, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map((entry) => {
    const raw = readFileSync(path.join(DIR, entry.name), "utf8");
    return { name: entry.name, code: strip(raw), raw };
  });

/**
 * Files not held to the rules yet, by name, with the reason.
 *
 * `ThreadsShell.tsx` still draws its loading box and its staff marker in the
 * old colours: it was the one file here the re-skin could not edit. The last
 * test below fails as soon as it stops breaking a rule, so this entry cannot
 * outlive the reason for it.
 */
const NOT_YET = new Set(["ThreadsShell.tsx"]);

const FILES = ALL.filter((file) => !NOT_YET.has(file.name));

/* The rules, each a predicate over comment-stripped code. */

const UTILITY = "(?:bg|text|border(?:-[trblxy])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|placeholder|decoration|accent|caret|shadow)";
const SEMANTIC = new RegExp(
  `(?<![\\w-])${UTILITY}-(?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring)(?:-foreground)?(?![\\w-])`,
);
const PALETTE = new RegExp(
  `(?<![\\w-])${UTILITY}-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\\d{2,3})?(?![\\w-])`,
);
const FILL_ONLY = ["--ac-orange-500", "--ac-green-600", "--ac-azure-500", "--ac-spine-attention"];
const FILL_AS_TEXT = new RegExp(
  `(\\bcolor\\s*:\\s*["'\`]?var\\((${FILL_ONLY.join("|")})\\)|text-\\[var\\((${FILL_ONLY.join("|")})\\)\\]|text-\\((${FILL_ONLY.join("|")})\\))`,
);

const RULES: Array<{ name: string; broken: (file: SourceFile) => boolean }> = [
  { name: "semantic colour", broken: (file) => SEMANTIC.test(file.code) },
  { name: "palette colour", broken: (file) => PALETTE.test(file.code) },
  { name: "dark: variant", broken: (file) => /(?<![\w-])dark:(?=[a-z])/.test(file.code) },
  { name: "shadcn kit", broken: (file) => /["']@\/components\/ui\//.test(file.code) },
  { name: "retired dashboard/ui", broken: (file) => /["']@\/components\/dashboard\/ui["']/.test(file.code) },
  { name: "gradient", broken: (file) => /(?<![\w-])bg-(?:linear|gradient|radial|conic)-|radial-gradient\(/.test(file.code) },
];

const offenders = (broken: (file: SourceFile) => boolean) => FILES.filter(broken).map((file) => file.name);

describe("the shared chat (src/components/threads)", () => {
  it("is actually being read, and is what both message pages render", () => {
    // A path typo would make every assertion below pass over an empty list.
    expect(FILES.length, "no thread components were found — has the folder moved?").toBeGreaterThan(5);

    // The reason this guard exists. If either page stops rendering the shared
    // chat, these rules may belong somewhere else.
    for (const page of [
      "app/(dashboard)/student/messages/_components/MessagesSurface.tsx",
      "app/(dashboard)/tutor/messages/MessagesTabs.tsx",
    ]) {
      const code = strip(readFileSync(path.join(SRC, page), "utf8"));
      expect(code, `${page} no longer renders DashboardThreads`).toMatch(
        /from\s+["']@\/components\/threads\/DashboardThreads["']/,
      );
    }
  });

  it("draws only with the --ac tokens: no semantic or palette colour classes", () => {
    expect(
      offenders(RULES[0]!.broken),
      "These use the marketing kit's semantic colours. Use the --ac tokens — ink, line, surface, navy, " +
        "danger, ok, warn — so the chat is measured by the same contrast tests as everything around it.",
    ).toEqual([]);
    expect(
      offenders(RULES[1]!.broken),
      "These use a Tailwind palette colour. Use a token; the text-safe green and orange are --ac-ok and --ac-warn.",
    ).toEqual([]);
  });

  it("never writes a dark: variant", () => {
    expect(offenders(RULES[2]!.broken), "The dashboard is light-only; a dark: utility is an unmeasured palette.").toEqual(
      [],
    );
  });

  it("does not build with the shadcn kit or the retired dashboard/ui", () => {
    expect(offenders(RULES[3]!.broken), "Spread tutorButton() onto a plain button instead.").toEqual([]);
    expect(offenders(RULES[4]!.broken), "Everything in dashboard/ui has a house twin.").toEqual([]);
  });

  it("has no gradient band or dot-grid wallpaper", () => {
    expect(offenders(RULES[5]!.broken), "The house elevation is a 1px hairline, not a gradient.").toEqual([]);
  });

  it("never uses a fill-only token as a text colour", () => {
    expect(
      offenders((file) => FILL_AS_TEXT.test(file.code)),
      "A FILL token as text fails WCAG AA at body size. Use --ac-warn for orange text and --ac-ok for green.",
    ).toEqual([]);
  });

  it("never hardcodes a colour", () => {
    const ALLOWED = new Set(["#fff", "#ffffff", "#000", "#000000"]);
    const found = FILES.flatMap((file) =>
      [...file.code.matchAll(/#[0-9a-fA-F]{3,8}\b/g)]
        .filter((match) => !ALLOWED.has(match[0].toLowerCase()))
        .map((match) => `${file.name}: ${match[0]}`),
    );
    expect(found, "A colour that is not a token is invisible to every contrast test.").toEqual([]);
  });

  it("sizes text from a token only with the length hint", () => {
    /**
     * Tailwind cannot tell what a bare `var()` holds, so it guesses colour:
     * the bracketed `--ac-text-*` spelling without the `length:` hint compiles
     * to a `color` declaration and sets no size at all. Checked against the
     * installed compiler, not assumed — the text simply renders at whatever
     * size it inherited, which nobody notices on one screen.
     */
    expect(
      offenders((file) => /text-\[var\(--ac-text-/.test(file.code)),
      "Write the token font size with the length: hint, or it compiles to a colour.",
    ).toEqual([]);
  });

  it("gives every flex child a chance to shrink", () => {
    // One long name or URL in a flex row pushes the chat wider than a phone.
    expect(
      offenders((file) => /\bflex-1\b/.test(file.code) && !/\bmin-w-0\b/.test(file.code)),
      "flex-1 with no min-w-0 anywhere in the file overflows at 360px.",
    ).toEqual([]);
  });

  it("never writes a Tailwind class with a placeholder inside the brackets", () => {
    // Checked against the RAW text: Tailwind scans comments too, and one
    // ellipsis inside a bracket once 500ed every page from a doc comment. The
    // ellipsis is spelled as an escape so this line cannot become one itself.
    const placeholder = new RegExp("[a-z-]{2,}\\[[^\\]]*(?:\\u2026|\\.\\.\\.)[^\\]]*\\]");
    expect(ALL.filter((file) => placeholder.test(file.raw)).map((f) => f.name)).toEqual([]);
  });

  it("only exempts files that still break a rule", () => {
    for (const name of NOT_YET) {
      const file = ALL.find((candidate) => candidate.name === name);
      expect(file, `${name} is exempt but no longer exists — remove it from NOT_YET`).toBeDefined();
      expect(
        RULES.some((rule) => rule.broken(file!)),
        `${name} now passes every rule — delete it from NOT_YET so the guard holds it too`,
      ).toBe(true);
    }
  });
});
