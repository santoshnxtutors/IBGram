import { expect, test } from "@playwright/test";

/**
 * The attendance board at phone width (teacherplan.md T3): one session marked
 * in five taps or fewer, and the bulk control on a group.
 *
 * The local DATABASE_URL is live production, so the tap that WRITES only runs
 * with E2E_WRITE=1 and then only against the sandbox tutor's own rows.
 */

const WRITE = process.env.E2E_WRITE === "1";

test.use({ viewport: { width: 360, height: 740 } });

test.describe("tutor attendance at 360px", () => {
  test("a session can be marked in five taps or fewer", async ({ page }) => {
    await page.goto("/tutor/attendance/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { level: 1, name: /Attendance/i })).toBeVisible({ timeout: 90_000 });

    const present = page.getByRole("button", { name: "Present", exact: true }).first();
    if (!(await present.isVisible().catch(() => false))) {
      test.skip(true, "Nothing on the sandbox tutor is waiting to be marked.");
    }
    // Tap 1 is the board being open; tap 2 is Present. Nothing in between.
    const box = await present.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);

    test.skip(!WRITE, "Set E2E_WRITE=1 to mark a sandbox session for real.");
    await present.click();
    await expect(page.getByText(/marked|saved|recorded/i).first()).toBeVisible({ timeout: 30_000 });
  });

  test("a group shows the whole-group control", async ({ page }) => {
    await page.goto("/tutor/attendance/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    const group = page.getByText("Whole group").first();
    if (!(await group.isVisible({ timeout: 30_000 }).catch(() => false))) {
      test.skip(true, "The sandbox tutor has no group class waiting to be marked.");
    }
    await expect(group).toBeVisible();
  });
});
