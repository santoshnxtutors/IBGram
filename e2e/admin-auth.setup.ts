import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test as setup, expect } from "@playwright/test";

import { adminSeenCookie } from "./helpers";

/**
 * Mint an admin session cookie with the app's own HMAC scheme.
 *
 * Signing locally rather than posting the login form keeps the password out of
 * the test run entirely, and means E2E works in CI with only
 * ADMIN_SESSION_SECRET and ADMIN_USERNAME set. The payload shape mirrors signSession() in
 * src/app/admin/_lib/admin-auth.ts; if that shape changes, the admin-render
 * spec fails on the first redirect to /admin/login, which is the signal to
 * update this file.
 */

const STATE_PATH = path.join(__dirname, ".auth", "admin.json");
const COOKIE_NAME = "ibgram_admin_session";

/** Mirrors ROLE_PERMISSIONS.owner so a signed session passes every permission gate. */
const OWNER_PERMISSIONS = [
  "dashboard:read",
  "pages:read",
  "pages:write",
  "pages:publish",
  "generator:use",
  "tutors:write",
  "locations:write",
  "seo:write",
  "assets:write",
  "imports:write",
  "settings:write",
  "users:manage",
];

function signSession(payload: object, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

setup("authenticate as admin", async ({ browser, baseURL }) => {
  const secret = process.env.ADMIN_SESSION_SECRET;
  // The console admits a no-StaffMember owner only as ADMIN_USERNAME (access.ts),
  // so any other name here would just bounce to /admin/login.
  const username = process.env.ADMIN_USERNAME;

  expect(
    secret,
    "ADMIN_SESSION_SECRET must be set to run admin E2E. Load it from .env before running Playwright.",
  ).toBeTruthy();
  expect(username, "ADMIN_USERNAME must be set to run admin E2E: the app admits this owner only.").toBeTruthy();

  const issuedAt = Number(process.env.E2E_CLOCK ?? Date.now());
  const token = signSession(
    {
      username,
      role: "owner",
      permissions: OWNER_PERMISSIONS,
      // What a verified emailed code sets; without it the app refuses the
      // cookie while ADMIN_OTP_ENABLED is on.
      mfa: true,
      issuedAt,
      expiresAt: issuedAt + 8 * 60 * 60 * 1000,
    },
    secret!,
  );

  const url = new URL(baseURL ?? "http://localhost:3000");
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: COOKIE_NAME,
      value: token,
      domain: url.hostname,
      path: "/admin",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Strict",
    },
    // This state is reused by the whole admin sweep: CI and the local env
    // script set ADMIN_IDLE_MINUTES=240 so this mark outlasts it.
    adminSeenCookie(secret!, issuedAt, baseURL),
  ]);

  // Prove the cookie actually authenticates before saving it — a silently
  // invalid session would make every later spec fail with a confusing redirect.
  const page = await context.newPage();
  const response = await page.goto("/admin/dashboard/", { waitUntil: "domcontentloaded" });
  expect(response?.status(), "dashboard should not error").toBeLessThan(400);
  await expect(page).toHaveURL(/\/admin\/dashboard/);

  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  await context.storageState({ path: STATE_PATH });
  await context.close();
});
