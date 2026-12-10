import { createHmac } from "node:crypto";

import { expect, test } from "@playwright/test";

import { adminSeenCookie } from "./helpers";

/**
 * A viewer-level staff member: money routes answer 404 and the rail offers no
 * Money group. Runs against a production build only (never `next dev`).
 *
 * Needs a real, active StaffMember at level "viewer" whose username is in
 * E2E_VIEWER_USERNAME — the suite never writes to the database, so it skips
 * until one exists. The cookie is signed the same way admin-auth.setup.ts does.
 */

const COOKIE_NAME = "ibgram_admin_session";
const viewer = process.env.E2E_VIEWER_USERNAME;
const secret = process.env.ADMIN_SESSION_SECRET;

test.use({ storageState: { cookies: [], origins: [] } });
test.skip(!viewer || !secret, "Set E2E_VIEWER_USERNAME (an active viewer StaffMember) and ADMIN_SESSION_SECRET.");

function sign(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${createHmac("sha256", secret!).update(encoded).digest("base64url")}`;
}

test.beforeEach(async ({ context, baseURL }) => {
  const issuedAt = Date.now();
  const url = new URL(baseURL ?? "http://localhost:3000");
  await context.addCookies([
    {
      name: COOKIE_NAME,
      value: sign({ username: viewer, role: "viewer", permissions: ["dashboard:read"], mfa: true, issuedAt, expiresAt: issuedAt + 60 * 60 * 1000 }),
      domain: url.hostname,
      path: "/admin",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Strict",
    },
    adminSeenCookie(secret!, issuedAt, baseURL),
  ]);
});

test("a viewer gets 404 from /admin/payments/", async ({ page }) => {
  const response = await page.goto("/admin/payments/");
  expect(response?.status()).toBe(404);
});

test("a viewer's rail has no Money group", async ({ page }) => {
  await page.goto("/admin/dashboard/");
  const rail = page.getByRole("navigation", { name: "Admin sections" }).first();
  await expect(rail).toBeVisible();
  await expect(rail.getByText("Money", { exact: true })).toHaveCount(0);
  await expect(rail.getByRole("link", { name: "Payments" })).toHaveCount(0);
});
