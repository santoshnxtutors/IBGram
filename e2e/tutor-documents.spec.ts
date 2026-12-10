import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { gotoAdmin } from "./helpers";

/**
 * Private documents (teacherplan.md T1): a tutor's ID scans and resumes are
 * never public. The tutor who sent one can open it from /tutor/verification
 * (GET /api/tutor/documents/?id=, scoped to their own rows); staff open it
 * through /admin/api/documents/<key>, and every staff open is counted on the
 * verification desk's dossier. Nothing here uploads or deletes.
 */

const ADMIN_STATE = path.join(__dirname, ".auth", "admin.json");

test.describe("tutor documents are private", () => {
  test("an anonymous request for a document is refused, not the file", async ({ browser }) => {
    const anonymous = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const own = await anonymous.request.get("/api/tutor/documents/?id=anything");
    expect([401, 404]).toContain(own.status());

    const staff = await anonymous.request.get("/admin/api/documents/tutor-verifications/x/id-front.png", { maxRedirects: 0 });
    expect(staff.status()).not.toBe(200);

    // The old public path must not serve anything any more.
    // Since 8 Dec it redirects to the staff document route, which refuses an
    // anonymous caller (401); a missing key is a 404. Never the file.
    const legacy = await anonymous.request.get("/uploads/tutor-applications/resumes/x.pdf");
    expect([401, 404]).toContain(legacy.status());
    await anonymous.close();
  });

  test("the signed-in tutor can open their own document, and no one else's", async ({ page }) => {
    await page.goto("/tutor/verification/", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(page).not.toHaveURL(/\/login/);

    // Another tutor's id answers exactly like a missing one.
    expect((await page.request.get("/api/tutor/documents/?id=not-a-real-document")).status()).toBe(404);

    const link = page.locator('a[href*="/api/tutor/documents"]').first();
    if (!(await link.isVisible().catch(() => false))) {
      test.skip(true, "The sandbox tutor has no uploaded document to open.");
    }
    const response = await page.request.get((await link.getAttribute("href"))!);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(response.headers()["content-type"]).toMatch(/^(image\/(jpeg|png|webp)|application\/pdf)/);
  });

  test("a staff view of a tutor's document is served and counted on the dossier", async ({ browser }) => {
    test.skip(!existsSync(ADMIN_STATE), "No saved admin session (run the admin setup project first).");
    const staff = await browser.newContext({ storageState: ADMIN_STATE });
    const page = await staff.newPage();

    await gotoAdmin(page, "/admin/verification/?status=all");
    const row = page.locator('a[href^="/admin/verification"][href*="tutor="]').first();
    if (!(await row.isVisible().catch(() => false))) {
      await staff.close();
      test.skip(true, "No tutor document in the verification desk to open.");
    }
    // The desk writes "/admin/verification?..."; the trailing-slash form skips
    // a redirect hop that the CSP upgrade breaks on http://localhost.
    const dossierUrl = (await row.getAttribute("href"))!.replace(/^\/admin\/verification\?/, "/admin/verification/?");

    const opened = async (target: Page) => {
      await gotoAdmin(target, dossierUrl);
      const card = target.locator("article").filter({ has: target.locator('[href*="/admin/api/documents/"], [src*="/admin/api/documents/"]') }).first();
      const media = card.locator('[href*="/admin/api/documents/"], [src*="/admin/api/documents/"]').first();
      const href = (await media.getAttribute("href")) ?? (await media.getAttribute("src"));
      const count = await card.locator('xpath=.//dt[normalize-space()="Opened"]/following-sibling::dd[1]').innerText();
      return { href: href!, views: Number(/(\d+) times? before now/.exec(count)?.[1] ?? 0) };
    };

    const before = await opened(page);
    const response = await page.request.get(before.href);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("private, no-store");

    // The count on the dossier is every logged open before this render, so it
    // has to have moved past the one read before the fetch.
    const after = await opened(page);
    expect(after.href).toBe(before.href);
    expect(after.views).toBeGreaterThan(before.views);
    await staff.close();
  });
});
