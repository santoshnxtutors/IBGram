import { expect, test } from "@playwright/test";

/** The verification checklist (teacherplan.md T1). Read-only. */

const STATES = /Not started|Submitted|Under review|Verified|Needs attention/;

test.describe("tutor verification checklist", () => {
  test("every requirement renders with a state", async ({ page }) => {
    await page.goto("/tutor/verification/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { level: 1, name: /Verification/i })).toBeVisible({ timeout: 90_000 });

    if (await page.getByText(/Your tutor profile comes first/i).isVisible().catch(() => false)) {
      test.skip(true, "The signed-in login has no tutor profile yet.");
    }

    // Each requirement row carries a state badge; at least one must be on screen.
    const withState = page.locator("main li").filter({ hasText: STATES });
    expect(await withState.count(), "no requirement rendered with a state").toBeGreaterThan(0);
  });

  test("a 'Needs attention' row shows the reviewer's reason", async ({ page }) => {
    await page.goto("/tutor/verification/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    const flagged = page.locator("main li", { hasText: "Needs attention" }).first();
    if (!(await flagged.isVisible().catch(() => false))) {
      test.skip(true, "No document on the sandbox tutor needs attention right now.");
    }
    // The reason is a sentence of its own, not just the badge.
    const text = ((await flagged.textContent()) ?? "").replace("Needs attention", "").trim();
    expect(text.length).toBeGreaterThan(8);
  });
});
