/**
 * studentplan.md S0: "`noindex` enforced on every dashboard route, with a
 * test."
 *
 * ## Why this is a source scan and not a fetch
 *
 * The honest test is to request every route and read the header — and that is
 * `e2e/student-noindex.spec.ts`, which does exactly that against a running
 * build. But that spec only runs when somebody runs Playwright, and the way
 * this breaks is not a bad header: it is somebody adding
 * `export const metadata` to a student page for a nicer browser tab title and
 * silently REPLACING the layout's robots directive, because page metadata
 * overrides layout metadata in Next's App Router rather than merging with it.
 *
 * That is a one-line change in a file that has nothing to do with SEO, and it
 * publishes a student's dashboard to Google. This runs on every `vitest`, in
 * under a second, and fails on the line that did it.
 *
 * ## What is actually at stake
 *
 * An indexed dashboard route is not merely untidy. These pages render a real
 * person's classes, their tutor's name, their invoices and their phone
 * number. They are behind a session gate, so a crawler gets the login page —
 * but the URL itself is then public, and the SEO work on this site has spent
 * two years teaching Google that ibgram.com is worth crawling deeply.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DASHBOARD = path.join(__dirname, "..", "..", "..", "app", "(dashboard)");

/** Every `page.tsx` / `layout.tsx` under the (dashboard) route group. */
function routeFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      routeFiles(full, found);
    } else if (entry.name === "page.tsx" || entry.name === "layout.tsx") {
      found.push(full);
    }
  }
  return found;
}

const FILES = routeFiles(DASHBOARD).map((file) => ({
  /**
   * Repo-relative, so a failure message is something you can click.
   *
   * Four levels up, not three: this file is at
   * `src/components/student/__tests__/`, so `../../..` is `src` and the names
   * would come out as `app/(dashboard)/…`, matching nothing.
   */
  name: path.relative(path.join(__dirname, "..", "..", "..", ".."), file).replace(/\\/g, "/"),
  code: readFileSync(file, "utf8"),
}));

/** Comments stripped, so this file's own prose cannot trip its own rules. */
const body = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the dashboard is never indexable", () => {
  it("finds the route files at all", () => {
    // A path typo would make every assertion below pass over an empty list,
    // which is the quietest way for a test like this to stop testing.
    expect(FILES.length, "no (dashboard) routes were found — has the path moved?").toBeGreaterThan(5);
    expect(statSync(DASHBOARD).isDirectory()).toBe(true);
  });

  it("declares robots index:false on the route group layout", () => {
    const layout = FILES.find((file) => file.name === "src/app/(dashboard)/layout.tsx");
    expect(layout, "the (dashboard) layout is missing").toBeDefined();
    expect(layout!.code).toMatch(/robots\s*:\s*\{[\s\S]*?index\s*:\s*false/);
  });

  it("declares it again on the student tree", () => {
    /**
     * Belt and braces, deliberately.
     *
     * The student layout exists for the role redirect, and once a layout
     * exists it is the thing a future route group would inherit from. Setting
     * it here means a student route moved out of `(dashboard)` keeps its
     * directive instead of quietly losing it in the move.
     */
    const layout = FILES.find((file) => file.name === "src/app/(dashboard)/student/layout.tsx");
    expect(layout, "the student layout is missing").toBeDefined();
    expect(layout!.code).toMatch(/robots\s*:\s*\{[\s\S]*?index\s*:\s*false/);
  });

  it("has no route that re-enables indexing", () => {
    /**
     * The actual failure mode. In the App Router a page's `metadata` REPLACES
     * the layout's for the keys it sets — it does not merge — so one page
     * declaring `robots: { index: true }`, or a bare `index: true` inside any
     * robots object, undoes the gate for that route only. Nothing else in the
     * build says a word about it.
     */
    for (const file of FILES) {
      const code = body(file.code);
      expect(
        /robots\s*:\s*\{[\s\S]*?index\s*:\s*true/.test(code),
        `${file.name} re-enables indexing. Dashboard routes render a real person's data — ` +
          `the tutor's PUBLIC page is the indexable one, not this.`,
      ).toBe(false);
    }
  });

  it("has no dashboard route emitting an indexable canonical to itself", () => {
    /**
     * The subtler sibling of the rule above.
     *
     * `noindex` plus a self-canonical is contradictory, and Google resolves
     * contradictions by picking — not always in your favour. A dashboard route
     * has no business declaring a canonical at all.
     */
    for (const file of FILES) {
      const code = body(file.code);
      expect(
        /alternates\s*:\s*\{[\s\S]*?canonical/.test(code),
        `${file.name} sets a canonical. A noindex route must not also claim a canonical URL.`,
      ).toBe(false);
    }
  });
});
