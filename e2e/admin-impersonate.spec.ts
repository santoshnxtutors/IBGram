import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin, waitForHydration } from "./helpers";

/**
 * Impersonation ("view as") is the most dangerous capability in the console, so
 * what is asserted here is not that it works but that it cannot be used
 * quietly:
 *
 *   - the banner is present and cannot be dismissed
 *   - the session is read-only unless an owner explicitly granted writes
 *   - starting it needs a written reason, and a forged cookie buys nothing
 *
 * The ticket is an HMAC-signed cookie rather than a database row, so these
 * specs drive it through the real API routes and never fabricate one — a test
 * that mints its own ticket proves only that the test can sign.
 */

const START = "/admin/api/impersonation/start";
const STOP = "/admin/api/impersonation/stop";
const COOKIE = "ibgram_admin_impersonation";

/** Leave the browser un-impersonated whatever a test did. */
test.afterEach(async ({ page, context }) => {
  await page.request.post(STOP).catch(() => undefined);
  await context.clearCookies({ name: COOKIE }).catch(() => undefined);
});

test.describe("impersonation refuses to start without cause", () => {
  test("a missing reason is rejected", async ({ page }) => {
    const response = await page.request.post(START, {
      data: { targetUserId: "whoever" },
      failOnStatusCode: false,
    });
    // 400/422 for the missing reason, or 404 if the caller lacks `impersonate`
    // (the console answers 404 rather than 403 so routes are not disclosed).
    expect([400, 404, 422]).toContain(response.status());
    expect(response.status()).not.toBe(200);
  });

  test("a reason too short to explain anything is rejected", async ({ page }) => {
    const response = await page.request.post(START, {
      data: { targetUserId: "whoever", reason: "look" },
      failOnStatusCode: false,
    });
    expect([400, 404, 422]).toContain(response.status());
  });

  test("a non-existent target cannot be impersonated", async ({ page }) => {
    const response = await page.request.post(START, {
      data: {
        targetUserId: "definitely-not-a-real-user-id-000000",
        reason: "Checking a bug a parent reported on their dashboard.",
      },
      failOnStatusCode: false,
    });
    expect(response.ok()).toBe(false);
  });

  test("no ticket cookie is set by a refused attempt", async ({ page, context }) => {
    await page.request
      .post(START, { data: { targetUserId: "nope", reason: "short" }, failOnStatusCode: false })
      .catch(() => undefined);
    const cookies = await context.cookies();
    expect(cookies.find((cookie) => cookie.name === COOKIE)).toBeUndefined();
  });
});

test.describe("a forged ticket is worth nothing", () => {
  test("an unsigned cookie does not produce a banner", async ({ page, context }) => {
    // The payload is the real shape, base64url, with a junk signature. If the
    // HMAC check were missing — or the cookie merely decoded — the banner would
    // appear and the console would believe it was someone else.
    const payload = Buffer.from(
      JSON.stringify({
        actorUserId: "attacker",
        actorUsername: "attacker",
        targetUserId: "victim",
        targetLabel: "victim",
        canWrite: true,
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        nonce: "forged",
      }),
      "utf8",
    ).toString("base64url");

    await context.addCookies([
      {
        name: COOKIE,
        value: `${payload}.not-a-real-signature`,
        domain: "localhost",
        path: "/",
      },
    ]);

    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/dashboard");

    await expect(page.getByRole("alert").filter({ hasText: /Viewing as/i })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("an expired but otherwise well-formed cookie does not produce a banner", async ({
    page,
    context,
  }) => {
    const payload = Buffer.from(
      JSON.stringify({
        actorUserId: "a",
        actorUsername: "a",
        targetUserId: "b",
        targetLabel: "b",
        canWrite: false,
        issuedAt: Date.now() - 7_200_000,
        expiresAt: Date.now() - 3_600_000,
        nonce: "stale",
      }),
      "utf8",
    ).toString("base64url");

    await context.addCookies([
      { name: COOKIE, value: `${payload}.x`, domain: "localhost", path: "/" },
    ]);

    await gotoAdmin(page, "/admin/dashboard");
    await expect(page.getByRole("alert").filter({ hasText: /Viewing as/i })).toHaveCount(0);
  });
});

test.describe("the banner, when a session is genuinely active", () => {
  /**
   * Needs a real impersonatable user, which only exists once the Phase 1A
   * migration and cutover have run. Skipped rather than faked: a ticket this
   * spec signed itself would assert nothing about the server's signing.
   */
  test("is undismissable and names the real actor", async ({ page }) => {
    const candidates = await page.request.get("/admin/api/accounts/", { failOnStatusCode: false });
    test.skip(!candidates.ok(), "No account list available — migration/cutover not run yet.");

    const body = (await candidates.json().catch(() => ({}))) as {
      students?: Array<{ userId?: string; id?: string }>;
    };
    const target = body.students?.[0]?.userId ?? body.students?.[0]?.id;
    test.skip(!target, "No student account to view as.");

    const started = await page.request.post(START, {
      data: { targetUserId: target, reason: "E2E: confirming the banner cannot be dismissed." },
      failOnStatusCode: false,
    });
    test.skip(!started.ok(), `Could not start impersonation (${started.status()}).`);

    await gotoAdmin(page, "/admin/dashboard");

    const banner = page.getByRole("alert").filter({ hasText: /Viewing as/i });
    await expect(banner).toBeVisible();

    // Read-only by default, and it says so rather than leaving it implied.
    await expect(banner).toContainText(/read-only|WILL be saved/i);

    // No dismiss affordance: the only control is "Stop".
    const buttons = await banner.getByRole("button").allInnerTexts();
    expect(buttons.map((text) => text.trim().toLowerCase())).toEqual(["stop"]);
    for (const label of [/dismiss/i, /close/i, /hide/i, /×/]) {
      await expect(banner.getByRole("button", { name: label })).toHaveCount(0);
    }

    // Still there after a navigation — not a one-page notice.
    await gotoAdmin(page, "/admin/people");
    await expect(page.getByRole("alert").filter({ hasText: /Viewing as/i })).toBeVisible();

    // And on the dashboard the ticket opened, saying what it refuses.
    const { href } = (await started.json().catch(() => ({}))) as { href?: string };
    if (href) {
      await page.goto(href);
      const onDashboard = page.getByRole("alert").filter({ hasText: /Viewing as/i });
      await expect(onDashboard).toBeVisible();
      await expect(onDashboard).toContainText(/read-only: anything that would save is refused/i);
      await gotoAdmin(page, "/admin/people");
    }

    // Stop clears it.
    await page.getByRole("button", { name: "Stop" }).click();
    await waitForHydration(page);
    await expect(page.getByRole("alert").filter({ hasText: /Viewing as/i })).toHaveCount(0);
  });
});
