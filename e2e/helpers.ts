import { createHmac } from "node:crypto";

import { expect, type Page } from "@playwright/test";

/**
 * The activity mark the console requires next to its session cookie, or it
 * signs out as idle. Mirrors sealSeen() in src/app/admin/_lib/admin-auth.ts;
 * `issuedAt` must be the one in that session's payload. Stamped with the real
 * Date.now(), never E2E_CLOCK: the server checks it against its own clock.
 */
export function adminSeenCookie(secret: string, issuedAt: number, baseURL: string | undefined) {
  const at = Date.now();
  const url = new URL(baseURL ?? "http://localhost:3000");
  return {
    name: "ibgram_admin_seen",
    value: `${at}.${createHmac("sha256", secret).update(`admin-seen:${issuedAt}:${at}`).digest("base64url")}`,
    domain: url.hostname,
    path: "/admin",
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Strict" as const,
  };
}

/**
 * Navigate to an admin route and wait until the console is actually interactive.
 *
 * `domcontentloaded` fires before React hydrates, so a keypress sent straight
 * after it lands before any listener exists — which is why the first run of the
 * palette and density specs failed. Waiting for a client-only control to be
 * attached is the cheapest honest signal that hydration has happened.
 *
 * The dev server compiles each route on first visit, so the navigation budget
 * here is deliberately generous; it is a compile wait, not a product delay.
 */
export async function gotoAdmin(page: Page, route: string): Promise<void> {
  await page.goto(route, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await waitForHydration(page);
}

/** Resolves once client components on the admin shell have mounted. */
export async function waitForHydration(page: Page): Promise<void> {
  // The palette trigger is a client component, so its presence means the React
  // bundle has run. Checked for attachment, not visibility: below 640px its
  // label is display:none, and at one point that made this helper hang on
  // mobile viewports rather than report the real failure.
  await expect(page.getByRole("button", { name: /Search anything/i })).toBeAttached({ timeout: 60_000 });

  // The density toggle sets this attribute in an effect — the last thing the
  // shell does on mount. The toggle is visually hidden below xl but the effect
  // still runs, so this works at every viewport.
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-ac-density"), null, {
    timeout: 60_000,
  });
}

/** Open the command palette by its real keyboard shortcut, once listeners exist. */
export async function openCommandPalette(page: Page) {
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Console errors worth failing on — browser noise filtered out. */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/DevTools|favicon|Download the React|Lighthouse/i.test(text)) return;
    errors.push(text);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}
