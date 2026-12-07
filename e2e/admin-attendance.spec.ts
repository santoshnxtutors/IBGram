import { expect, test, type Locator, type Page } from "@playwright/test";

import { collectConsoleErrors, gotoAdmin } from "./helpers";

/**
 * Phase 8's attendance spec: `mark attendance at 360px; remaining sessions,
 * tutor earnings and the parent notification all update`.
 *
 * ## Why this file is called `admin-attendance.spec.ts`
 *
 * The plan names `e2e/attendance.spec.ts`. That filename does not match the
 * `admin` project's `testMatch` — `/(admin-.*|sse-stream)\.spec\.ts/` — so it
 * would have run in the `public` project instead, unauthenticated, and every
 * navigation would have landed on `/admin/login`. The suite would then have
 * reported attendance as broken when it was the test that was misconfigured.
 *
 * Renaming was chosen over extending the regex because the regex is not the
 * only gate: the `public` project carries the mirror-image
 * `testIgnore: [/admin-.*\.spec\.ts/, /sse-stream\.spec\.ts/, ...]`. Adding
 * `attendance` to `testMatch` alone would have run this file TWICE — once
 * signed in and once not — and the unauthenticated copy would have failed.
 * A rename satisfies both lists at once and changes no config.
 *
 * ## What this spec deliberately does NOT do
 *
 * **It never submits a mark.** `DATABASE_URL` on this tree is the live
 * production database, and `markAttendanceAction` is explicitly built so that
 * one submit writes all three consequences in a single transaction: the
 * package's `sessionsUsed` goes up, a tutor earnings row is posted to the
 * ledger, and a notification goes to a real family. There is no dry-run path
 * through that action and no staging database to point at, so a test that
 * marked attendance would move real money and email a real parent every time
 * CI ran.
 *
 * So the mutating half is refused, and in its place this spec asserts:
 *
 *  - the marker is **operable at 360px** — every control on screen and inside
 *    the viewport, which is the half of the plan's line that can be done
 *    properly, and the half a phone-first ops team actually depends on;
 *  - the browser **refuses to submit** a mark whose reason is under the
 *    server's 8-character floor, so the audit row can never be a blank;
 *  - the surface **names all three consequences** and says they move together;
 *  - and, as the receipt for the claim above, that **running this spec changes
 *    nothing**: the queue's counters are identical afterwards.
 *
 * What is therefore NOT verified here, and is left to
 * `src/lib/sessions/__tests__/attendance.test.ts` and the ledger integration
 * tests: that a submitted mark really does move the three numbers. Those run
 * against pure functions and a test database, which is where that assertion
 * belongs.
 */

const QUEUE = "/admin/attendance";

/** The phone floor the plan names. Hardcoded rather than imported from
 *  `admin-routes.ts`, which another change is editing — one less coupling. */
const PHONE = { width: 360, height: 740 } as const;

/** The marker form, anywhere on the page. Scoped by the one field only it has. */
function markerForm(page: Page): Locator {
  return page.locator('form:has(select[name="tutorStatus"])');
}

/**
 * Which of the three states this environment is in.
 *
 * Phase 8's tables may not exist here — the loader turns `P2021` into a
 * sentence rather than a 500 — and production may have no past classes. Both
 * are legitimate, and a test that pretended otherwise would be the fake pass
 * this suite exists to prevent.
 */
async function queueState(page: Page): Promise<"no-migration" | "empty" | "rows"> {
  if ((await page.getByRole("alert").filter({ hasText: /could not load/i }).count()) > 0) {
    return "no-migration";
  }
  return (await markerForm(page).count()) > 0 ? "rows" : "empty";
}

/** Controls whose box falls outside the phone viewport. Empty means it fits. */
async function clippedAtPhoneWidth(controls: Locator): Promise<string[]> {
  const problems: string[] = [];
  const total = await controls.count();

  for (let index = 0; index < total; index += 1) {
    const control = controls.nth(index);
    const box = await control.boundingBox();
    // No box means not rendered at this width — a separate failure, asserted
    // by the visibility checks, not silently counted as "fits".
    if (!box) continue;
    const right = box.x + box.width;
    // 1px of rounding slack, the same tolerance the render sweep allows.
    if (box.x < -1 || right > PHONE.width + 1) {
      const name =
        (await control.getAttribute("aria-label")) ??
        (await control.getAttribute("name")) ??
        (await control.textContent())?.trim() ??
        `control ${index}`;
      problems.push(`${name} spans ${Math.round(box.x)}..${Math.round(right)}px`);
    }
  }
  return problems;
}

