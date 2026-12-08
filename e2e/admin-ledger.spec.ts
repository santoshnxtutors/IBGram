 import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * The ledger on a real surface.
 *
 * The property under test throughout is that **the URL is the state**: a
 * filtered, sorted, paged table must be reproducible from its link alone. That
 * is what makes a saved view storable, a support ticket answerable and a bulk
 * action's "select all matching" mean the same thing to the operator and the
 * server.
 *
 * Written against `/admin/leads`, the Phase 2 reference surface.
 */

const LEADS = "/admin/leads";

test.describe("the ledger reproduces itself from the URL", () => {
  test("renders without console errors", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, LEADS);
    await expect(page.getByRole("heading", { name: /Leads & messages/i })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a filter in the URL narrows the table and survives a reload", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const unfiltered = await page.getByRole("row").count();

    await gotoAdmin(page, `${LEADS}?f=status:is:new`);
    const filtered = await page.getByRole("row").count();
    expect(filtered).toBeLessThanOrEqual(unfiltered);

    // Reload the same URL: the same table, not a reset one.
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await page.getByRole("row").count()).toBe(filtered);
  });

  test("a filter naming an unpublished column is ignored, not obeyed", async ({ page }) => {
    // `ipAddress` is a real ContactLead column that the surface never exposes.
    // The page must render the unfiltered table rather than filtering on it or
    // erroring — this is the injection guard, seen from the outside.
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, LEADS);
    const unfiltered = await page.getByRole("row").count();

    await gotoAdmin(page, `${LEADS}?f=ipAddress:contains:10.`);
    expect(await page.getByRole("row").count()).toBe(unfiltered);
    expect(errors).toEqual([]);
  });

  test("sorting is a link, and the sort key appears in the URL", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const header = page.getByRole("columnheader", { name: /Received/i }).getByRole("link").first();
    if ((await header.count()) === 0) test.skip(true, "No sortable Received column rendered.");

    await header.click();
    await page.waitForURL(/sort=/);
    expect(page.url()).toMatch(/sort=-?createdAt/);
  });

  test("a sort key the surface did not publish is dropped", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, `${LEADS}?sort=adminNotes`);
    await expect(page.getByRole("heading", { name: /Leads & messages/i })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("paging keeps the filter", async ({ page }) => {
    await gotoAdmin(page, `${LEADS}?f=status:is:new&per=25`);
    const next = page.getByRole("link", { name: /next/i });
    if ((await next.count()) === 0) test.skip(true, "Only one page of matching leads.");

    await next.first().click();
    await page.waitForURL(/page=2/);
    // The filter must survive the page change, or page 2 shows a different set.
    expect(page.url()).toContain("f=status");
  });
});

test.describe("selection and the bulk bar", () => {
  test("selecting rows reveals the bulk bar with a count", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const checkbox = page.getByRole("checkbox", { name: /^Select (?!every)/ }).first();
    if ((await checkbox.count()) === 0) {
      test.skip(true, "No selectable rows — needs leads.manage and at least one lead.");
    }

    await checkbox.check();
    await expect(checkbox).toBeChecked();
    // The bar renders the count and the word as separate text nodes, so match
    // the word alone rather than a string that spans them.
    await expect(page.getByText(/\bselected\b/i).first()).toBeVisible({ timeout: 15_000 });
  });

  test("the header checkbox selects the page and offers select-all-matching", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const header = page.getByRole("checkbox", { name: /every row on this page/i });
    if ((await header.count()) === 0) test.skip(true, "No selectable rows.");

    await header.check();
    // Offered only when more rows match than the page holds; otherwise the
    // strip correctly stays hidden, so both outcomes are acceptable here.
    const strip = page.getByText(/Select all .* matching this filter/i);
    if ((await strip.count()) > 0) await expect(strip.first()).toBeVisible();
  });

  test("a bulk action demands a typed reason before it will run", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const checkbox = page.getByRole("checkbox", { name: /^Select (?!every)/ }).first();
    if ((await checkbox.count()) === 0) test.skip(true, "No selectable rows.");
    await checkbox.check();

    // The actions sit inside a native <details> disclosure, so open it first.
    const menu = page.getByText("Run an action", { exact: true });
    if ((await menu.count()) === 0) test.skip(true, "Bulk actions not available to this role.");
    await menu.first().click();

    const action = page.getByRole("button", { name: /Mark as reviewing/i });
    await expect(action.first()).toBeVisible();
    await action.first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Why are you doing this\?/i)).toBeVisible();

    // Two steps by design: the first confirm only COUNTS the rows, so the
    // number shown when you finally commit came from the database rather than
    // from the toolbar. Hence "Count the rows" here, not "Run".
    const confirm = dialog.getByRole("button", { name: /Count the rows/i });
    await expect(confirm).toBeVisible();

    // Disabled until the reason meets the server's 8-character floor, so the
    // client enforces the same rule instead of letting it come back a 422.
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("textbox").first().fill("short");
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("textbox").first().fill("Bulk triage of the new enquiry queue.");
    await expect(confirm).toBeEnabled();

    // Cancel: this spec must not mutate real leads.
    await dialog.getByRole("button", { name: /Cancel/i }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("export gating", () => {
  test("states whether approval is needed before anything is sent", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const exportButton = page.getByRole("button", { name: /export/i }).first();
    if ((await exportButton.count()) === 0) test.skip(true, "Export not available to this role.");

    if (await exportButton.isDisabled()) test.skip(true, "Nothing to export on an empty database.");

    await exportButton.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // Leads always carry PII, so the answer must always be "needs approval" —
    // an export of contact details that slipped through unlogged is the whole
    // reason the gate exists.
    await expect(dialog.getByText(/approval|approved|sign-off/i).first()).toBeVisible();
    await dialog.getByRole("button", { name: /Cancel/i }).click();
  });
});

test.describe("saved views", () => {
  test("the tab strip renders and the All tab is a plain link", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const tablist = page.getByRole("tablist");
    if ((await tablist.count()) === 0) test.skip(true, "Saved view tabs not rendered.");

    await expect(tablist.first()).toBeVisible();
    await expect(tablist.getByRole("tab", { name: /All leads/i })).toBeVisible();
  });

  test("a saved view's tab reproduces its filter from the URL alone", async ({ page }) => {
    await gotoAdmin(page, LEADS);
    const tabs = page.getByRole("tablist").getByRole("tab");
    const count = await tabs.count();
    // The first tab is "All leads"; a second means a view has been saved.
    if (count < 2) test.skip(true, "No saved view to open yet.");

    await tabs.nth(1).click();
    await page.waitForURL(/view=|f=/);
    const afterClick = page.url();

    // Paste the URL into a fresh load: the same table must come back.
    const rows = await page.getByRole("row").count();
    await page.goto(afterClick, { waitUntil: "domcontentloaded" });
    expect(await page.getByRole("row").count()).toBe(rows);
  });
});
