import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { ADMIN_ROUTES, VIEWPORTS } from "./admin-routes";

/**
 * Conformance failures only, not best-practice advice — at WCAG 2.2 AA, the
 * level docs/adminplan.md commits the console to ("verified in CI, not by eye").
 */
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * axe, once the design tokens are applied.
 *
 * In dev the stylesheet is injected AFTER `domcontentloaded`, and until it
 * lands every `var(--ac-…)` colour is invalid, so text renders black on white
 * and axe passes contrast it should fail. `--ac-navy-500` is on `:root` in
 * src/app/admin/_ui/tokens.css; a value there proves the sheet is live.
 * (e2e/tutor-shell.spec.ts found this the hard way: its warmer second run
 * stopped reporting a real violation.)
 */
async function axeViolations(page: Page): Promise<string[]> {
  await page.waitForLoadState("load");
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue("--ac-navy-500").trim() !== "",
    null,
    { timeout: 90_000 },
  );
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  // The rule, the impact and a selector: enough to fix it from the report
  // without reopening the browser.
  return violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}) x${violation.nodes.length} e.g. ${JSON.stringify(violation.nodes[0]?.target)} ${(violation.nodes[0]?.html ?? "").slice(0, 120)}`,
  );
}

/**
 * The gate Phase 0 was supposed to ship: every admin route renders, carries its
 * shell, has no console error, and never scrolls sideways on a phone.
 *
 * This is the check that would have caught the white-on-white regression — lint,
 * typecheck and build all passed while it was live.
 */

test.describe("admin renders", () => {
  for (const route of ADMIN_ROUTES) {
    test(`${route} renders with its shell and no console errors`, async ({ page }) => {
      const consoleErrors: string[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = message.text();
        // React DevTools nag and favicon noise are not defects.
        if (/DevTools|favicon|Download the React/i.test(text)) return;
        consoleErrors.push(text);
      });

      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      const response = await page.goto(route, { waitUntil: "domcontentloaded" });

      expect(response?.status(), `${route} returned ${response?.status()}`).toBeLessThan(400);
      // A redirect to login means the signed session was rejected.
      await expect(page, `${route} redirected away`).not.toHaveURL(/\/admin\/login/);

      // The shell must be present — a route that renders bare content is broken.
      await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeAttached();
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

      expect(pageErrors, `${route} threw: ${pageErrors.join(" | ")}`).toEqual([]);
      expect(consoleErrors, `${route} logged: ${consoleErrors.join(" | ")}`).toEqual([]);
    });
  }
});

test.describe("axe", () => {
  for (const route of ADMIN_ROUTES) {
    test(`${route} has no WCAG 2.2 AA violations`, async ({ page }) => {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await expect(page, `${route} redirected away`).not.toHaveURL(/\/admin\/login/);

      const found = await axeViolations(page);
      expect(found, `${route} has axe violations: ${found.join(" | ")}`).toEqual([]);
    });
  }

  // The routes above run at the desktop default, where the phone shell — the
  // bottom bar and the sheet it opens — is hidden by media query, so axe never
  // sees it. The shell is the same on every route; one page covers it.
  test("the phone shell has no WCAG 2.2 AA violations", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/admin/dashboard/", { waitUntil: "domcontentloaded" });

    const found = await axeViolations(page);
    expect(found, `the 360px shell has axe violations: ${found.join(" | ")}`).toEqual([]);
  });
});

test.describe("no horizontal scroll", () => {
  for (const viewport of VIEWPORTS) {
    for (const route of ADMIN_ROUTES) {
      test(`${route} fits ${viewport.name} (${viewport.width}px)`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto(route, { waitUntil: "domcontentloaded" });

        const overflow = await page.evaluate(() => {
          const doc = document.documentElement;
          return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
        });

        // A 1px rounding slack; anything more is a real overflow.
        expect(
          overflow.scrollWidth - overflow.clientWidth,
          `${route} overflows by ${overflow.scrollWidth - overflow.clientWidth}px at ${viewport.width}px`,
        ).toBeLessThanOrEqual(1);
      });
    }
  }
});

test.describe("text is visible", () => {
  /**
   * The light-theme migration put white text on white backgrounds. This walks
   * the rendered page and compares each text node's computed colour against its
   * nearest painted background — the thing a static class scan cannot do.
   */
  for (const route of ["/admin/dashboard/", "/admin/tutors/", "/admin/payments/", "/admin/ui-gallery/"]) {
    test(`${route} has no invisible text`, async ({ page }) => {
      await page.goto(route, { waitUntil: "domcontentloaded" });

      const invisible = await page.evaluate(() => {
        function parse(colour: string): [number, number, number, number] | null {
          const match = colour.match(/rgba?\(([^)]+)\)/);
          if (!match) return null;
          const parts = match[1]!.split(",").map((value) => Number.parseFloat(value.trim()));
          return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
        }

        function luminance([r, g, b]: [number, number, number, number]): number {
          const channel = (value: number) => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        }

        function backgroundOf(element: Element): [number, number, number, number] {
          let node: Element | null = element;
          while (node) {
            const colour = parse(getComputedStyle(node).backgroundColor);
            if (colour && colour[3] > 0.1) return colour;
            node = node.parentElement;
          }
          return [255, 255, 255, 1];
        }

        const problems: string[] = [];
        const elements = document.querySelectorAll<HTMLElement>("body *");

        for (const element of elements) {
          const text = Array.from(element.childNodes)
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent?.trim() ?? "")
            .join("");
          if (!text) continue;

          const style = getComputedStyle(element);
          if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) < 0.1) continue;
          const rect = element.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;

          const foreground = parse(style.color);
          if (!foreground || foreground[3] < 0.1) continue;

          const background = backgroundOf(element);
          const a = luminance(foreground);
          const b = luminance(background);
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

          // 2:1 is far below AA — this only catches text that is genuinely
          // invisible, not merely low-contrast, so it has no false positives.
          if (ratio < 2) {
            problems.push(`"${text.slice(0, 40)}" ${style.color} on rgb(${background.slice(0, 3).join(",")})`);
          }
        }
        return problems;
      });

      expect(invisible, `invisible text: ${invisible.join(" | ")}`).toEqual([]);
    });
  }
});