/** The queue's three counters, as one string. The non-mutation receipt. */
async function counters(page: Page): Promise<string> {
  const value = async (label: string) =>
    (
      await page
        .locator("p", { hasText: new RegExp(`^${label}$`) })
        .first()
        .locator("xpath=following-sibling::p[1]")
        .innerText()
    ).trim();

  return [await value("In the queue"), await value("Not marked yet"), await value("Marked")].join("|");
}

test.describe("the attendance queue on a phone", () => {
  test.use({ viewport: PHONE });

  test("renders its shell and counters with no console error", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoAdmin(page, QUEUE);

    await expect(page.getByRole("heading", { level: 1, name: /^Attendance$/ })).toBeVisible();
    // The counters render even when the queue is empty, so this holds in every
    // environment state — including one where Phase 8 has not migrated.
    await expect(page.locator("p", { hasText: /^In the queue$/ }).first()).toBeVisible();
    expect(errors, `console: ${errors.join(" | ")}`).toEqual([]);
  });

  test("the table restacks into cards instead of scrolling sideways", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    if ((await queueState(page)) === "no-migration") {
      test.skip(true, "Phase 8 tables are absent here; there is no table to restack.");
    }

    // Below 768px `.ac-ledger thead` is display:none and each cell becomes a
    // labelled flex row. A visible thead means the phone layout regressed to
    // a horizontally scrolling table, which at 34rem of marker controls per
    // row would put the Mark button past the right edge of the phone.
    await expect(page.locator(".ac-ledger thead").first()).toBeHidden();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      overflow.scrollWidth - overflow.clientWidth,
      `queue overflows by ${overflow.scrollWidth - overflow.clientWidth}px at ${PHONE.width}px`,
    ).toBeLessThanOrEqual(1);
  });

  test("the filter toolbar's controls all fit inside 360px", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const toolbar = page.locator(".ac-ledger-toolbar").first();
    if ((await toolbar.count()) === 0) test.skip(true, "No toolbar rendered.");

    const clipped = await clippedAtPhoneWidth(toolbar.locator("select, input, button, a"));
    expect(clipped, `off-screen at ${PHONE.width}px: ${clipped.join("; ")}`).toEqual([]);
  });
});

test.describe("marking a class at 360px", () => {
  test.use({ viewport: PHONE });

  test("every control of the marker is on screen and inside the viewport", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const state = await queueState(page);
    if (state !== "rows") {
      test.skip(true, `Nothing to mark: queue state is "${state}". Needs one past class.`);
    }

    // `.first()` throughout: one marker per row, and a bare locator over
    // several of them is a strict-mode violation — which has bitten this
    // suite before.
    const marker = markerForm(page).first();
    await expect(marker).toBeVisible();

    const controls = {
      tutor: marker.locator('select[name="tutorStatus"]'),
      student: marker.locator('select[name="studentStatus"]'),
      note: marker.locator('input[name="note"]'),
      reason: marker.locator('input[name="reason"]'),
      submit: marker.getByRole("button", { name: /^(Mark|Correct)$/ }),
    };

    // Visible first: a control pushed out of a clipped cell has no box at all,
    // and "no box" must not read as "fits".
    for (const [name, control] of Object.entries(controls)) {
      await expect(control, `${name} is not visible at ${PHONE.width}px`).toBeVisible();
    }

    const clipped = await clippedAtPhoneWidth(marker.locator("select, input, button"));
    expect(clipped, `off-screen at ${PHONE.width}px: ${clipped.join("; ")}`).toEqual([]);

    // The one that matters most: an operator must be able to reach the button
    // that commits the mark. `scrollIntoViewIfNeeded` throws if it cannot.
    await controls.submit.scrollIntoViewIfNeeded();
  });

  test("the browser refuses to submit a mark whose reason is too short", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const state = await queueState(page);
    if (state !== "rows") test.skip(true, `Nothing to mark: queue state is "${state}".`);

    const marker = markerForm(page).first();
    const reason = marker.locator('input[name="reason"]');
    const valid = () => marker.evaluate((form: HTMLFormElement) => form.checkValidity());

    // Untouched: no reason at all, so there is nothing to write on the audit
    // row. The form must already be invalid.
    expect(await valid(), "an empty reason should block the submit").toBe(false);
    expect(await reason.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);

    // Under the server's 8-character floor. Enforcing it here as well is the
    // point: the operator is told before the round trip, not by a 422 after it.
    await reason.fill("ok");
    expect(await reason.evaluate((el: HTMLInputElement) => el.validity.tooShort)).toBe(true);
    expect(await valid(), "a 2-character reason should block the submit").toBe(false);

    await reason.fill("short");
    expect(await valid(), "a 5-character reason should block the submit").toBe(false);

    // Eight exactly — the boundary, not a comfortable margin past it.
    await reason.fill("12345678");
    expect(await valid(), "an 8-character reason is long enough").toBe(true);

    await reason.fill("Correcting the tutor's own mark after the parent called in.");
    expect(await valid()).toBe(true);

    // And then stop. Submitting here would consume a session from a real
    // family's package, post a real tutor earning and email a real parent.
    // Clearing the field leaves the form as it was found.
    await reason.fill("");
    expect(await valid()).toBe(false);
  });

  test("a class already marked offers a correction, with its own prompt", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const state = await queueState(page);
    if (state !== "rows") test.skip(true, `Nothing to mark: queue state is "${state}".`);

    const corrections = markerForm(page).filter({
      has: page.getByRole("button", { name: "Correct", exact: true }),
    });
    if ((await corrections.count()) === 0) {
      test.skip(true, "No already-marked class in the queue, so no correction to render.");
    }

    // A correction is a different act from a first mark — "the tutor said
    // present and ops changed it to absent" is the fact a billing dispute
    // turns on — so the surface has to ask a different question.
    const reason = corrections.first().locator('input[name="reason"]');
    await expect(reason).toHaveAttribute("placeholder", /correcting/i);
    await expect(reason).toHaveAttribute("minlength", "8");
  });

  test("a row leads to its class, which carries the same marker", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const state = await queueState(page);
    if (state !== "rows") test.skip(true, `Nothing to open: queue state is "${state}".`);

    // Scoped to the page body and to a CLASS link: unscoped, `.first()` found
    // the shell's own "Sessions" nav item (/admin/sessions/), which is hidden
    // in the collapsed phone navigation and can never be clicked at 360px.
    const link = page.locator('main a[href^="/admin/sessions/"]:not([href="/admin/sessions/"])').first();
    if ((await link.count()) === 0) test.skip(true, "No class link rendered.");

    await link.click();
    // The detail route is capability-gated deny-by-404, so a real id landing
    // on a 404 would mean the gate is wrong — which is why this is checked
    // with an id that exists rather than a placeholder.
    await page.waitForURL(/\/admin\/sessions\/[^/]+/);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(page.getByText("Attendance", { exact: true }).first()).toBeVisible();
    await expect(markerForm(page).first()).toBeVisible();
  });
});

