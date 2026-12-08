import { expect, test } from "@playwright/test";

/**
 * The platform console.
 *
 * `docs/adminplan.md` Phase 10 names this spec:
 *
 * > `e2e/platform.spec.ts` — the log viewer tails live output and the search
 * > filters it.
 *
 * Named `admin-platform` so it matches the `admin` project's `testMatch`.
 *
 * ## What cannot be verified here, and why
 *
 * "Tails **live** output" needs the VPS agent running on the production box
 * with its shared secret — software that is installed on the server, not
 * deployed from this checkout, and that this machine cannot reach. §10
 * decision 7 deliberately keeps it to "one box, two processes", so there is no
 * local equivalent to point at.
 *
 * So this asserts the half that is true without the agent: the console is
 * gated, renders, and **degrades to "agent not reachable" rather than
 * erroring** — which is the behaviour that matters most, because the agent
 * being down is exactly when somebody opens this page.
 */

test.describe("the platform console", () => {
  test("renders, gated, without the agent", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const response = await page.goto("/admin/platform/", { waitUntil: "domcontentloaded" });

    expect(response?.status(), `returned ${response?.status()}`).toBeLessThan(400);
    await expect(page).not.toHaveURL(/\/admin\/login/);
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeAttached();
    expect(errors, `threw: ${errors.join(" | ")}`).toEqual([]);
  });

  test("says the agent is unreachable rather than failing", async ({ page }) => {
    /**
     * The agent being down is precisely when somebody opens this page. A
     * console that 500s in that moment is a console that is never there when
     * it is needed — so an unreachable agent must read as a stated condition,
     * not as a crash or a blank.
     */
    await page.goto("/admin/platform/", { waitUntil: "domcontentloaded" });

    const body = (await page.locator("body").innerText()).toLowerCase();
    expect(body.length, "the platform console rendered nothing at all").toBeGreaterThan(80);

    const stated =
      body.includes("agent") ||
      body.includes("unreachable") ||
      body.includes("not configured") ||
      body.includes("unavailable") ||
      body.includes("connection");

    expect(stated, "the console neither shows platform data nor explains its absence").toBe(true);
  });

  test("fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/admin/platform/", { waitUntil: "domcontentloaded" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `overflows by ${overflow}px at 360px`).toBeLessThanOrEqual(1);
  });
});

/**
 * The app log viewer (/admin/logs/app/) reads pm2's files from the app's own
 * disk. Locally there is no pm2, so the honest page is the sentence that says
 * so; on the box it is the tail. Either way the filters are a GET form, so a
 * search must land in the URL.
 */
test.describe("the app log viewer", () => {
  test("tails the log or says why it cannot, and the search filters the view", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const response = await page.goto("/admin/logs/app/", { waitUntil: "domcontentloaded" });
    expect(response?.status(), `returned ${response?.status()}`).toBeLessThan(400);
    await expect(page.getByRole("heading", { name: "App logs" })).toBeVisible();

    const body = (await page.locator("body").innerText()).toLowerCase();
    expect(body.includes("cannot be read here") || body.includes("entries read")).toBe(true);

    const form = page.locator('form[aria-label="Filter the log"]');
    await form.locator('input[name="q"]').fill("error");
    await form.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/[?&]q=error/);
    expect(errors, `threw: ${errors.join(" | ")}`).toEqual([]);
  });

  test("fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/admin/logs/app/", { waitUntil: "domcontentloaded" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `overflows by ${overflow}px at 360px`).toBeLessThanOrEqual(1);
  });
});
