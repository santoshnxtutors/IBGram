import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every dashboard route is noindex (teacherplan.md §7 Phase T0). The tutor's
 * PUBLIC page is the indexable one and is not in this tree.
 *
 * Two halves, because either alone is weak: the layout really does export the
 * directive, AND no page underneath it quietly turns indexing back on.
 */

const DASHBOARD = path.join(process.cwd(), "src", "app", "(dashboard)");

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, out);
    else if (entry.name === "page.tsx" || entry.name === "layout.tsx") out.push(full);
  }
  return out;
}

describe("dashboard routes are noindex", () => {
  /**
   * 60s, against a default of 5s — and it is contention, not a slow assertion.
   *
   * This imports the real `(dashboard)/layout`, which pulls the whole shell,
   * the settings store and Prisma through the transform. Alone it finishes in
   * about four seconds; run beside fifty-five other files on a machine with
   * this much of its RAM already spoken for, it has been seen to pass thirty.
   * The assertion is one `toEqual` — raising the limit admits a real resource
   * constraint rather than papering over a slow code path.
   */
  it("declares robots index:false, follow:false on the route-group layout", async () => {
    const mod = (await import("@/app/(dashboard)/layout")) as {
      metadata: { robots?: { index?: boolean; follow?: boolean } };
    };

    expect(mod.metadata.robots).toEqual({ index: false, follow: false });
  }, 60_000);

  it("covers every page in the group — nothing sits outside the layout", () => {
    const files = routeFiles(DASHBOARD);
    const pages = files.filter((file) => file.endsWith("page.tsx"));

    // Sanity: if this ever reads zero pages the assertion below is vacuous.
    expect(pages.length).toBeGreaterThanOrEqual(9);

    /**
     * The root layout exists, and every OTHER layout strengthens it.
     *
     * This used to assert there was exactly one layout in the group. That was
     * the right rule expressed as the wrong shape: the point is that no page
     * escapes the directive, and the test was reading "one layout" as a proxy
     * for it. The proxy broke the moment the student and tutor trees gained
     * layouts of their own — which they did for the ROLE REDIRECT, and which
     * both declare `robots: { index: false }` themselves precisely so a
     * nested layout cannot weaken what the root sets.
     *
     * So the assertion is now the rule itself: the root layout is present,
     * and any nested layout must also declare noindex. A nested layout that
     * stayed silent would be fine today (metadata is inherited) and would
     * become a hole the instant somebody added a `metadata` export beside it.
     */
    const layouts = files.filter((file) => file.endsWith("layout.tsx"));
    expect(layouts).toContain(path.join(DASHBOARD, "layout.tsx"));

    for (const layout of layouts) {
      const source = readFileSync(layout, "utf8");
      expect(
        /robots\s*:\s*\{[\s\S]*?index\s*:\s*false/.test(source),
        `${path.relative(DASHBOARD, layout)} does not declare noindex. Every layout in this ` +
          `group must, so no nested tree can quietly become indexable.`,
      ).toBe(true);
    }
  });

  it("has no page re-enabling indexing under it", () => {
    /**
     * The rule is "nothing turns indexing back on", not "nothing mentions
     * robots" — those are different assertions and the second one is wrong.
     *
     * A page restating `robots: { index: false, follow: false }` is *stronger*
     * than inheriting it: the Studio does exactly that, because a classroom
     * URL is the one dashboard route a tutor pastes into a chat window, and a
     * directive on the page itself survives being rendered outside this
     * layout. Flagging it as an offender failed the suite for doing the right
     * thing, so the check now looks for the actual offence.
     */
    const offenders = routeFiles(DASHBOARD)
      .filter((file) => file.endsWith("page.tsx"))
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        // `index: true` / `follow: true`, and `noindex` switched off, in any
        // spacing. Nothing else re-enables indexing from a page.
        return /\b(?:index|follow)\s*:\s*true\b/.test(source) || /noindex\s*:\s*false\b/.test(source);
      });

    expect(offenders).toEqual([]);
  });

  it("still fails if a page does turn indexing on", () => {
    // Guards the regex above. Without this, loosening the rule to the point of
    // matching nothing would look identical to a clean codebase — which is how
    // the previous version of this test passed while asserting the wrong thing.
    const hostile = ["robots: { index: true, follow: false }", "robots:{index:true}", "noindex: false"];
    for (const source of hostile) {
      expect(/\b(?:index|follow)\s*:\s*true\b/.test(source) || /noindex\s*:\s*false\b/.test(source)).toBe(true);
    }
    expect(/\b(?:index|follow)\s*:\s*true\b/.test("robots: { index: false, follow: false }")).toBe(false);
  });
});
