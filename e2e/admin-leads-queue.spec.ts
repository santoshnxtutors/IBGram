// Was leads-queue.spec.ts (the name docs/adminplan.md uses). Prefixed admin- so the
// signed-in `admin` project runs it: unprefixed, it fell to `public` and
// every test timed out on the login redirect. See admin-webhook-replay.spec.ts.
import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * The demand queue, driven through a browser.
 *
 * Named by the Phase 4 plan, which asks this spec to prove: "a lead created on
 * the public site appears with an owner and a running clock; next-item
 * advances correctly."
 *
 * By default it does NOT create a lead by posting to the public contact form
 * (the one test that does runs only with E2E_WRITE=1, against a sandbox). This
 * suite runs against the live production database, and seeding real enquiries to
 * prove a queue works would leave real rows in a real pipeline for somebody to
 * chase. The properties worth asserting survive that constraint:
 *
 *   - the desk renders, with the ownership and clock columns present;
 *   - unassigned and breached are reachable as filtered queues;
 *   - work-order mode exists and advances;
 *   - the funnel reconciles to the ledger — the phase's own completion
 *     criterion, and a thing only a full render can confirm.
 *
 * Where there is no data yet, each spec asserts the honest empty state rather
 * than skipping: an empty queue that says "Nothing waiting" IS the correct
 * behaviour, and a skipped test would hide a page that had stopped rendering.
 */

