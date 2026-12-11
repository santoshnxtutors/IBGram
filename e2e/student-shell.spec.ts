import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * The student dashboard, as a person actually meets it.
 *
 * studentplan.md S0 names this file and asks it for five things:
 *
 * > all six routes render at 360/768/1440; no horizontal scroll; bottom tabs
 * > reflect the route; keyboard reaches every control; `axe` clean.
 *
 * ## Why all five are here and not one
 *
 * Each catches a different class of defect and none of them substitutes for
 * another. A page can render perfectly and still overflow at 360px. It can fit
 * 360px and still be unreachable by keyboard. It can be keyboard-reachable and
 * still fail contrast. The reason the list is five long is that four of them
 * were found in this codebase after passing the other four — the orange
 * wordmark at 2.3:1 and the `sr-only` file input with no accessible name both
 * survived 1,690 green unit tests and were caught by axe.
 *
 * ## Running it
 *
 *   npx playwright test e2e/student-shell.spec.ts
 *
 * It needs a signed-in student. Seed one first:
 *
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write
 *
 * If there is no session the spec SKIPS with that instruction rather than
 * passing — a green spec that tested nothing is worse than a red one, because
 * it gets believed.
 */

/** The seven. Every one is a destination a student is expected to learn. */
const DESTINATIONS = [
  { path: "/student/", name: "Home", heading: /hello|your classes/i },
  { path: "/student/schedule/", name: "Classes", heading: /classes/i },
  { path: "/student/resources/", name: "Resources", heading: /resources/i },
  { path: "/student/tutors/", name: "Tutors", heading: /tutors/i },
  { path: "/student/messages/", name: "Messages", heading: /messages/i },
  { path: "/student/payments/", name: "Payments", heading: /payments/i },
  { path: "/student/account/", name: "Account", heading: /account/i },
] as const;

/**
 * The four that get a bottom tab; "More" is the fifth slot and holds
 * Resources, Payments and Account (docs/designstudent.md §5).
 */
const TABS = DESTINATIONS.filter((destination) =>
  ["Home", "Classes", "Tutors", "Messages"].includes(destination.name),
);

const VIEWPORTS = [
  { label: "360 (phone)", width: 360, height: 740 },
  { label: "768 (tablet)", width: 768, height: 1024 },
  { label: "1440 (laptop)", width: 1440, height: 900 },
] as const;

/**
 * Open a student page, or skip the whole spec with the reason.
 *
 * The `(dashboard)` layout redirects to `/login` without a session, so an
 * unseeded run would otherwise assert against the login page and fail with
 * six confusing messages instead of one useful one.
 */
async function openStudent(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });

  if (/\/login/.test(page.url())) {
    test.skip(
      true,
      "Not signed in as a student. Seed and sign in first:\n" +
        "  npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write\n" +
        "  then log in as sandbox.student@ibgram.local",
    );
  }
}

