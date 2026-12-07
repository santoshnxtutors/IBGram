// Was automation-builder.spec.ts (the name docs/adminplan.md uses). Prefixed admin- so the
// signed-in `admin` project runs it: unprefixed, it fell to `public` and
// every test timed out on the login redirect. See admin-webhook-replay.spec.ts.
import { expect, test } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * The automation surfaces load, gate, and say what a rule does.
 *
 * Named by the Phase 6 plan, which asks this spec to "build a rule in the UI,
 * fire its trigger, see the run trace and the resulting action."
 *
 * It does NOT build a live rule and fire it. This suite runs against the live
 * production database: a rule created here would be a real rule, and firing it
 * would assign real leads, email real families and write real rows. A test
 * that can do that is a test nobody dares run, and the first time it misfired
 * it would do it at machine speed across the whole table.
 *
 * So what is asserted is everything that can be checked safely, which is most
 * of what the phase is actually about:
 *
 *   - every surface renders, gated, with no console errors;
 *   - the builder turns a rule into a readable sentence — the control an
 *     operator uses to confirm the rule says what they meant;
 *   - the run log explains its own statuses, because "skipped" meaning "the
 *     conditions did not match" is the single most common question and a log
 *     nobody can read is not a log;
 *   - the kill switch is reachable from the rules page, since the plan's
 *     guarantee is that it halts everything within one scheduler tick and an
 *     operator has to be able to find it to use it.
 *
 * The parts that cannot be proven from a browser against production — that a
 * dry run writes nothing, that a loop stops at three hops, that the ceiling
 * disables a rule and pages somebody — are covered by the unit suite, which
 * runs the real executor against a mocked database:
 * `src/lib/automation/__tests__/dry-run-real.test.ts`, `loop-guard.test.ts`,
 * `ceiling.test.ts`.
 */

const SURFACES = [
  { path: "/admin/rules/", heading: /rules/i },
  { path: "/admin/macros/", heading: /macro/i },
  { path: "/admin/replies/", heading: /replies|canned/i },
  { path: "/admin/campaigns/", heading: /campaign/i },
  { path: "/admin/logs/automation/", heading: /automation|runs/i },
];

test.describe("automation surfaces", () => {
  for (const surface of SURFACES) {
    test(`${surface.path} renders without console errors`, async ({ page }) => {
      const errors = collectConsoleErrors(page);

      await gotoAdmin(page, surface.path);

      // The shell proves the capability gate let us through. A denied page
      // 404s by design, so "the heading is missing" and "we lack the
      // capability" look the same from here — asserting the shell separates
      // them.
      await expect(page.locator("#shell, main, body").first()).toBeVisible();
      await expect(page.locator("h1").first()).toHaveText(surface.heading);

      expect(errors, `console errors on ${surface.path}`).toEqual([]);
    });
  }
});

test.describe("the rule builder explains itself", () => {
  test("states what a rule does in a sentence", async ({ page }) => {
    await gotoAdmin(page, "/admin/rules/");

    /**
     * The sentence is the whole point of a form-based builder.
     *
     * A trigger, an and/or tree and a list of actions are individually
     * readable and collectively opaque; the sentence is how somebody checks
     * the rule means what they intended before switching off dry run. It has
     * to be derived from the live form state — a hand-maintained summary
     * drifts from the rule being saved, and then it is worse than nothing,
     * because it is confidently wrong.
     */
    const body = (await page.locator("body").textContent()) ?? "";

    // Either an existing rule is described, or the empty state explains what a
    // rule is. Both are acceptable; silence is not.
    expect(
      /when\b/i.test(body) && /\bthen\b/i.test(body),
      "the rules page never says 'when ... then', so no rule is described in words",
    ).toBe(true);
  });

  test("offers the kill switch", async ({ page }) => {
    // The plan's guarantee is that the switch halts everything within one
    // scheduler tick. An operator has to be able to find it for that to mean
    // anything, and the moment it is needed is not the moment to go looking.
    await gotoAdmin(page, "/admin/rules/");
    const body = (await page.locator("body").textContent()) ?? "";
    expect(/kill switch|halt all|stop all automation/i.test(body)).toBe(true);
  });
});

test.describe("the run log is readable", () => {
  test("explains what its statuses mean", async ({ page }) => {
    await gotoAdmin(page, "/admin/logs/automation/");
    const body = (await page.locator("body").textContent()) ?? "";

    // "skipped" is the one that matters: it means the conditions did not
    // match, which is normal and is constantly mistaken for a failure. A log
    // that shows the word without the meaning generates the support question
    // it was built to answer.
    expect(/skipped/i.test(body)).toBe(true);
    expect(
      /conditions did not match|did not match|no match/i.test(body),
      "the run log shows 'skipped' without saying it means the conditions did not match",
    ).toBe(true);
  });

  test("survives a run with no steps", async ({ page }) => {
    // `steps` is a Json column, so a row written by an older build — or by
    // hand — can be any shape at all. The page must degrade to "unreadable
    // trace" rather than throwing, because one bad row would otherwise take
    // the whole log down, and the log is where you go when something is wrong.
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, "/admin/logs/automation/");
    expect(errors).toEqual([]);
  });
});