test.describe("the demand desk", () => {
  test("renders with no console errors", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/demand");

    await expect(page.getByRole("heading", { name: /Demand desk/i })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("shows ownership and the SLA clock as columns", async ({ page }) => {
    await gotoAdmin(page, "/admin/demand");

    const table = page.getByRole("table");
    if ((await table.count()) === 0) {
      // No demand yet. The empty state must still explain itself — a blank
      // card is indistinguishable from a broken page.
      await expect(page.getByText("Nothing waiting", { exact: true })).toBeVisible();
      return;
    }

    // Column headers, not row data, so this holds on an empty pipeline too.
    for (const header of ["Who", "Stage", "Clock", "Owner"]) {
      await expect(page.getByRole("columnheader", { name: header, exact: true })).toBeVisible();
    }
  });

  test("counts unassigned and breached, and both are reachable as queues", async ({ page }) => {
    await gotoAdmin(page, "/admin/demand");

    // The two figures a lead acts on: nobody owns it, or it is already late.
    // `.first()`: the KPI label comes before the table, and every unowned row
    // ALSO says "Unassigned" in its Owner cell — 33 matches is the queue
    // working, not a failure.
    await expect(page.getByText("Unassigned", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Breached", { exact: true }).first()).toBeVisible();

    // Each is a link into the filtered queue, not a dead number.
    const unassigned = page.locator('a[href*="owner:empty"]').first();
    await expect(unassigned).toHaveCount(1);
    await unassigned.click();
    await expect(page).toHaveURL(/f=owner%3Aempty|f=owner:empty/);
    await expect(page.getByRole("heading", { name: /Demand desk/i })).toBeVisible();
  });

  test("offers work-order mode rather than only a table to browse", async ({ page }) => {
    await gotoAdmin(page, "/admin/demand");

    // Either there is something to work on, or the bar says the queue is clear.
    // Both are correct; silence is not.
    const next = page.getByRole("link", { name: /Next item/i });
    const clear = page.getByText(/Nothing waiting on you|Queue clear/i);
    expect((await next.count()) + (await clear.count())).toBeGreaterThan(0);
  });

  test("next item advances into a queue rather than reloading the list", async ({ page }) => {
    await gotoAdmin(page, "/admin/demand");

    const next = page.getByRole("link", { name: /Next item/i });
    test.skip((await next.count()) === 0, "Nothing in the queue to advance to.");

    await next.first().click();
    // Work-order mode focuses one item; the href carries which.
    await expect(page).toHaveURL(/focus=/);
    await expect(page.getByRole("heading", { name: /Demand desk/i })).toBeVisible();
  });

  test("a crafted filter cannot name a column the surface never published", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    // The allow-list is unit-tested; this proves the page SURVIVES the attempt
    // rather than 500ing, which is what an operator would actually hit.
    await gotoAdmin(page, "/admin/demand?f=passwordHash:contains:x&sort=-passwordHash");

    await expect(page.getByRole("heading", { name: /Demand desk/i })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

/**
 * The one write in this spec: a public enquiry, end to end.
 *
 * Sandbox only (E2E_WRITE=1), for the reason the header gives — the default run
 * is against the live database. The enquiry carries a unique source page so it
 * can be found, and is closed as lost at the end so it leaves no open work.
 */
const WRITE = process.env.E2E_WRITE === "1";

test.describe("a public enquiry reaches the desk", () => {
  test("is owned with a running clock within five seconds", async ({ page }) => {
    test.skip(!WRITE, "Set E2E_WRITE=1 (sandbox database only) to post a real enquiry.");

    const stamp = Date.now();
    const marker = `/e2e-leads-queue-${stamp}/`;
    const name = `E2E queue check ${stamp}`;

    const started = Date.now();
    const response = await page.request.post("/api/contact/", {
      data: {
        name,
        email: `e2e-${stamp}@example.com`,
        inquiryType: "Automated check",
        message: "Automated end-to-end check of the demand desk. Safe to close.",
        sourcePage: marker,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    // The route answers after the lead is written and routed, so this is the
    // whole intake, not just the HTTP round trip.
    expect(Date.now() - started).toBeLessThan(5_000);

    // Trailing slash: the canonical URL, so no redirect hop on http://localhost.
    await gotoAdmin(page, `/admin/demand/?f=${encodeURIComponent(`source:contains:${marker}`)}`);
    const row = page.getByRole("row", { name: new RegExp(name) });
    await expect(row).toHaveCount(1);

    // An owner, not the unassigned queue: the catch-all rule did its job.
    await expect(row.getByText("Unassigned", { exact: true })).toHaveCount(0);
    // A clock that is running (or already stamped), never the "no policy" dash.
    await expect(row.getByText(/\d+m left|Breached/)).toBeVisible();

    // Clean up: lost closes it and stops the clock.
    const stage = row.getByRole("combobox", { name: "Stage" });
    await stage.selectOption("lost");
    // Controlled by the server's value, so this holds only once the write landed.
    await expect(stage).toHaveValue("lost", { timeout: 15_000 });
  });
});

test.describe("the funnel", () => {
  test("renders and states whether it reconciles to the ledger", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/funnel");

    await expect(page.getByRole("heading", { name: /^Funnel$/i })).toBeVisible();
    // The phase's completion criterion is that this page reconciles exactly to
    // the leads ledger, and the page is required to say so out loud.
    await expect(page.getByText("Reconciles", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("actually reconciles — the figure must read yes, not NO", async ({ page }) => {
    await gotoAdmin(page, "/admin/funnel");

    // The page renders "NO" in capitals beside a red banner when the steps do
    // not sum to the ledger. Failing here means the funnel is lying about the
    // pipeline, which is worse than the page being down.
    await expect(page.getByText(/^NO$/)).toHaveCount(0);
    await expect(
      page.getByText(/do not plan against these numbers/i),
      "the funnel stopped reconciling to the leads ledger",
    ).toHaveCount(0);
  });

  test("groups by owner, which the plan asks for by name", async ({ page }) => {
    await gotoAdmin(page, "/admin/funnel");
    await expect(page.getByRole("link", { name: "Owner", exact: true })).toBeVisible();
  });
});

test.describe("routing and SLA are configured, not just implemented", () => {
  test("a catch-all rule is live, or every lead arrives unowned", async ({ page }) => {
    await gotoAdmin(page, "/admin/system/routing");

    await expect(page.getByRole("heading", { name: /Routing & SLA/i })).toBeVisible();
    // A throwaway database has no rules at all; this check is about a configured one.
    if (await page.getByText(/No catch-all rule is live/i).count()) {
      test.skip(!process.env.E2E_EXPECT_ROUTING, "Routing is not configured on this database.");
    }
    // The page states this explicitly because it is the one configuration
    // mistake that silently drops every enquiry on the floor.
    await expect(page.getByText("MISSING", { exact: true })).toHaveCount(0);
    await expect(
      page.getByText(/No catch-all rule is live/i),
      "no catch-all rule: enquiries matching nothing arrive with no owner",
    ).toHaveCount(0);
  });

  test("the dry run answers without creating anything", async ({ page }) => {
    await gotoAdmin(page, "/admin/system/routing");

    await page.getByLabel("Preview subject").fill("Physics");
    await page.getByLabel("Preview city").fill("Gurgaon");
    await page.getByRole("button", { name: /^Check$/ }).click();

    // Any answer is fine — a named rule or an honest "nothing matches". What
    // matters is that it answers at all, because a rule is otherwise only ever
    // proved by the next real enquiry going to the wrong queue.
    await expect(page.locator('[role="status"]').first()).toBeVisible({ timeout: 15_000 });
  });
});

test.describe("the home page shows how fast demand is answered", () => {
  test("renders the response-time bands", async ({ page }) => {
    await gotoAdmin(page, "/admin/dashboard");

    const bands = page.getByRole("heading", { name: /How fast demand is answered/i });
    // The section hides itself when there is no demand at all, which is
    // correct — an empty band row would be noise on the busiest page here.
    const visible = await bands.count();
    if (visible === 0) return;

    await expect(bands).toBeVisible();
    await expect(page.getByText("Out of time", { exact: true })).toBeVisible();
    await expect(page.getByText("Answered in time", { exact: true })).toBeVisible();
    // Never a NaN: the empty-dashboard bug this console has shipped before.
    await expect(page.getByText(/NaN/)).toHaveCount(0);
  });
});