test.describe("the student shell", () => {
  for (const viewport of VIEWPORTS) {
    test.describe(viewport.label, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      for (const destination of DESTINATIONS) {
        test(`${destination.name} renders and does not scroll sideways`, async ({ page }) => {
          await openStudent(page, destination.path);

          await expect(
            page.getByRole("heading", { name: destination.heading }).first(),
          ).toBeVisible({ timeout: 60_000 });

          /**
           * The defect this catches is specific and recurring: a flex child
           * without `min-w-0` refuses to shrink below its content and pushes
           * the row wider than the window. On a phone it shows up as the whole
           * page sliding under your thumb, and it is invisible at 1440.
           *
           * One pixel of slack, because sub-pixel layout rounding can produce
           * a 0.5px difference that is not a real overflow.
           */
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(
            overflow,
            `${destination.name} overflows its viewport by ${overflow}px at ${viewport.width}`,
          ).toBeLessThanOrEqual(1);
        });
      }
    });
  }

  test("the bottom tabs light the route you are on", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });

    for (const tab of TABS) {
      await openStudent(page, tab.path);

      const nav = page.getByRole("navigation", { name: "Student" }).last();
      const link = nav.getByRole("link", { name: tab.name, exact: true });
      await expect(link).toBeVisible({ timeout: 30_000 });

      /**
       * `aria-current="page"` and not a colour check.
       *
       * The colour is the sighted signal and the attribute is the one a screen
       * reader announces; asserting the attribute covers both, because the
       * component derives the colour from the same boolean. Asserting a
       * computed colour instead would pass with the attribute missing, which
       * is the half that actually matters to somebody who cannot see the bar.
       */
      await expect(link).toHaveAttribute("aria-current", "page");

      // And exactly one tab is current — two lit tabs is as wrong as none.
      const current = await nav.locator('[aria-current="page"]').count();
      expect(current, `${tab.name} lit ${current} tabs`).toBe(1);
    }
  });

  test("Resources, Payments and Account are reachable on a phone, though they have no tab", async ({ page }) => {
    // None of them has a bottom tab. If "More" does not hold them, they are simply
    // unreachable on a phone — the bug that rule invites and the reason this
    // test exists.
    await page.setViewportSize({ width: 360, height: 740 });
    await openStudent(page, "/student/");

    await page.getByRole("group").filter({ hasText: /more/i }).first().click();
    // By prefix: Resources is named "Resources, coming soon" until it is built.
    for (const name of ["Resources", "Payments", "Account"]) {
      await expect(page.getByRole("link", { name: new RegExp(`^${name}\\b`) })).toBeVisible({ timeout: 15_000 });
    }
  });

  test("the keyboard reaches every control on Home", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openStudent(page, "/student/");
    await expect(page.getByRole("heading").first()).toBeVisible({ timeout: 60_000 });

    /**
     * Walk the page with Tab and record what receives focus.
     *
     * The failure this catches is a control built from a `div` with an
     * `onClick` — it looks and behaves correctly with a mouse and is simply
     * absent to anybody using a keyboard. Counting focus stops is the only
     * way to see it from outside.
     */
    const reached = new Set<string>();
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null;
        // <nextjs-portal> is `next dev`'s own indicator (CI runs dev too); it
        // is not in a production page, so it is not one of ours to judge.
        if (!node || node === document.body || node.tagName === "NEXTJS-PORTAL") return null;
        return `${node.tagName.toLowerCase()}:${(node.textContent ?? "").trim().slice(0, 40)}`;
      });
      if (where) reached.add(where);
    }

    expect(reached.size, "the keyboard barely moves on this page").toBeGreaterThan(8);

    // Every focus stop must be a real control, never a bare div or span.
    for (const stop of reached) {
      const tag = stop.split(":")[0];
      expect(
        ["a", "button", "input", "select", "textarea", "summary", "details"].includes(tag!),
        `focus landed on <${tag}> — a control must be a real element, not a clickable div`,
      ).toBe(true);
    }
  });

  test("the focus ring is actually visible where focus lands", async ({ page }) => {
    // A focus ring removed by `outline: none` with nothing in its place is the
    // commonest way a keyboard-reachable page becomes keyboard-unusable: you
    // can move, but you cannot see where you are.
    await page.setViewportSize({ width: 1440, height: 900 });
    await openStudent(page, "/student/");

    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");

    const visible = await page.evaluate(() => {
      const node = document.activeElement as HTMLElement | null;
      if (!node) return false;
      const style = getComputedStyle(node);
      const ring = style.boxShadow !== "none" && style.boxShadow !== "";
      const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth || "0") > 0;
      return ring || outline;
    });
    expect(visible, "the focused control shows no ring or outline").toBe(true);
  });

  for (const destination of DESTINATIONS) {
    test(`${destination.name} is clean under axe`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openStudent(page, destination.path);
      await expect(page.getByRole("heading").first()).toBeVisible({ timeout: 60_000 });

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();

      /**
       * Reported in full rather than as a count.
       *
       * "3 violations" sends you back to the browser to find out which; the
       * rule id, the help text and the selector put the fix in the failure
       * message. Both of the real failures found on this codebase — the
       * 2.3:1 wordmark and the unnamed file input — were one line each once
       * the selector was known.
       */
      const detail = results.violations
        .map(
          (violation) =>
            `  [${violation.id}] ${violation.help}\n` +
            violation.nodes.map((node) => `      ${node.target.join(" ")}`).join("\n"),
        )
        .join("\n");

      expect(detail, `${destination.name} has accessibility violations:\n${detail}`).toBe("");
    });
  }
});
