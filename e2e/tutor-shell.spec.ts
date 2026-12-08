import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { TUTOR_NAV, VIEWPORTS } from "./tutor-routes";

/**
 * The gate teacherplan.md §7 T0 names: "all nine routes at 360/768/1440; no
 * horizontal scroll; axe clean; every destination reachable in two taps on
 * mobile."
 *
 * Ten routes, not nine — T1 added Verification to the rail, and a sweep that
 * skips a destination the shell links to is not a sweep.
 *
 * One test per route, looping the three widths inside it, rather than a test
 * per route-and-width. `next dev` compiles a route on first request and
 * serialises those compiles, so three tests per route means paying the same
 * cold compile in three navigation budgets. Both shells are always in the DOM
 * and hidden by media query — the rail is `hidden md:flex`, the tabs are
 * `md:hidden` — so resizing is equivalent to loading at that width.
 */

/** The tags that are actual conformance failures, not best-practice advice. */
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** `trailingSlash: true` means every rendered href carries one; compare without. */
const strip = (pathname: string) => (pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname);

/**
 * Wait until the design tokens are actually applied, and why nothing here can
 * be measured before they are.
 *
 * In dev the stylesheet is injected AFTER `domcontentloaded`. Until it lands,
 * `color: var(--ac-orange-500)` is invalid-at-computed-value-time and the text
 * inherits plain black on plain white, so axe reports the brand mark as
 * passing contrast when it does not — and no media query has applied either,
 * so the desktop rail is still visible at 360px and the two-taps assertion
 * passes on links a phone cannot reach. Both are false PASSES, which is the
 * one failure mode a gate must not have: the first run of this spec caught the
 * mobile bar's contrast violation and the second, warmer run did not.
 *
 * `--ac-navy-500` is defined on `:root` in src/app/admin/_ui/tokens.css, so a
 * non-empty value is proof the token sheet is live.
 */
async function waitForTokens(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue("--ac-navy-500").trim() !== "",
    null,
    { timeout: 90_000 },
  );
}

test.describe("tutor shell", () => {
  for (const destination of TUTOR_NAV) {
    test(`${destination.href} fits 360/768/1440 and is axe clean`, async ({ page }) => {
      // A cold route costs 20-60s to compile, and this test then runs axe three
      // times on it.
      test.setTimeout(300_000);

      const response = await page.goto(destination.href, { waitUntil: "domcontentloaded", timeout: 180_000 });
      expect(response?.status(), `${destination.href} returned ${response?.status()}`).toBeLessThan(400);
      await expect(
        page,
        `${destination.href} redirected to the login page — the saved tutor session was rejected`,
      ).not.toHaveURL(/\/login/);
      await expect(
        page.locator('nav[aria-label="Tutor"]').first(),
        `${destination.href} rendered without the tutor shell`,
      ).toBeAttached({ timeout: 90_000 });
      await waitForTokens(page);

      for (const viewport of VIEWPORTS) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        const overflow = await page.evaluate(() => {
          const doc = document.documentElement;
          return doc.scrollWidth - doc.clientWidth;
        });
        /**
         * Soft, both here and for axe, so one run reports all three widths.
         * Hard assertions stopped at the first failing width, which made a
         * violation in the mobile bar look like "360px is broken, the rest
         * unknown" — the report then needs a second run to say anything about
         * 768 and 1440. The test still fails; it just fails with the whole
         * picture. 1px of rounding slack; more than that is a real sideways
         * scroll.
         */
        expect
          .soft(overflow, `${destination.href} overflows by ${overflow}px at ${viewport.width}px (${viewport.name})`)
          .toBeLessThanOrEqual(1);

        const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
        const found = violations.map(
          (violation) =>
            `${violation.id} (${violation.impact}) x${violation.nodes.length} e.g. ${JSON.stringify(violation.nodes[0]?.target)} ${(violation.nodes[0]?.html ?? "").slice(0, 120)}`,
        );
        expect
          .soft(
            found,
            `${destination.href} at ${viewport.width}px (${viewport.name}) has axe violations: ${found.join(" | ")}`,
          )
          .toEqual([]);
      }
    });
  }

  test("every destination is at most two taps away at 360px", async ({ page }) => {
    test.setTimeout(300_000);

    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/tutor/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page.locator('nav[aria-label="Tutor"]').first()).toBeAttached({ timeout: 90_000 });
    await waitForTokens(page);

    /**
     * Links in the shell's own chrome, and only those: the bottom tab bar is a
     * nav landmark, and the "More" menu is a native `<details>` in the mobile
     * bar, which is not inside one. Filtered on client rects so the desktop
     * rail — present but `display:none` at 360px — does not count as a tap,
     * and neither does a link inside a closed `<details>`.
     */
    const chromeLinks = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Tutor"] a[href], details a[href]'))
          .filter((anchor) => anchor.getClientRects().length > 0)
          .map((anchor) => new URL(anchor.href).pathname),
      );

    // One tap: visible without touching the chrome at all.
    const oneTap = (await chromeLinks()).map(strip);

    // Two taps: "More", then the link.
    const more = page.locator("details > summary").filter({ hasText: "More" });
    await expect(more, "the mobile bar has no More menu, so anything off the tab bar is unreachable").toBeVisible();
    await more.click();
    const afterMore = (await chromeLinks()).map(strip);

    const reachable = new Set([...oneTap, ...afterMore]);
    const unreachable = TUTOR_NAV.filter((item) => !reachable.has(strip(item.href))).map(
      (item) => `${item.name} (${item.href})`,
    );

    expect(
      unreachable,
      `not reachable in two taps from /tutor/ at 360px: ${unreachable.join(", ")}. Reachable: ${[...reachable].join(", ")}`,
    ).toEqual([]);
  });
});
