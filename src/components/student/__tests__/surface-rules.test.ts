/**
 * The rules the whole student surface is held to — checked against the pages,
 * not only against the component set.
 *
 * `tokens.test.ts` reads `src/components/student/` and proves the COMPONENTS
 * obey the design system. That is the easy half: those files were written
 * against the system and by one author. The pages are where it actually
 * breaks, because a page is written under pressure, by whoever needed the
 * feature, and `color: "#1f2937"` is one keystroke away from being correct.
 *
 * So this file reads every route under `(dashboard)/student/` and asserts the
 * four rules a reviewer would otherwise have to hold in their head:
 *
 *   1. **Orange and green are fills.** `--ac-orange-500` is about 2.3:1 on
 *      white and `--ac-green-600` is 3.0:1. Both read fine to the person who
 *      wrote them on a bright monitor and fail WCAG AA as text. The
 *      text-safe pair is `--ac-warn` and `--ac-ok`.
 *   2. **No hardcoded colours.** A literal hex is how a surface leaves the
 *      token system one "just this once" at a time, and no contrast test can
 *      see it, because it is not a token.
 *   3. **The retired look stays retired.** F1 asked for "a redesign, not a
 *      re-skin". The gradient `PageHeader`, the four-up `StatTile` grid and
 *      the `SectionCard` grid were the thing being replaced, and are deleted
 *      now; one page restoring them brings the old surface back with it.
 *   4. **A client page never value-imports a server module.** A value import
 *      of anything carrying `server-only` takes down every route in the
 *      group with a 500, and the error points at the import, not at the
 *      page.
 *
 * None of these is a style preference. Each is a defect that has actually
 * shipped in this repo, and each is invisible to typecheck and to every other
 * test.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.join(__dirname, "..", "..", "..", "app", "(dashboard)", "student");

type SourceFile = { name: string; code: string; raw: string };

/** Every .ts/.tsx under the student routes, including `_components`. */
function sources(dir: string, found: SourceFile[] = []): SourceFile[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      sources(full, found);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    const raw = readFileSync(full, "utf8");
    found.push({
      name: path.relative(ROOT, full).replace(/\\/g, "/"),
      // Comments stripped, so a file explaining a rule does not break it.
      code: raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1"),
      raw,
    });
  }
  return found;
}

const FILES = sources(ROOT);

