import { expect, test } from "@playwright/test";

import { gotoAdmin, openCommandPalette } from "./helpers";

/** The shell contract: you can always tell where you are and reach anywhere. */

test.describe("rail", () => {
  test("marks the current destination, and only that one", async ({ page }) => {
    await gotoAdmin(page, "/admin/tutors/");

    const current = page.locator('nav[aria-label="Admin sections"] a[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("Tutors");
  });

  test("does not light a sibling that shares a prefix", async ({ page }) => {
    // /admin/tutor-signups must not light /admin/tutors.
    await gotoAdmin(page, "/admin/tutor-signups/");
    const current = page.locator('nav[aria-label="Admin sections"] a[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("Tutor signups");
  });

  test("keeps the destination marked on a child route", async ({ page }) => {
    await gotoAdmin(page, "/admin/pages/new/");
    await expect(page.locator('nav[aria-label="Admin sections"] a[aria-current="page"]')).toHaveText("Pages");
  });
});

test.describe("breadcrumbs", () => {
  test("derive from the route instead of a hardcoded label", async ({ page }) => {
    await gotoAdmin(page, "/admin/tutors/");
    const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(crumbs).toContainText("People");
    await expect(crumbs).toContainText("Tutors");
    // The old shell printed this on every page.
    await expect(crumbs).not.toContainText("Operations");
  });
});

test.describe("command palette", () => {
  test("opens with the keyboard, filters, and navigates", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");

    const dialog = await openCommandPalette(page);
    await page.keyboard.type("payments");

    const options = dialog.getByRole("option");
    await expect(options.first()).toContainText("Payments");

    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/payments/);
  });

  test("closes on Escape without navigating", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");
    const dialog = await openCommandPalette(page);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/admin\/dashboard/);
  });

  test("says so when nothing matches rather than showing everything", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");
    const dialog = await openCommandPalette(page);

    await page.keyboard.type("qqqzzzxxx");
    await expect(dialog.getByRole("option")).toHaveCount(0);
    await expect(dialog).toContainText("Nothing matches");
  });

  test("renders on an opaque surface, not see-through", async ({ page }) => {
    // The palette portals to document.body, outside .admin-ui — when the tokens
    // were scoped to the shell it resolved to transparent.
    await gotoAdmin(page, "/admin/dashboard/");
    const dialog = await openCommandPalette(page);

    const panel = dialog.locator("> div").first();
    const background = await panel.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(background).not.toBe("rgba(0, 0, 0, 0)");
    expect(background).not.toBe("transparent");

    // And it must actually hide what is behind it.
    const alpha = Number(background.match(/rgba?\(([^)]+)\)/)?.[1]?.split(",")[3] ?? 1);
    expect(alpha).toBeGreaterThan(0.95);
  });

  test("moves the highlight with the arrow keys", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");
    const dialog = await openCommandPalette(page);
    await page.keyboard.type("tutor");

    const options = dialog.getByRole("option");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(options.first()).toHaveAttribute("aria-selected", "false");
  });
});

test.describe("mobile navigation", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("opens the rail in a sheet and closes it", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");

    const open = page.getByRole("button", { name: "Open admin menu" });
    await expect(open).toBeVisible();
    await open.click();

    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
    await page.getByRole("button", { name: "Close admin menu" }).click();
    await expect(page.getByRole("button", { name: "Open admin menu" })).toBeVisible();
  });
});

test.describe("density", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("persists the chosen row height across a reload", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");

    await page.getByRole("button", { name: "Compact" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-ac-density", "compact");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-ac-density", "compact");
  });

  test("changes the rendered row height, not just the attribute", async ({ page }) => {
    await gotoAdmin(page, "/admin/ui-gallery/");

    const readPadding = () =>
      page.evaluate(() => {
        const cell = document.querySelector(".ac-ledger tbody td");
        return cell ? Number.parseFloat(getComputedStyle(cell).paddingTop) : null;
      });

    await page.getByRole("button", { name: "Comfortable" }).click();
    const comfortable = await readPadding();

    await page.getByRole("button", { name: "Compact" }).click();
    const compact = await readPadding();

    expect(comfortable).not.toBeNull();
    expect(compact!).toBeLessThan(comfortable!);
  });
});

test.describe("accessibility basics", () => {
  test("every interactive control in the shell is reachable by keyboard", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");

    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null;
        if (!node || node === document.body) return null;
        const rect = node.getBoundingClientRect();
        return { tag: node.tagName, visible: rect.width > 0 && rect.height > 0 };
      });
      if (focused) expect(focused.visible, `focus landed on a zero-size ${focused.tag}`).toBe(true);
    }
  });

  test("the page has exactly one h1", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });

  test("the signed-in email is not printed in the chrome", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard/");
    const header = page.locator("header").first();
    await expect(header).not.toContainText("@");
  });
});
