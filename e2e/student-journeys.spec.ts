import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Student journeys that cross a trust boundary: the money page, another
 * person's invoice, the tutor tree, and the guardian link a parent opens
 * without an account. `student-shell.spec.ts` proves the six destinations
 * render; this proves what they let a student do, and refuse.
 *
 * Signed in as the sandbox student (`student-auth.setup.ts`), seeded by
 * `scripts/test-db/prepare.ts` with one paid package invoice.
 */

async function openStudent(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  if (/\/login/.test(page.url())) test.skip(true, "Not signed in as a student; see student-shell.spec.ts.");
}

test.describe("student journeys", () => {
  test("a paid invoice opens from Payments, says so, and offers no second payment", async ({ page }) => {
    await openStudent(page, "/student/payments/");
    const link = page.locator('a[href*="/student/payments/invoices/"]').first();
    await expect(link).toBeVisible();
    await link.click();
    await page.waitForURL(/\/student\/payments\/invoices\/[^/]+\/$/);

    await expect(page.getByText("Paid in full. Nothing further is owed on this invoice.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pay now" })).toHaveCount(0);

    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("an invoice id that is not theirs is not found, not someone else's bill", async ({ page }) => {
    await openStudent(page, "/student/payments/invoices/not-a-real-invoice/");
    // The status is 200: payments/loading.tsx has already streamed the shell
    // when `notFound()` runs, so Next swaps in the not-found UI instead.
    await expect(page.getByRole("heading", { name: "Page Not Found" })).toBeVisible();
    await expect(page.getByText(/Paid in full|What this is for/)).toHaveCount(0);
    await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
  });

  test("the tutor tree sends a student back to their own dashboard", async ({ page }) => {
    await openStudent(page, "/tutor/earnings/");
    await expect(page).toHaveURL(/\/student\/?$/);
  });

  test("a guardian link that is not real says so, names nobody, and is not indexed", async ({ page }) => {
    await page.goto("/family/consent/not-a-real-token/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1, name: "This link is not one of ours" })).toBeVisible();
    await expect(page.getByRole("button", { name: /I agree/ })).toHaveCount(0);
    await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
  });
});
