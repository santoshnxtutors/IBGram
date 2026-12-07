import fs from "node:fs";
import path from "node:path";
import { expect, test as setup } from "@playwright/test";

/**
 * Sign in as a tutor through the real login form and save the session.
 *
 * Unlike the admin setup, nothing here can be short-circuited by minting a
 * cookie: a tutor session is issued by the Express backend, signed with its own
 * secret, and `(dashboard)/layout.tsx` validates it by calling
 * `http://127.0.0.1:4000/api/auth/me` on every render. So the only honest way
 * in is the form, and the suite needs BOTH servers up — Next on :3000 and the
 * backend on :4000.
 *
 * The account is the one `scripts/dev-sandbox-tutor.ts` creates. If it is
 * missing, or either server is down, this file fails with the command that
 * fixes it rather than leaving every tutor spec to redirect to /login and
 * report the product as broken.
 */

const STATE_PATH = path.join(__dirname, ".auth", "tutor.json");

const EMAIL = process.env.E2E_TUTOR_EMAIL ?? "sandbox.tutor@ibgram.local";
// From .env (loaded by playwright.config.ts), never from source: the repository is public.
const PASSWORD = process.env.E2E_TUTOR_PASSWORD ?? process.env.SANDBOX_TUTOR_PASSWORD ?? "";
if (!PASSWORD) throw new Error("Set E2E_TUTOR_PASSWORD or SANDBOX_TUTOR_PASSWORD in .env to sign in as the sandbox tutor.");
const BACKEND = (process.env.BACKEND_URL ?? `http://127.0.0.1:${process.env.BACKEND_PORT ?? "4000"}`).replace(/\/$/, "");

const SANDBOX_HINT = "npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write";

setup("authenticate as tutor", async ({ page, request }) => {
  setup.setTimeout(300_000);

  // Checked before touching the form, because a backend that is simply not
  // running shows up as a generic "Authentication failed." in the UI — the one
  // error message that tells you nothing.
  let backendAnswered = false;
  try {
    await request.get(`${BACKEND}/api/auth/me`, { timeout: 15_000 });
    backendAnswered = true;
  } catch {
    backendAnswered = false;
  }
  expect(
    backendAnswered,
    `The Express backend did not answer at ${BACKEND}. Tutor E2E needs it as well as Next — start it with: npm run backend:dev`,
  ).toBe(true);

  // Recorded so a failure can name the layer that refused. Held on an object
  // rather than in two `let`s: TypeScript does not see assignments made inside
  // a listener, and would narrow a `let status: number | null` to `null`.
  const login = { status: 0, body: "" };
  page.on("response", async (response) => {
    if (!/\/api\/auth\/login/.test(response.url())) return;
    login.status = response.status();
    login.body = (await response.text().catch(() => "")).slice(0, 300);
  });

  await page.goto("/login/", { waitUntil: "domcontentloaded", timeout: 180_000 });

  const email = page.locator("#email");
  await expect(email, "the /login/ form never rendered").toBeVisible({ timeout: 90_000 });

  /**
   * Retried, not slept on. `AuthFlow` is a client component: the inputs are
   * server-rendered, but the submit handler only exists once React has
   * hydrated, and a click that lands before it submits the form natively and
   * goes nowhere. Re-filling and clicking is cheaper and steadier than
   * inventing a hydration marker the page does not have.
   */
  try {
    await expect(async () => {
      await email.fill(EMAIL);
      await page.locator("#password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign In" }).click();
      await page.waitForURL(/\/tutor\/?$/, { timeout: 60_000 });
    }).toPass({ timeout: 200_000, intervals: [1_000, 3_000, 5_000] });
  } catch {
    const diagnosis =
      login.status === 0
        ? "the form never reached /api/auth/login, so the page had not hydrated or the submit did nothing."
        : login.status === 503
          ? `/api/auth/login answered 503 — the Next proxy could not reach the backend at ${BACKEND}. Start it with: npm run backend:dev`
          : login.status >= 400
            ? `/api/auth/login answered ${login.status}: ${login.body} — if the credentials were rejected, the sandbox tutor does not exist yet: ${SANDBOX_HINT}`
            : `/api/auth/login answered ${login.status} but the dashboard never loaded. Last URL: ${page.url()}`;
    throw new Error(`Tutor sign-in failed as ${EMAIL}: ${diagnosis}`);
  }

  // Prove the session actually renders the gated shell before saving it. A
  // cookie that /api/auth/me rejects would send every later spec back to
  // /login with a confusing redirect instead of this one clear failure.
  await expect(
    page.locator('nav[aria-label="Tutor"]').first(),
    "signed in, but /tutor/ did not render the tutor shell",
  ).toBeAttached({ timeout: 90_000 });

  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  await page.context().storageState({ path: STATE_PATH });
});