test.describe("the three consequences", () => {
  test("the surface states that all three move together, or none do", async ({ page }) => {
    await gotoAdmin(page, QUEUE);

    // Not decoration. An operator about to mark a tutor absent is about to
    // cancel a class, zero an earning and message a family, and the screen has
    // to say so before the click rather than after it.
    const description = page.getByText(/remaining sessions/i).first();
    await expect(description).toBeVisible();
    await expect(description).toContainText(/earnings/i);
    await expect(description).toContainText(/notification/i);
    await expect(description).toContainText(/one transaction/i);
  });

  test("running this spec changes none of them", async ({ page }) => {
    await gotoAdmin(page, QUEUE);
    const state = await queueState(page);
    if (state === "no-migration") test.skip(true, "No counters to compare without the tables.");

    const before = await counters(page);

    // Fill a marker in full — a valid reason and a changed status, everything
    // short of the click — then leave. This is the receipt for the claim at
    // the top of the file: if any of it had committed, the counters would move.
    if (state === "rows") {
      const marker = markerForm(page).first();
      await marker.locator('select[name="studentStatus"]').selectOption("absent");
      await marker.locator('input[name="note"]').fill("Checked by the attendance E2E spec.");
      await marker.locator('input[name="reason"]').fill("End-to-end check, not a real mark.");
    }

    await gotoAdmin(page, QUEUE);
    expect(await counters(page), "the spec mutated the queue").toBe(before);
  });
});

test.describe("a missing Phase 8 migration", () => {
  test("reads as a notice, not a 500", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    const response = await page.goto(QUEUE, { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(response?.status()).toBeLessThan(400);

    if ((await queueState(page)) !== "no-migration") {
      test.skip(true, "Phase 8 has migrated here, so there is no notice to show.");
    }

    // P2021 caught by code, rendered as a sentence. The page keeps its shell
    // and its heading: one unmigrated table must not take the console down.
    await expect(page.getByRole("heading", { level: 1, name: /^Attendance$/ })).toBeVisible();
    const alert = page.getByRole("alert").filter({ hasText: /could not load/i }).first();
    await expect(alert).toContainText(/Phase 8 migration/i);
    expect(errors, `console: ${errors.join(" | ")}`).toEqual([]);
  });
});
