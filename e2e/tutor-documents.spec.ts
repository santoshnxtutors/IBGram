import { expect, test } from "@playwright/test";

/**
 * Private documents (teacherplan.md T1): a tutor's ID scans and resumes are
 * never public. Read-only: nothing here uploads or deletes.
 */

test.describe("tutor documents are private", () => {
  test("an anonymous request for a document is a 404, not the file", async ({ browser }) => {
    const anonymous = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const api = await anonymous.request.get("/api/tutor/documents?key=tutor-verifications/x/id-front.png");
    expect([401, 403, 404]).toContain(api.status());

    // The old public path must not serve anything any more.
    const legacy = await anonymous.request.get("/uploads/tutor-applications/resumes/x.pdf");
    expect(legacy.status()).toBe(404);
    await anonymous.close();
  });

  test("the signed-in tutor can open their own document", async ({ page }) => {
    await page.goto("/tutor/verification/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);
    const link = page.locator('a[href*="/api/tutor/documents"]').first();
    if (!(await link.isVisible().catch(() => false))) {
      test.skip(true, "The sandbox tutor has no uploaded document to open.");
    }
    const href = await link.getAttribute("href");
    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
  });
});
