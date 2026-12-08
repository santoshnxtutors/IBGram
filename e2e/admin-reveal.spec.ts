import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * Masked PII, the reveal that unmasks it, and the log that makes the masking
 * mean something.
 *
 * Masking without a readable reveal log is theatre: the data is still one click
 * away and afterwards nobody can say who took it. So these specs assert the
 * three properties that make it real — a reveal needs a written reason, it
 * lands in the log, and the daily cap exists — plus the one that is easy to
 * lose in a refactor: the reveal log page itself must not leak the values it
 * is logging.
 */

test.describe("the reveal log", () => {
  test("renders, and is reachable from the rail", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/logs/reveals");

    await expect(page.getByRole("heading", { name: /Reveal log/i })).toBeVisible();
    // The cap is stated on the page: a limit nobody can see is not a control.
    await expect(page.getByText(/\d+ times in a rolling 24 hours/i)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("names who, what and why as columns", async ({ page }) => {
    await gotoAdmin(page, "/admin/logs/reveals");

    // An empty log shows its explanation instead of a table (next test).
    await expect(page.getByRole("heading", { name: /Reveal log/i })).toBeVisible();
    if ((await page.getByRole("table").count()) === 0) test.skip(true, "No reveals recorded yet.");
    for (const header of ["When", "Who", "Revealed", "Record", "Reason"]) {
      await expect(page.getByRole("columnheader", { name: header, exact: true })).toBeVisible();
    }
  });

  test("explains itself when empty rather than showing a bare table", async ({ page }) => {
    await gotoAdmin(page, "/admin/logs/reveals");

    const rows = page.getByRole("row");
    const count = await rows.count();
    // Header row only => the empty state must carry the explanation.
    if (count <= 1) {
      // The log opens on the console's 30-day window: an empty window over a
      // non-empty log is explained as such, not as "nothing revealed".
      await expect(page.getByText(/Nothing revealed yet|Nothing in this window/i)).toBeVisible();
      await expect(page.getByText(/masked until someone reveals one|outside the window/i)).toBeVisible();
    }
  });

  /**
   * The log records which field was revealed, never the value. A refactor that
   * started storing the revealed string would turn the audit trail into a
   * second copy of the PII it exists to police.
   */
  test("does not print contact values", async ({ page }) => {
    await gotoAdmin(page, "/admin/logs/reveals");

    const table = page.getByRole("table");
    if ((await table.count()) === 0) return;

    // Scanned per cell rather than over the whole table, so one column can be
    // skipped by name: every ledger cell carries data-label="<column header>".
    // Excluding by name and not by index means a refactor that inserts or
    // appends a column carrying the revealed value is still caught.
    //
    // "Who" is out of scope because it holds the actor's own login identity,
    // not the value that was revealed — ADMIN_USERNAME is an email address, so
    // the cutover owner correctly renders as "someone@example.com (env owner)".
    // Scanning it failed this spec on an audit trail that was behaving exactly
    // as intended. Everything else stays in scope, the free-text Reason column
    // included, because that is where a stored-value regression would surface.
    const cells = await table.locator('tbody [data-label]:not([data-label="Who"])').allTextContents();
    // A table with no scannable cell would pass both assertions vacuously; an
    // empty log renders the empty state instead, with no table at all.
    expect(cells.length, "a rendered log table should have cells to scan").toBeGreaterThan(0);
    const text = cells.join(" | ").replace(/\s+/g, " ");

    // A bare email address or a 10+ digit run would mean a value, not a field
    // name. Reasons are free text, so this is a smell test on the log's own
    // columns rather than a proof — it catches the refactor, which is the risk.
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]{2,}/);
    expect(text).not.toMatch(/(?:\+?\d[ -]?){10,}/);
  });
});

test.describe("a reveal cannot happen quietly", () => {
  // The allow-list itself (which subject/field pairs may ever be read) is
  // covered in src/app/admin/_lib/__tests__/reveal.test.ts — a unit test can
  // actually call the action with a crafted subject, which is the thing worth
  // asserting. Driving it from a browser only proves a page returned 200.

  test("masked values are shown masked on a surface that has them", async ({ page }) => {
    // Phase 1B ships the reveal control; the surfaces that carry masked
    // contact details are wired in Phase 3. Where one already renders, it must
    // show a mask plus a reveal affordance, never a bare value.
    await gotoAdmin(page, "/admin/leads");

    const reveal = page.getByRole("button", { name: /^reveal$/i });
    const revealCount = await reveal.count();
    test.skip(revealCount === 0, "No masked field on this surface yet (wired in Phase 3).");

    // Opening it must ask for a reason before anything is fetched.
    await reveal.first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Why are you doing this\?/i)).toBeVisible();
    await expect(dialog.getByText(/counted against your daily reveal cap/i)).toBeVisible();

    // The confirm button stays disabled until the reason is long enough, so the
    // client enforces the same floor the server does instead of letting someone
    // type "x" and meet an unexplained 422.
    const confirm = dialog.getByRole("button", { name: /^Reveal$/ });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("textbox").first().fill("short");
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("textbox").first().fill("Parent asked us to call them back about the demo.");
    await expect(confirm).toBeEnabled();

    // Cancel, so the spec never actually consumes a reveal from the daily cap.
    await dialog.getByRole("button", { name: /Cancel/i }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("the reason dialog is usable by keyboard and screen reader", () => {
  test("is a labelled modal that Escape closes", async ({ page }) => {
    await gotoAdmin(page, "/admin/leads");

    const reveal = page.getByRole("button", { name: /^reveal$/i });
    test.skip((await reveal.count()) === 0, "No masked field on this surface yet.");

    await reveal.first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    // Focus lands in the reason box, not on the page behind it.
    await expect(dialog.getByRole("textbox").first()).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