describe("the student routes", () => {
  it("are actually being read", () => {
    // A path typo would make every assertion below pass over an empty list,
    // which is the quietest way for a test like this to stop testing.
    expect(FILES.length, "no student route files were found — has the path moved?").toBeGreaterThan(5);
  });

  it("never use a fill-only token as a text colour", () => {
    const FILL_ONLY = ["--ac-orange-500", "--ac-green-600", "--ac-azure-500", "--ac-spine-attention"];

    for (const file of FILES) {
      for (const token of FILL_ONLY) {
        const asText = new RegExp(
          `(\\bcolor\\s*:\\s*["'\`]?var\\(${token}\\)|text-\\[var\\(${token}\\)\\])`,
        );
        expect(
          asText.test(file.code),
          `${file.name} uses ${token} as text. It is a FILL token and fails WCAG AA at body size. ` +
            `Use --ac-warn for orange text and --ac-ok for green.`,
        ).toBe(false);
      }
    }
  });

  it("never hardcode a colour", () => {
    /**
     * `#fff` and `#000` on a navy or danger FILL are the only literals that
     * survive anywhere in this system, and even those are spelled
     * `--ac-ink-on-fill` wherever they can be. Anything else is drift.
     */
    const ALLOWED = new Set(["#fff", "#ffffff", "#000", "#000000"]);

    for (const file of FILES) {
      for (const match of file.code.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        const hex = match[0].toLowerCase();
        // A hex inside a URL fragment or an id selector is not a colour.
        if (ALLOWED.has(hex)) continue;
        expect(
          false,
          `${file.name} hardcodes the colour ${match[0]}. Use a token — the contrast tests ` +
            `cannot see a colour that is not one.`,
        ).toBe(true);
      }
    }
  });

  it("do not import the retired look back in", () => {
    /**
     * `StatTile`, `SectionCard` and `PageHeader` are the three things fault
     * F1 and F3 name by name: the four-box grid and the gradient header that
     * pushed the next class below the fold on a phone.
     *
     * All four names below are deleted from dashboard/ui, so today an import
     * of one fails typecheck before it gets here. They stay listed for the day
     * one is restored: `dashboard/__tests__/dead-exports.test.ts` only objects
     * to an export nobody imports, so a revived header WITH a student caller
     * would pass typecheck and that test both.
     *
     * `Stars`, the one export the module has left, is not listed: importing
     * it is a duplication rather than a reversal of the redesign.
     */
    const RETIRED = ["StatTile", "SectionCard", "PageHeader", "HeaderPill"];

    for (const file of FILES) {
      if (!/@\/components\/dashboard\/ui/.test(file.code)) continue;
      const importLine =
        /import\s*\{([^}]*)\}\s*from\s*["']@\/components\/dashboard\/ui["']/.exec(file.code)?.[1] ?? "";
      for (const name of RETIRED) {
        expect(
          new RegExp(`\\b${name}\\b`).test(importLine),
          `${file.name} imports ${name} from the retired dashboard/ui. ` +
            `Phase S0 is "a redesign, not a re-skin" — use PageTitle/Panel/Section from @/components/student.`,
        ).toBe(false);
      }
    }
  });

  it("never value-import a server-only module into a client component", () => {
    /**
     * The failure is total and the message is misleading: a value import of
     * anything that carries `server-only` 500s every route in the group, and
     * the stack points at the import rather than at the page that did it.
     *
     * `import type` is fine — it is erased at compile time. So the rule is
     * specifically about VALUE imports, and the distinction is the whole
     * test.
     */
    const SERVER_MODULES = [
      "@/lib/student/payments",
      "@/lib/student/home-loader",
      "@/lib/student/classes-loader",
      "@/lib/student/tutors-loader",
      "@/lib/student/support-loader",
      "@/lib/student/account-loader",
      "@/lib/db",
    ];

    for (const file of FILES) {
      if (!/^\s*["']use client["']/m.test(file.raw)) continue;

      for (const serverModule of SERVER_MODULES) {
        const valueImport = new RegExp(
          `import\\s+(?!type\\b)[^;]*?from\\s*["']${serverModule.replace(/[/.]/g, "\\$&")}["']`,
        );
        expect(
          valueImport.test(file.code),
          `${file.name} is "use client" and value-imports ${serverModule}, which is server-only. ` +
            `This 500s every page in the (dashboard) group. Use \`import type\`, or move the read to a server component.`,
        ).toBe(false);
      }
    }
  });

  it("never writes a Tailwind class with a placeholder inside the brackets", () => {
    /**
     * This one broke the whole app, from a COMMENT.
     *
     * Tailwind v4 scans the raw file — comments included — for candidate
     * class names. A doc comment explaining a choice wrote an example class
     * with an ellipsis standing in for the real token. Tailwind extracted it
     * as a genuine candidate and emitted a rule whose colour value was an
     * ellipsis. That is invalid CSS, so the PostCSS parse of `globals.css`
     * failed, so EVERY route in the app returned 500 — from a line that is
     * not code and that typecheck, eslint and every other test here ignore.
     *
     * Checked against the RAW text, not the comment-stripped version, which
     * is the whole point: the scanner does not strip comments either.
     *
     * The rule is narrow on purpose — an ellipsis or a `...` inside the
     * square brackets of an arbitrary value. Prose may say "…" freely.
     */
    const PLACEHOLDER = /\[[^\]]*(?:…|\.\.\.)[^\]]*\]/;

    for (const file of FILES) {
      const hit = PLACEHOLDER.exec(file.raw);
      // Only a Tailwind-shaped candidate matters: something that looks like a
      // utility immediately before the bracket.
      if (!hit) continue;
      const before = file.raw.slice(Math.max(0, hit.index - 24), hit.index);
      if (!/[a-z-]{2,}$/.test(before)) continue;

      expect(
        false,
        `${file.name} contains "${before.match(/[a-z-]+$/)?.[0] ?? ""}${hit[0]}". ` +
          `Tailwind scans comments and will emit that as real CSS with an ellipsis for a value, ` +
          `which fails the PostCSS parse and 500s every page. Write the example without brackets.`,
      ).toBe(true);
    }
  });

  it("give every flex child a chance to shrink", () => {
    /**
     * The 360px overflow bug, caught statically.
     *
     * A flex child without `min-w-0` refuses to shrink below its content, so
     * one long string — a tutor's email, a subject name, a Meet URL — pushes
     * the row wider than the window and the whole page slides sideways under
     * a thumb. The e2e spec catches it at three viewports; this catches the
     * shape before the browser is involved.
     *
     * Asserted loosely on purpose: it checks that a file using `flex-1` uses
     * `min-w-0` SOMEWHERE, not that every instance is paired. A strict
     * pairing rule would be unreadable and would fail on the many correct
     * cases where the child is a fixed-width icon.
     */
    for (const file of FILES) {
      if (!/\bflex-1\b/.test(file.code)) continue;
      expect(
        /\bmin-w-0\b/.test(file.code),
        `${file.name} uses flex-1 with no min-w-0 anywhere. At 360px a long ` +
          `tutor name or subject will push the row past the viewport.`,
      ).toBe(true);
    }
  });
});
