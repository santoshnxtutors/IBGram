import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CAPABILITIES } from "../capabilities";

/**
 * Every admin page enforces a capability, not just a login.
 *
 * `api-gates.test.ts` has held this line for the API routes since Phase 1A, and
 * the API surface is clean because of it. The page surface had no equivalent
 * and had drifted badly: an audit found 51 of 70 pages enforcing nothing beyond
 * "is signed in", including `/admin/payments`, `/admin/users` and seven pages
 * rendering raw phone numbers and email addresses as `tel:` and `mailto:`
 * links — the exact data the gated people pages mask behind a logged, reason-
 * gated reveal.
 *
 * Why a login is not a gate here:
 *
 *   1. `AdminShell` calls `requireAdminSession()`, which authenticates and
 *      redirects. It reads no capability at all, so it cannot tell an owner
 *      from a viewer.
 *   2. `AdminShell` is a CHILD of the JSX a page returns, so by the time it
 *      renders — or redirects — every query on the page has already run.
 *   3. There is no `middleware.ts` and `layout.tsx` is cosmetic, so nothing
 *      upstream of the page is checking either.
 *
 * Which means the rail hiding a link was the only thing standing between an
 * under-privileged staff member and the page, and hiding is a courtesy.
 *
 * Structural, like its API sibling: it reads the source rather than rendering,
 * because what is being asserted is "the call is present and names a real
 * capability", and that is exactly what the source shows.
 */

const ADMIN_ROOT = path.join(process.cwd(), "src/app/admin");

/**
 * Pages that are allowed to carry no capability, each for a stated reason.
 *
 * This list is the point of the test: adding to it is a deliberate, reviewable
 * act, and anything not on it must gate. A reason that is not one of these is
 * not a reason — "it only shows a list" is how /admin/payments ended up open.
 */
const EXEMPT: Record<string, string> = {
  "login/page.tsx": "The sign-in form. Public by design; uses the inverse guard (a live staff context redirects to the dashboard).",
  "page.tsx": "Three lines of redirect to dashboard or login. Renders no data.",
  "seo-generator/page.tsx": "A bare redirect to /admin/generator. Renders no data.",
  "users/page.tsx": "A bare redirect to /admin/people (the JSON admin store is retired). Renders no data.",
  "assets/page.tsx": "A bare redirect to /admin/media (one media library). Renders no data.",
  "dashboard/page.tsx":
    "Everyone's home page, so gating it would lock a viewer out of the console entirely. " +
    "Its money sections are gated individually on money.view instead — see the showMoney prop.",
  "ui-gallery/page.tsx": "A static design gallery. No queries, no data, not in nav.ts.",
  "[...missing]/page.tsx":
    "Catches /admin URLs no route claims and calls notFound(), so a missing route and a refused one render the same admin 404. Renders no data.",
  "people/set-password/page.tsx":
    "Where an emailed console sign-in link lands, for someone not signed in yet. Renders no data; " +
    "the single-use token is the gate, checked by setStaffPasswordAction.",
};

function pageFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...pageFiles(full, prefix ? `${prefix}/${entry}` : entry));
      continue;
    }
    if (entry === "page.tsx") out.push(prefix ? `${prefix}/${entry}` : entry);
  }
  return out;
}

const PAGES = pageFiles(ADMIN_ROOT);
const CAPABILITY_SET = new Set<string>(CAPABILITIES);

