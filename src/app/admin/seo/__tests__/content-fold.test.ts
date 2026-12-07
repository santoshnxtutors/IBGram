import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_ITEMS, activeGroupId, breadcrumbsFor, isNavItemActive } from "../../_ui/nav";

/**
 * The Phase 9 content/SEO fold, enforced.
 *
 * `docs/phase9-content-checklist.md` is the human record of which surface went
 * where. This is the part a human cannot be trusted to re-check: that nothing
 * under `/admin/seo` is unreachable.
 *
 * It exists because of a specific trade this lane made. `/admin/seo` is both a
 * report AND the parent of a dozen sub-reports, so its nav item carries
 * `exact` — otherwise it claims every child and two rail items highlight at
 * once. The cost is that a child route added later with no nav entry has NO
 * claimant: no rail highlight, and `breadcrumbsFor` degrades to "Admin". That
 * is a quiet failure on a page that otherwise renders perfectly, which is
 * exactly the kind the next reorganisation loses a capability to.
 *
 * Structural, like `page-gates.test.ts`: it reads the filesystem rather than
 * rendering, because the assertion is "this route exists and nothing points at
 * it", and that is what the filesystem shows.
 */

const SEO_ROOT = path.join(process.cwd(), "src/app/admin/seo");

/** Every `/admin/seo/...` route with a page.tsx, as a pathname. */
function seoRoutes(dir = SEO_ROOT, prefix = "/admin/seo"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...seoRoutes(full, `${prefix}/${entry}`));
      continue;
    }
    if (entry === "page.tsx") out.push(prefix);
  }
  return out;
}

const ROUTES = seoRoutes();

describe("every SEO surface is reachable from the rail", () => {
  it("finds the routes at all, so a broken walk cannot pass vacuously", () => {
    expect(ROUTES.length).toBeGreaterThan(5);
    expect(ROUTES).toContain("/admin/seo");
    expect(ROUTES).toContain("/admin/seo/keyword-clusters");
    expect(ROUTES).toContain("/admin/seo/anchor-text");
  });

  it("gives every route its own nav item", () => {
    const hrefs = new Set(NAV_ITEMS.map((item) => item.href));
    const orphans = ROUTES.filter((route) => !hrefs.has(route));

    expect(
      orphans,
      "These SEO routes render but nothing in nav.ts points at them. Because /admin/seo " +
        "is `exact`, they also have no rail highlight and no breadcrumb. Add each to the " +
        "Growth group in src/app/admin/_ui/nav.ts and to e2e/admin-routes.ts.",
    ).toEqual([]);
  });

  it("lights exactly one rail item per route, parent included", () => {
    for (const route of ROUTES) {
      const claimants = NAV_ITEMS.filter((item) => isNavItemActive(item, route)).map((item) => item.label);
      expect(claimants, `${route} is claimed by ${claimants.length} nav items`).toHaveLength(1);
    }
  });

  it("puts every route in the Growth group, which is where the fold said they go", () => {
    for (const route of ROUTES) {
      expect(activeGroupId(route), route).toBe("growth");
    }
  });

  it("builds a real breadcrumb for each, never the 'Admin' fallback", () => {
    for (const route of ROUTES) {
      const crumbs = breadcrumbsFor(route);
      expect(crumbs[0]?.label, route).toBe("Growth");
      expect(crumbs.length, `${route} fell back to the unknown-route breadcrumb`).toBeGreaterThan(1);
    }
  });
});

describe("the duplicate generator entry point still resolves", () => {
  /**
   * `/admin/seo-generator` and `/admin/generator` both existed. The former is
   * now a bare `redirect()` — kept rather than deleted, because an operator
   * with a bookmark must get the page, not a 404.
   *
   * The alias has to stay on the SURVIVING item's `match`, or the rail shows
   * nothing while the redirect is in flight. And it must not be claimed by the
   * SEO parent: `/admin/seo-generator` is not a child of `/admin/seo`, which
   * only holds because `isNavItemActive` compares against `${candidate}/`.
   */
  it("routes the legacy path to the surviving item and nothing else", () => {
    const claimants = NAV_ITEMS.filter((item) => isNavItemActive(item, "/admin/seo-generator"));
    expect(claimants.map((item) => item.href)).toEqual(["/admin/generator"]);
  });

  it("does not let the SEO parent swallow the hyphenated sibling", () => {
    const seo = NAV_ITEMS.find((item) => item.href === "/admin/seo");
    expect(seo, "the /admin/seo item went missing").toBeTruthy();
    expect(isNavItemActive(seo!, "/admin/seo-generator")).toBe(false);
  });
});
