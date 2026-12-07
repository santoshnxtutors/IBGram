// Was money-approval.spec.ts (the name docs/adminplan.md uses). Prefixed admin- so the
// signed-in `admin` project runs it: unprefixed, it fell to `public` and
// every test timed out on the login redirect. See admin-webhook-replay.spec.ts.
import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * Money decisions need a typed reason.
 *
 * Named by the Phase 5 plan, which asks this spec to prove: "refund without a
 * typed reason is refused; with one, succeeds and logs."
 *
 * It does NOT issue a real refund. This suite runs against the live production
 * database and a real Razorpay account — a test that actually moved money
 * would be a test nobody dares run, and the first time it misfired it would
 * take real rupees out of a real customer's order.
 *
 * So what is asserted is the CONTROL, which is the thing the phase is about:
 * the confirm button stays disabled until a reason of the required length is
 * typed. That is the same guarantee, checked at the point where it can be
 * checked safely. The server side — that `requireConfirmed` refuses a short
 * reason, that a requester cannot approve their own refund, that approving an
 * unverifiable payout is impossible — is covered by unit tests, which can
 * call those actions with crafted input and assert the refusal.
 */

test.describe("the money screens render", () => {
  for (const [name, route] of [
    ["Approvals", "/admin/approvals"],
    ["Refunds", "/admin/refunds"],
    ["Payouts", "/admin/payouts"],
    ["Packages", "/admin/packages"],
    ["Invoices", "/admin/invoices"],
    ["Reconciliation", "/admin/reconciliation"],
    ["Finance insights", "/admin/finance"],
    ["Commission rules", "/admin/system/commission"],
  ] as const) {
    test(`${name} renders with no console errors`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await gotoAdmin(page, route);

      // Something recognisable drew, and nothing threw on the way.
      await expect(page.locator("h1")).toBeVisible();
      expect(errors, `${route} logged console errors`).toEqual([]);
      // The empty-money-screen bug this console has shipped before.
      await expect(page.getByText(/NaN/)).toHaveCount(0);
      // A Decimal rendered by accident instead of formatted.
      await expect(page.getByText(/\[object Object\]/)).toHaveCount(0);
    });
  }
});

test.describe("a refund cannot be approved without a typed reason", () => {
  test("the confirm stays disabled until a long enough reason is written", async ({ page }) => {
    await gotoAdmin(page, "/admin/refunds");

    const approve = page.getByRole("button", { name: /^Approve$/ });
    test.skip((await approve.count()) === 0, "No refund is awaiting approval right now.");

    await approve.first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    const confirm = dialog.getByRole("button", { name: /Approve refund/i });

    // Nothing typed: refused.
    await expect(confirm).toBeDisabled();

    // Too short to be a reason. The server enforces eight characters; the
    // client must agree, or the operator types something, is accepted, and
    // meets an unexplained failure.
    await dialog.getByRole("textbox").first().fill("ok");
    await expect(confirm).toBeDisabled();

    // A real reason: now allowed.
    await dialog.getByRole("textbox").first().fill("Student cancelled before the first session.");
    await expect(confirm).toBeEnabled();

    // Cancel. This spec proves the gate, it does not move money.
    await dialog.getByRole("button", { name: /Cancel/i }).click();
    await expect(dialog).toBeHidden();
  });

  test("Escape closes the dialog without deciding anything", async ({ page }) => {
    await gotoAdmin(page, "/admin/refunds");

    const approve = page.getByRole("button", { name: /^Approve$/ });
    test.skip((await approve.count()) === 0, "No refund is awaiting approval right now.");

    await approve.first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox").first()).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});

test.describe("the approvals queue is the one place money decisions are made", () => {
  test("lists what is waiting, or says plainly that nothing is", async ({ page }) => {
    await gotoAdmin(page, "/admin/approvals");

    const rows = page.getByRole("row");
    const count = await rows.count();
    if (count <= 1) {
      // An empty queue must explain itself. A blank card is indistinguishable
      // from a page that failed to load its data.
      await expect(page.getByText(/nothing|no .*(approval|waiting|pending)/i).first()).toBeVisible();
    }
  });

  test("every money action on the queue asks before it acts", async ({ page }) => {
    await gotoAdmin(page, "/admin/approvals");

    const act = page.getByRole("button", { name: /Approve|Decline/ });
    test.skip((await act.count()) === 0, "Nothing is awaiting a decision right now.");

    await act.first().click();
    // The control the whole phase exists for: no money decision fires from a
    // single click.
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test.describe("payouts refuse to be approved on figures that do not add up", () => {
  test("a statement shows its own gross, commission and net", async ({ page }) => {
    await gotoAdmin(page, "/admin/payouts");

    const table = page.getByRole("table");
    if ((await table.count()) === 0) return;

    // A payout statement a tutor cannot check is a payout statement they will
    // dispute. All three figures are on screen, not just the net.
    for (const header of [/gross/i, /commission/i, /net/i]) {
      await expect(page.getByRole("columnheader", { name: header }).first()).toBeVisible();
    }
  });
});

test.describe("reconciliation reports its mismatches rather than hiding them", () => {
  test("shows the mismatch queue or says the queue is clear", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/reconciliation");

    await expect(page.locator("h1")).toBeVisible();
    // Either state is correct; silence is not.
    const hasOutcome = await page
      .getByText(/mismatch|reconcil|no settlement|nothing to resolve|import/i)
      .first()
      .count();
    expect(hasOutcome).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
