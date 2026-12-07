/**
 * The tutor profile form is painted in the --ac tokens, and only those.
 *
 * It used to be the one file in the repo that mixed both looks: a house
 * `PageTitle` and `Panel` shell around shadcn controls, `bg-primary` chips,
 * emerald and amber status boxes and `muted-foreground` hints. Each half looked
 * fine on its own, which is how the mix survived review — the page read as two
 * products stitched together at the section borders.
 *
 * `src/components/tutor/__tests__/surface-rules.test.ts` already holds every
 * tutor route to "no shadcn imports" and "no dark: variants". What it cannot
 * see is the colour CLASSES those controls left behind, which work without any
 * import at all — so that is what this file pins, for the page that had them.
 *
 * Read as source rather than rendered, in the style of the surface rules: a
 * render would need the session, the profile API and the city fetch mocked to
 * ask a question about the file.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RAW = readFileSync(path.join(__dirname, "..", "page.tsx"), "utf8");
// Comments stripped, so a comment explaining a rule does not break it.
const CODE = RAW.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the tutor profile form", () => {
  it("is reading the file it thinks it is", () => {
    // The path climbs out of a route group with brackets in its name. A moved
    // file would make every assertion below pass over an empty string.
    expect(CODE, "tutor/profile/page.tsx was not found").toContain("TutorProfilePage");
  });

  it("uses none of the marketing site's colour classes", () => {
    const retired: Array<[string, RegExp]> = [
      ["semantic theme tokens", /\b(?:text-muted-foreground|text-foreground|border-border|bg-background|bg-muted|text-destructive|bg-destructive)\b/],
      ["primary as a colour", /\b(?:bg|text|border|accent)-primary\b/],
      ["raw Tailwind status palettes", /\b(?:bg|text|border|from|via)-(?:emerald|amber|rose)-\d/],
    ];
    for (const [what, pattern] of retired) {
      expect(CODE.match(pattern)?.[0], `profile/page.tsx still uses ${what}`).toBeUndefined();
    }
  });

  it("keeps the searchable currency picker", () => {
    // It replaced a two-option rupee/dollar dropdown that silently reset any
    // other currency on save; a "tidy" swap to a native select brings that back.
    expect(CODE).toMatch(/<SearchSelect[\s\S]*?name="currency"[\s\S]*?options=\{TUTOR_CURRENCY_OPTIONS\}/);
  });
});
