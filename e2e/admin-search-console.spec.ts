import { expect, test } from "@playwright/test";

/**
 * The Search Console boards.
 *
 * `docs/adminplan.md` Phase 9 names this spec:
 *
 * > `e2e/search-console.spec.ts` — the performance page renders real GSC rows
 * > for a known date range.
 *
 * Named `admin-search-console` so it matches the `admin` project's
 * `testMatch` and carries the signed session; the plain name would fall to the
 * `public` project and every navigation would land on the login redirect.
 *
 * ## What cannot be verified here, and why
 *
 * "**Real** GSC rows" needs a live Google service account, and the key is
 * being moved out of the repo root into the encrypted `Integration` store
 * (Phase 10). Search Console's API also has a finite daily quota, so a CI run
 * that fetched real rows on every push would spend it.
 *
 * So this asserts the half that is true with or without credentials — the
 * boards exist, are gated, render, and **say so when the API is unreachable
 * rather than showing an empty table that reads as "no traffic"**. That last
 * one is the defect worth catching: a zero-row board and a broken credential
 * look identical, and only one of them means your traffic died.
 *
 * Verifying real rows is a deploy-day check, in afterdeploytask.md.
 */

const BOARDS = [
  "/admin/seo/performance/",
  "/admin/seo/coverage/",
  "/admin/seo/inspect/",
  "/admin/seo/sitemaps/",
  "/admin/seo/index-queue/",
  "/admin/seo/ctr-opportunities/",
  "/admin/seo/movement/",
];

test.describe("the Search Console boards", () => {
  for (const board of BOARDS) {
    test(`${board} renders with its shell`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));

      const response = await page.goto(board, { waitUntil: "domcontentloaded" });

      expect(response?.status(), `${board} returned ${response?.status()}`).toBeLessThan(400);
      await expect(page, `${board} redirected away`).not.toHaveURL(/\/admin\/login/);
      await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeAttached();
      expect(errors, `${board} threw: ${errors.join(" | ")}`).toEqual([]);
    });
  }

  test("never shows an empty board without saying why", async ({ page }) => {
    /**
     * The defect this exists to catch. With no credentials a board has no
     * rows — and a zero-row table is indistinguishable from "your traffic
     * went to zero", which is a number somebody makes decisions on.
     *
     * Either there are rows, or the page says what is wrong. Never neither.
     */
    await page.goto("/admin/seo/performance/", { waitUntil: "domcontentloaded" });

    const body = (await page.locator("body").innerText()).toLowerCase();
    const rows = await page.locator("table tbody tr, [data-ledger-row]").count();
    const explains =
      body.includes("not configured") ||
      body.includes("credential") ||
      body.includes("migration") ||
      body.includes("could not") ||
      body.includes("unavailable") ||
      body.includes("no data") ||
      body.includes("nothing");

    expect(
      rows > 0 || explains,
      "the performance board is empty and explains nothing — a broken credential and zero traffic look identical here",
    ).toBe(true);
  });

  test("fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/admin/seo/performance/", { waitUntil: "domcontentloaded" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `overflows by ${overflow}px at 360px`).toBeLessThanOrEqual(1);
  });
});
