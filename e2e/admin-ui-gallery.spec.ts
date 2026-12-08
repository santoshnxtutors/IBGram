import { existsSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { VIEWPORTS } from "./admin-routes";

/**
 * Visual baselines for /admin/ui-gallery/ — every console component on one
 * page, so a token or primitive change that moves pixels anywhere moves them
 * here first, and the diff in the report shows exactly where.
 *
 * Named `admin-*` so the `admin` project runs it with the signed session.
 *
 * ## Baselines
 *
 * Playwright keeps one per platform (`…-admin-linux.png`), and fonts render
 * differently on Windows, so a baseline is only valid where it is compared.
 * Create them on the CI runner, once, and commit what it writes:
 *
 *   npx playwright test e2e/admin-ui-gallery.spec.ts --update-snapshots
 *
 * Until they exist the comparison is skipped, and the skip says so: there is
 * nothing to compare against, and a permanent red would hide real failures.
 *
 * ## What is excluded, and why
 *
 * Only `main` is captured: the rail and the top bar carry the signed-in staff
 * member and live counts, which differ between runs for reasons that are not
 * regressions. Relative times ("3w ago") are masked for the same reason — the
 * gallery's sample dates are fixed, but "how long ago" grows every day.
 */

test.describe("the UI gallery", () => {
  for (const viewport of VIEWPORTS) {
    test(`matches its ${viewport.name} baseline (${viewport.width}px)`, async ({ page }, testInfo) => {
      test.skip(
        !existsSync(testInfo.snapshotPath(`ui-gallery-${viewport.name}.png`)) &&
          testInfo.config.updateSnapshots !== "all",
        "No baseline committed for this platform yet.",
      );
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/admin/ui-gallery/", { waitUntil: "domcontentloaded" });
      await expect(page, "the gallery redirected away").not.toHaveURL(/\/admin\/login/);

      // Tokens and web fonts both land after domcontentloaded in dev; a
      // screenshot before either is a picture of the fallback styles.
      await page.waitForLoadState("load");
      await page.waitForFunction(
        () => getComputedStyle(document.documentElement).getPropertyValue("--ac-navy-500").trim() !== "",
        null,
        { timeout: 90_000 },
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const main = page.locator("main");
      await expect(main).toHaveScreenshot(`ui-gallery-${viewport.name}.png`, {
        animations: "disabled",
        caret: "hide",
        mask: [main.locator("time")],
        // Anti-aliasing noise, not a moved component.
        maxDiffPixelRatio: 0.01,
      });
    });
  }
});
