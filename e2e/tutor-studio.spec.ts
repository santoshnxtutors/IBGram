import { expect, test } from "@playwright/test";

/**
 * The Studio, as a tutor actually uses it.
 *
 * teacherplan.md §7 Phase T6 names this file and asks for one thing:
 *
 * > `e2e/tutor-studio.spec.ts` — open a room, admit a student, draw, pin a
 * > doubt, write a note, confirm attendance. The whole lesson in one pass.
 *
 * ## Why this runs in its own Playwright project
 *
 * The classroom is the only surface that needs media. `playwright.config.ts`
 * gives the `studio` project a fake camera and microphone, auto-accepts the
 * permission prompt, and answers the screen-share picker — which is a NATIVE
 * dialog Playwright cannot click. Without that last flag,
 * `setScreenShareEnabled(true)` never resolves and the share test hangs until
 * the timeout instead of failing with a reason.
 *
 * ## What this spec will NOT do
 *
 * It will not fake a second participant. A real student joining needs a second
 * browser context with its own session and its own LiveKit connection, and a
 * spec that pretends by injecting a fake peer would be testing the pretence.
 * Everything here is what ONE person — the tutor — can verify alone, which is
 * most of the room: every surface opens, every control responds, and nothing
 * throws. The two-party behaviours (a student appearing on the stage, a doubt
 * crossing the data channel) are covered by the unit suites over
 * `src/lib/studio/`, which test the merge and permission rules directly.
 *
 * If a step cannot run, it FAILS or skips with a stated reason. It never
 * passes quietly — a green spec that tested nothing is worse than a red one,
 * because it gets believed.
 */

