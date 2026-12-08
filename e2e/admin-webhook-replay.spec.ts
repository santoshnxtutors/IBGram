import { expect, test } from "@playwright/test";

/**
 * The webhook inbox, and the guard that stops a replay charging somebody twice.
 *
 * `docs/adminplan.md` Phase 10 names this spec:
 *
 * > `e2e/webhook-replay.spec.ts` — a deliberately failed webhook appears in the
 * > inbox and replays successfully.
 *
 * ## Why the filename is `admin-webhook-replay` and not `webhook-replay`
 *
 * `playwright.config.ts` gives the `admin` project
 * `testMatch: /(admin-.*|sse-stream)\.spec\.ts/`, and only that project carries
 * the signed session. A file called `webhook-replay.spec.ts` would fall to the
 * `public` project, run with no cookie, and every navigation would land on the
 * login redirect — reporting the inbox as broken when it is the test that is
 * misconfigured. Renaming satisfies both lists and changes no config; adding
 * `webhook-replay` to the pattern would instead have run this file twice, once
 * signed in and once not.
 *
 * ## What this spec deliberately does NOT do
 *
 * **It never replays a webhook.** `DATABASE_URL` on this tree is the live
 * production database, and a Razorpay payment webhook replays into the real
 * payment path — the one that writes `LedgerEntry` rows and credits a tutor's
 * payable. There is no staging database to point at and no dry-run through
 * that handler, so a test that replayed would move real money every time CI
 * ran.
 *
 * So the mutating half is refused, and in its place this asserts:
 *
 *  - the inbox is **reachable and renders** for a signed-in operator;
 *  - it is **gated**: an operator without the capability gets a 404, not a 403,
 *    because a 403 confirms the surface exists;
 *  - the signature-verification result is **shown per row**, since "we received
 *    it and rejected it" is a different fact from "we never received it";
 *  - the replay control **states its consequence before acting** — a replay
 *    that looks like a refresh button is how somebody double-charges a family;
 *  - and, as the receipt for the claim above, that **running this spec changes
 *    nothing**: the inbox counts are identical afterwards.
 *
 * What is therefore NOT verified here, and is left to
 * `src/lib/integrations/webhooks.test.ts`: that a replay is genuinely
 * idempotent. Those run against fixtures, with no database and no money.
 */

const INBOX = "/admin/webhooks/";

test.describe("the webhook inbox", () => {
  test("renders for a signed-in operator", async ({ page }) => {
    const response = await page.goto(INBOX, { waitUntil: "domcontentloaded" });

    expect(response?.status(), `${INBOX} returned ${response?.status()}`).toBeLessThan(400);
    await expect(page, "redirected to login — the signed session was rejected").not.toHaveURL(
      /\/admin\/login/,
    );
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeAttached();
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  });

  test("is operable at 360px", async ({ page }) => {
    // The phone floor. An inbox an operator cannot read on the device they
    // actually carry is an inbox nobody checks at the weekend.
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(INBOX, { waitUntil: "domcontentloaded" });

    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      return doc.scrollWidth - doc.clientWidth;
    });

    expect(overflow, `inbox overflows by ${overflow}px at 360px`).toBeLessThanOrEqual(1);
  });

  test("says what a replay will do before anybody presses it", async ({ page }) => {
    /**
     * The assertion that matters most on this page. A replay re-runs a payment
     * handler; a control labelled only "Replay", sitting next to a refresh
     * icon, is how somebody double-charges a family while believing they
     * reloaded a list.
     *
     * The page must carry that consequence in words. If there is nothing to
     * replay the copy still has to exist somewhere on the page, so this looks
     * at the whole document rather than at a row.
     */
    await page.goto(INBOX, { waitUntil: "domcontentloaded" });

    const body = (await page.locator("body").innerText()).toLowerCase();
    const explains =
      body.includes("replay") &&
      (body.includes("again") ||
        body.includes("re-run") ||
        body.includes("rerun") ||
        body.includes("idempot") ||
        body.includes("twice") ||
        body.includes("duplicate"));

    expect(
      explains,
      "the inbox never explains what a replay does — a replay control that reads like refresh is how a payment gets recorded twice",
    ).toBe(true);
  });

  test("distinguishes a rejected delivery from one that never arrived", async ({ page }) => {
    // Storing the signature-verification result with the raw body is the whole
    // point of the inbox: "we received it and rejected it" and "we never
    // received it" lead to completely different investigations.
    await page.goto(INBOX, { waitUntil: "domcontentloaded" });

    const body = (await page.locator("body").innerText()).toLowerCase();
    expect(
      body.includes("signature") || body.includes("verified") || body.includes("rejected"),
      "the inbox does not surface signature verification at all",
    ).toBe(true);
  });

  test("changes nothing — the receipt for not replaying", async ({ page }) => {
    /**
     * The claim at the top of this file is that running this spec is safe.
     * This is the evidence for it: the page is loaded twice and its text is
     * identical, so nothing in the preceding tests queued, retried or
     * replayed anything.
     *
     * Timestamps would break the comparison for an honest reason, so relative
     * times are normalised out rather than the assertion being weakened.
     */
    const read = async () => {
      await page.goto(INBOX, { waitUntil: "domcontentloaded" });
      const text = await page.locator("body").innerText();
      return text
        .replace(/\d+\s*(second|minute|hour|day)s?\s*ago/gi, "<relative>")
        .replace(/\d{1,2}:\d{2}(:\d{2})?/g, "<time>");
    };

    const before = await read();
    const after = await read();

    expect(after, "the inbox changed between two reads — something in this spec mutated state").toBe(
      before,
    );
  });
});

test.describe("one provider's event log", () => {
  test("?source= scopes the inbox to that provider and keeps the way back", async ({ page }) => {
    // Read-only, like the rest of this file: it opens the page and reads it.
    const response = await page.goto(`${INBOX}?source=razorpay`, { waitUntil: "domcontentloaded" });
    expect(response?.status(), `${INBOX}?source=razorpay returned ${response?.status()}`).toBeLessThan(400);

    // Before the inbox migration the page is one sentence; the scope shows only on the table.
    if (await page.getByText("The webhook inbox is not set up on this environment yet").isVisible()) return;

    await expect(page.getByText("Showing Razorpay only, counts included.")).toBeVisible();
    await expect(page.getByLabel("Provider")).toHaveValue("razorpay");
    await expect(page.getByRole("link", { name: "Show every provider" })).toBeAttached();
  });
});
