import { test as setup } from "@playwright/test";

import { ADMIN_ROUTES } from "./admin-routes";

/**
 * Compile every admin route once, before any timed test looks at one.
 *
 * `next dev` compiles a route on first request and serialises those compiles.
 * A cold route can take well over the 120s navigation budget, so the first
 * test to touch it fails on a timeout that says nothing about the page — and
 * then passes on retry, which makes the suite look flaky when it is merely
 * cold. Retries were hiding the cost rather than removing it.
 *
 * No authentication needed: an unauthenticated request still compiles the
 * route before the gate answers 404, and compiling is the whole point. Status
 * codes are deliberately ignored here; the render spec is what asserts them.
 */
setup("warm every admin route", async ({ page }) => {
  // One budget for the whole sweep rather than per route: a handful of heavy
  // routes dominate, and they are exactly the ones a per-route budget cuts off.
  setup.setTimeout(15 * 60 * 1000);

  const slow: Array<{ route: string; ms: number }> = [];

  for (const route of ADMIN_ROUTES) {
    const started = Date.now();
    try {
      await page.goto(route, { waitUntil: "commit", timeout: 170_000 });
    } catch {
      // A route that will not compile is the render spec's problem to report,
      // with its own assertions and trace. Warming must never fail the run.
    }
    const ms = Date.now() - started;
    if (ms > 10_000) slow.push({ route, ms });
  }

  if (slow.length > 0) {
    const worst = slow.sort((a, b) => b.ms - a.ms).slice(0, 8);
    console.log(
      `\ncold-compile cost (>10s):\n${worst.map((e) => `  ${Math.round(e.ms / 1000)}s  ${e.route}`).join("\n")}\n`,
    );
  }
});
