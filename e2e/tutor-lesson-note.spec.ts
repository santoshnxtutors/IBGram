import { expect, test } from "@playwright/test";

/**
 * The lesson note (teacherplan.md T3): topics and homework with a due date.
 * Saving writes to the live database, so it runs only with E2E_WRITE=1.
 */

const WRITE = process.env.E2E_WRITE === "1";

test.describe("tutor lesson note", () => {
  test("the note form takes topics, homework and a due date", async ({ page }) => {
    await page.goto("/tutor/notes/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { level: 1, name: /Lesson notes/i })).toBeVisible({ timeout: 90_000 });

    const open = page.getByRole("button", { name: /Write (the )?note|Write note|Edit/i }).first();
    if (await open.isVisible().catch(() => false)) await open.click();

    const topics = page.getByLabel(/What the lesson covered/i).first();
    if (!(await topics.isVisible({ timeout: 15_000 }).catch(() => false))) {
      test.skip(true, "The sandbox tutor has no taught class waiting for a note.");
    }
    const homework = page.getByLabel(/^Homework/i).first();
    await expect(homework).toBeVisible();

    test.skip(!WRITE, "Set E2E_WRITE=1 to save a note on the sandbox tutor's class.");
    await topics.fill("E2E: vectors, dot product, two past-paper questions.");
    await homework.fill("E2E: Paper 1 Q4 and Q7.");
    const due = page.getByLabel(/due/i).first();
    if (await due.isVisible().catch(() => false)) {
      await due.fill(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    }
    await page.getByRole("button", { name: /Save the note|Update the note/ }).first().click();
    await expect(page.getByText(/saved|updated/i).first()).toBeVisible({ timeout: 30_000 });
  });
});