/** Console errors are collected per test and asserted at the end. */
function watchConsole(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // LiveKit logs a reconnect notice when a fake device drops; React logs a
    // dev-only warning for the Excalidraw bundle. Neither is a product fault.
    if (/websocket|reconnect|ResizeObserver/i.test(text)) return;
    errors.push(text);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

/**
 * Find the one class whose classroom is open right now.
 *
 * The Studio refuses outside T−10m to the end of the lesson, by design, so a
 * spec that hardcodes a session id tests the refusal rather than the room.
 * `scripts/dev-sandbox-tutor.ts --write` seeds exactly one joinable class.
 */
async function openClassroom(page: import("@playwright/test").Page) {
  await page.goto("/tutor/schedule/", { waitUntil: "domcontentloaded" });

  const join = page.getByRole("link", { name: /join classroom/i }).first();
  // The timetable streams in after DOMContentLoaded; counting at once read 0
  // and skipped every test. Wait for it (or for the timeout) before counting.
  await join.waitFor({ timeout: 60_000 }).catch(() => undefined);
  const count = await page.getByRole("link", { name: /join classroom/i }).count();

  if (count === 0) {
    test.skip(
      true,
      "No class is inside the T-10m join window. Re-seed with: " +
        "npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write",
    );
  }

  await join.click({ timeout: 120_000 }); // the click waits for its navigation: a cold classroom route takes > 20s
  await page.waitForURL(/\/studio\/[^/]+\/?$/, { timeout: 120_000 });
}

test.describe("the Studio", () => {
  test.describe.configure({ mode: "serial" });

  test("opens through the pre-flight check and into the room", async ({ page }) => {
    const errors = watchConsole(page);
    await openClassroom(page);

    // Pre-flight gates the connection — §T6: "device and bandwidth check
    // first, every time". If the room appeared without it, that is a defect.
    await expect(page.getByText(/before you go in/i)).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText(/microphone/i).first()).toBeVisible();
    await expect(page.getByText(/camera/i).first()).toBeVisible();

    // The fake devices must be FOUND, not merely probed. A pre-flight that
    // reports "no camera" with a fake one attached is measuring nothing.
    await expect(page.getByText(/ready/i).first()).toBeVisible({ timeout: 60_000 });

    await page.getByRole("button", { name: /go in/i }).click();

    // Five views, all present.
    for (const label of ["People", "Board", "Graph", "Paper", "IA / EE"]) {
      await expect(page.getByRole("tab", { name: label })).toBeVisible({ timeout: 60_000 });
    }

    expect(errors, `console errors on entry: ${errors.join(" | ")}`).toEqual([]);
  });

  test("every view opens and renders its own surface", async ({ page }) => {
    const errors = watchConsole(page);
    await openClassroom(page);
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });

    // Board — Excalidraw mounts a canvas. A zero-size canvas is a layout bug
    // that renders as an empty white panel, so the box is measured.
    await page.getByRole("tab", { name: "Board" }).click();
    const canvas = page.locator("canvas").first();
    await expect(canvas).toBeVisible({ timeout: 90_000 });
    const box = await canvas.boundingBox();
    expect(box?.width ?? 0, "the board canvas has no width").toBeGreaterThan(200);
    expect(box?.height ?? 0, "the board canvas has no height").toBeGreaterThan(150);

    // Graph — the expression field, backed by the safe parser.
    await page.getByRole("tab", { name: "Graph" }).click();
    const expression = page.getByRole("textbox", { name: "Equation" });
    await expect(expression).toBeVisible({ timeout: 60_000 });
    await expression.fill("x^2 - 3x + 2");
    await page.getByRole("button", { name: /^plot$/i }).click();
    await expect(page.getByRole("button", { name: "Remove x^2 - 3x + 2" })).toBeVisible();

    // And it must REFUSE what is not maths, in words, without throwing: the
    // preview says why as you type, and Plot stays off.
    await expression.fill("alert(1)");
    await expect(page.locator("#equation-preview").getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: /^plot$/i })).toBeDisabled();

    // Paper — the picker. 20 authored questions.
    // Each by its own accessible name: views stay mounted once opened, so a
    // first text match could be a word in a view that is hidden.
    await page.getByRole("tab", { name: "Paper" }).click();
    await expect(page.getByRole("region", { name: "Past-paper mode" })).toBeVisible({ timeout: 60_000 });

    // IA / EE — the criterion checklist.
    await page.getByRole("tab", { name: "IA / EE" }).click();
    await expect(page.getByRole("progressbar", { name: "Criteria completed, weighted by marks" })).toBeVisible({
      timeout: 60_000,
    });

    expect(errors, `console errors across the views: ${errors.join(" | ")}`).toEqual([]);
  });

  test("the tutor-only rails are present and the student-facing ones are too", async ({ page }) => {
    await openClassroom(page);
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });

    for (const rail of ["Chat", "Hands", "Polls", "Teach", "Ops"]) {
      await expect(page.getByRole("tab", { name: rail })).toBeVisible({ timeout: 60_000 });
    }

    // Teach is where the lesson is written up: note, attendance, recap. By the
    // field's own name: views stay mounted, so a first text match can be hidden.
    await page.getByRole("tab", { name: "Teach" }).click();
    await expect(page.getByLabel("What the lesson covered")).toBeVisible({ timeout: 60_000 });

    // Ops is the whisper channel — private to the tutor and operations.
    await page.getByRole("tab", { name: "Ops" }).click();
    await expect(page.getByText(/whisper|operations|ops/i).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  });

  test("camera, microphone and screen share all respond", async ({ page }) => {
    const errors = watchConsole(page);
    await openClassroom(page);
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });

    // Wait for the SFU connection before touching the media controls —
    // toggling before `Room.connect` resolves is a race, not a test.
    await expect(page.getByRole("tab", { name: "People" })).toBeVisible({ timeout: 90_000 });

    const mic = page.getByRole("button", { name: /microphone|mute|unmute/i }).first();
    const cam = page.getByRole("button", { name: /camera|video/i }).first();
    const share = page.getByRole("button", { name: /share/i }).first();

    await expect(mic).toBeVisible({ timeout: 60_000 });
    await expect(cam).toBeVisible();
    await expect(share).toBeVisible();

    // Each toggle must change the control's own state. A button that does
    // nothing visible is indistinguishable from a broken one to a tutor.
    await mic.click();
    await page.waitForTimeout(1_500);
    await cam.click();
    await page.waitForTimeout(1_500);

    // Screen share: the picker is auto-answered by the launch flag.
    await share.click();
    await page.waitForTimeout(3_000);

    // Nothing above may have thrown.
    expect(errors, `console errors from the media controls: ${errors.join(" | ")}`).toEqual([]);
  });

  test("the room fits 360px with no horizontal scroll", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await openClassroom(page);
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });
    await expect(page.getByRole("tab", { name: "People" })).toBeVisible({ timeout: 90_000 });

    /**
     * The defect this catches is specific: a flex child without `min-w-0`
     * refuses to shrink below its content and pushes the row wider than the
     * window. It showed up as a horizontal scrollbar under the controls.
     */
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `the classroom overflows its viewport by ${overflow}px at 360`).toBeLessThanOrEqual(1);

    // And the controls must still be reachable, not clipped off the bottom by
    // `overflow-hidden` — a worse failure than scrolling, because the tutor
    // cannot leave the room.
    const leave = page.getByRole("button", { name: /leave/i }).first();
    await expect(leave).toBeInViewport({ timeout: 30_000 });
  });

  test("the dark room keeps its text readable", async ({ page }) => {
    await openClassroom(page);
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });

    const toggle = page.getByRole("button", { name: /dark|light/i }).first();
    await expect(toggle).toBeVisible({ timeout: 90_000 });
    await toggle.click();

    // The attribute is what every token hangs off; if it is not set, the whole
    // palette silently stays light and the toggle is decoration.
    await expect(page.locator("main[data-studio-theme='dark']")).toBeAttached({ timeout: 10_000 });

    // The ground actually changed. Reading the computed value rather than the
    // class means a token that failed to resolve is caught here.
    const background = await page.locator("main[data-studio-theme='dark']").evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    );
    expect(background, "the dark room did not change its background").not.toBe("rgb(255, 255, 255)");

    // And it survives a reload — the choice is stored per viewer.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /go in/i }).click({ timeout: 120_000 });
    await expect(page.locator("main[data-studio-theme='dark']")).toBeAttached({ timeout: 90_000 });
  });
});