/** The capability each gated page names, or null when it has no gate. */
function gateOf(relative: string): string | null {
  const source = readFileSync(path.join(ADMIN_ROOT, relative), "utf8");
  const match = /requireCapability\(\s*["']([a-z.]+)["']/.exec(source);
  return match ? match[1]! : null;
}

describe("every admin page is gated on a capability", () => {
  it("finds the pages at all, so a broken walk cannot pass vacuously", () => {
    expect(PAGES.length).toBeGreaterThan(50);
    expect(PAGES).toContain("leads/page.tsx");
  });

  it("leaves no page enforcing only a login", () => {
    const ungated = PAGES.filter((page) => !Object.hasOwn(EXEMPT, page) && gateOf(page) === null);

    expect(
      ungated,
      "These pages render admin data to any signed-in staff member. Add " +
        "requireCapability(...) as the first statement of the default export, or " +
        "add the page to EXEMPT above with the reason it needs none.",
    ).toEqual([]);
  });

  it("names a capability that actually exists", () => {
    const unknown: string[] = [];
    for (const page of PAGES) {
      const capability = gateOf(page);
      if (capability && !CAPABILITY_SET.has(capability)) unknown.push(`${page} -> ${capability}`);
    }
    // A typo'd capability is worse than none: `requireCapability("money.read")`
    // reads as gated, and denies everybody including the owner, so it surfaces
    // as "the page 404s" rather than as a missing gate.
    expect(unknown).toEqual([]);
  });

  it("keeps the exempt list honest", () => {
    // An exemption for a page that no longer exists is stale, and a stale
    // exemption is how a new page quietly inherits somebody else's reason.
    const stale = Object.keys(EXEMPT).filter((page) => !PAGES.includes(page));
    expect(stale, "EXEMPT names pages that do not exist").toEqual([]);

    for (const [page, reason] of Object.entries(EXEMPT)) {
      expect(reason.length, `${page} needs a real reason, not a placeholder`).toBeGreaterThan(30);
    }
  });

  /**
   * The nav is allowed to hide more than the route enforces — a page may gate
   * on something the rail does not bother to filter by. The reverse is the bug:
   * a rail entry declaring `money.view` while the route enforces nothing told
   * every reader the page was protected when it was not. That is exactly how
   * /admin/payments, /admin/users and /admin/settings shipped open.
   */
  it("enforces at least what the rail claims", async () => {
    const { NAV_ITEMS } = await import("../../_ui/nav");
    const mismatches: string[] = [];

    for (const item of NAV_ITEMS) {
      if (!item.capability) continue;
      const relative = `${item.href.replace("/admin/", "")}/page.tsx`;
      if (!PAGES.includes(relative)) continue;
      if (Object.hasOwn(EXEMPT, relative)) continue;
      if (gateOf(relative) === null) {
        mismatches.push(`${item.href} claims ${item.capability} in nav.ts but enforces nothing`);
      }
    }

    expect(mismatches).toEqual([]);
  });

  /**
   * ...and the other direction, which used to pass vacuously.
   *
   * A route enforcing something the rail does not declare leaks nothing — the
   * route refuses either way. What it does is offer a viewer a sidebar full of
   * links that answer 404 when clicked. After the gates went in, 25 of them
   * were in that state at once, which is a console lying to its own operator
   * about what their account can do.
   *
   * The two assertions together make nav.ts and the routes one fact rather
   * than two that happen to agree today.
   */
  it("declares in the rail everything the route enforces", async () => {
    const { NAV_ITEMS } = await import("../../_ui/nav");
    const undeclared: string[] = [];
    const disagreements: string[] = [];

    for (const item of NAV_ITEMS) {
      const relative = `${item.href.replace("/admin/", "")}/page.tsx`;
      if (!PAGES.includes(relative)) continue;
      const enforced = gateOf(relative);
      if (!enforced) continue;

      if (!item.capability) {
        undeclared.push(`${item.href} enforces ${enforced} but nav.ts declares nothing`);
      } else if (item.capability !== enforced) {
        disagreements.push(
          `${item.href}: nav.ts says ${item.capability}, the route enforces ${enforced}`,
        );
      }
    }

    expect(undeclared).toEqual([]);
    // A rail declaring a DIFFERENT capability is worse than declaring none: it
    // hides the link from somebody the route would have let in.
    expect(disagreements).toEqual([]);
  });
});
