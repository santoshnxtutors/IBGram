import { expect, test, type Page } from "@playwright/test";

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
 * So most of this asserts the half that is true with or without credentials —
 * the boards exist, are gated, render, and **say so when the API is
 * unreachable rather than showing an empty table that reads as "no traffic"**.
 * That last one is the defect worth catching: a zero-row board and a broken
 * credential look identical, and only one of them means your traffic died.
 *
 * ## Real rows
 *
 * "Real rows for a known date range" runs wherever the server HAS a Search
 * Console credential (a developer machine with the key, or production): the
 * 7-day day-by-day board must hold one row per day, in order, inside the window
 * the page names, and a page row must open that page's own queries. There is
 * no fake Google here — the API is called from the Next server, where a
 * browser-side route mock cannot reach, and a fixture mode in the product
 * would be a second code path the boards do not really use. Where there is no
 * credential those two tests SKIP and say so; they never pass on an empty
 * board. CI has none until the owner adds one (afterdeploytask.md §18b).
 */

const BOARDS = [
  "/admin/seo/performance/",
  // The day-by-day trend and one page's queries: both views of the same board.
  "/admin/seo/performance/?range=7&dim=date",
  "/admin/seo/performance/?dim=query&page=https%3A%2F%2Fwww.ibgram.com%2Fuae%2F",
  // Year-over-year, and a custom window that runs past the last settled day
  // and so has to be pulled in (with a note) rather than refused.
  "/admin/seo/performance/?range=28&compare=year",
  "/admin/seo/performance/?from=2026-10-01&to=2099-01-01",
  "/admin/seo/problem-pages/",
  "/admin/seo/problem-pages/?range=28&sort=-position",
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

/**
 * Skip when, and only when, the server has no Search Console credential.
 *
 * Any other failure with a credential in place — a key Google refuses, a
 * revoked grant, an outage — fails the test: that is the board being broken,
 * not the environment being unconfigured.
 */
async function skipWithoutCredential(page: Page, what = "Search performance"): Promise<void> {
  const failure = page.locator("[data-gsc-reason]").filter({ hasText: `${what} could not be loaded` });
  if ((await failure.count()) === 0) return;
  const reason = await failure.first().getAttribute("data-gsc-reason");
  test.skip(
    reason === "no-credentials",
    "This server has no Search Console credential, so there are no real rows to check. Production is checked by afterdeploytask.md §18b.",
  );
  expect(reason, `Search Console failed with a credential configured: ${await failure.first().innerText()}`).toBeNull();
}

test.describe("real Search Console rows", () => {
  test("the 7-day trend has one row per day, in date order, inside one week", async ({ page }) => {
    await page.goto("/admin/seo/performance/?range=7&dim=date", { waitUntil: "domcontentloaded" });
    await skipWithoutCredential(page);

    const days = await page
      .locator("table tbody tr time")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime") ?? ""));

    // A site with traffic has impressions most days; a day with none has no row.
    expect(days.length, "the daily board is empty with a working credential").toBeGreaterThan(0);
    expect(days.length).toBeLessThanOrEqual(7);
    expect(new Set(days).size, "a day appears twice").toBe(days.length);
    expect(days, "days are not in date order").toEqual([...days].sort());
    const span = (Date.parse(days[days.length - 1]!) - Date.parse(days[0]!)) / 86_400_000;
    expect(span, `the rows span ${span} days, more than the window`).toBeLessThanOrEqual(6);
  });

  test("a page row opens that page's own queries", async ({ page }) => {
    await page.goto("/admin/seo/performance/?range=28&dim=page", { waitUntil: "domcontentloaded" });
    await skipWithoutCredential(page);

    const first = page.locator("table tbody tr a.ac-ledger-row-link").first();
    await expect(first, "a page board with real rows has no row to open").toBeVisible();
    await first.click();

    await expect(page).toHaveURL(/[?&]dim=query(&|$)/);
    await expect(page).toHaveURL(/[?&]page=https?%3A%2F%2F/);
    await expect(page.getByText("the exact URL, host included")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to every page" })).toBeVisible();
  });

  test("a custom window shows the dates it was given", async ({ page }) => {
    // Inside the data on any day: ends well before the 3-day lag, starts well
    // inside the 16-month history.
    const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    const from = day(40);
    const to = day(20);
    await page.goto(`/admin/seo/performance/?from=${from}&to=${to}&dim=date`, { waitUntil: "domcontentloaded" });
    await skipWithoutCredential(page);

    await expect(page.locator('input[name="from"]')).toHaveValue(from);
    await expect(page.locator('input[name="to"]')).toHaveValue(to);
    const days = await page
      .locator("table tbody tr time")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime") ?? ""));
    expect(days.length, "the custom window is empty with a working credential").toBeGreaterThan(0);
    for (const value of days) expect(value >= from && value <= to, `${value} is outside ${from}..${to}`).toBe(true);
  });

  test("problem pages lists pages ranked 20+, each with an inspect link", async ({ page }) => {
    await page.goto("/admin/seo/problem-pages/", { waitUntil: "domcontentloaded" });
    await skipWithoutCredential(page, "Problem pages");

    const rows = page.locator("table").first().locator("tbody tr");
    expect(await rows.count(), "the problem-pages board is empty with a working credential").toBeGreaterThan(0);
    await expect(rows.first().getByRole("link", { name: "Inspect" })).toHaveAttribute(
      "href",
      /\/admin\/seo\/inspect\/\?url=https?%3A%2F%2F/,
    );
    await expect(page.getByRole("heading", { name: "Impressions by content set" })).toBeVisible();
  });
});
