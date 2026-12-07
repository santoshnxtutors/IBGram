import { expect, test } from "@playwright/test";

/** Messages (teacherplan.md T5): threads, the support window, the alerts tab. Read-only. */

test.describe("tutor messages", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/tutor/messages/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { level: 1, name: /Messages/i })).toBeVisible({ timeout: 90_000 });
  });

  test("the conversations tab states the support window", async ({ page }) => {
    await page.getByRole("tab", { name: /Conversations/i }).click();
    await expect(page.getByText(/support|reply within|hours/i).first()).toBeVisible();
  });

  test("the notifications tab renders the preferences", async ({ page }) => {
    await page.getByRole("tab", { name: /Notifications/i }).click();
    await expect(page.getByText(/in-app|email|digest/i).first()).toBeVisible({ timeout: 30_000 });
  });

  // Tutor <-> parent threads (TT-4) are not built yet: parents have no
  // signed-in surface. Un-skip once they are.
  test.skip("a parent thread appears in the list", async () => {});
});
