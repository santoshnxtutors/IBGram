import path from "node:path";
import { existsSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

/**
 * One lesson, two people, one browser session each.
 *
 * adminplan.md Phase 11 names this file and asks for one thing:
 *
 * > a tutor and a student join, draw on the board, the student reconnects and
 * > sees the same board, the tutor marks a doubt, and it lands in homework.
 * > At 360px as well as desktop.
 *
 * ## Why this spec had to exist, and why `tutor-studio.spec.ts` is not enough
 *
 * That file says so itself: *"It will not fake a second participant. A real
 * student joining needs a second browser context with its own session and its
 * own LiveKit connection, and a spec that pretends by injecting a fake peer
 * would be testing the pretence."* Everything it covers is what ONE person
 * can verify alone.
 *
 * But almost everything interesting in a classroom is two-party. The
 * admission gate only has meaning when somebody is held at the door. The
 * board's catch-up protocol only has meaning when a second peer arrives after
 * the first stroke — that bug shipped, and it shipped because a diff-only
 * protocol is invisible with one browser open: the tutor sees their own
 * strokes perfectly. A doubt crossing the data channel has no sender and no
 * receiver with one context.
 *
 * So this file opens two real contexts, with two real sessions, connecting to
 * the real SFU. It is slow and it is the only thing that tests the product as
 * a lesson rather than as a page.
 *
 * ## What it needs
 *
 *   npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write
 *   npm run build && npm run start        # NOT next dev
 *   npm run backend:dev                   # in a second terminal
 *   npx playwright test --project=studio e2e/studio.spec.ts
 *
 * Both sandbox accounts must be in the SAME class. If they are not, this
 * SKIPS with that instruction rather than passing — a green spec that tested
 * nothing is worse than a red one, because it gets believed.
 */

const TUTOR_STATE = path.join(__dirname, ".auth", "tutor.json");
const STUDENT_STATE = path.join(__dirname, ".auth", "student.json");

/** Generous: two SFU connections, a 1MB Excalidraw chunk, and a real network. */
const CONNECT_MS = 120_000;
const PHONE = { width: 360, height: 740 };

function requireStates(): void {
  for (const [who, file] of [
    ["tutor", TUTOR_STATE],
    ["student", STUDENT_STATE],
  ] as const) {
    if (!existsSync(file)) {
      test.skip(
        true,
        `No saved ${who} session at ${file}. Run the ${who} auth setup first:\n` +
          `  npx playwright test --project=${who === "tutor" ? "tutor-setup" : "student-setup"}`,
      );
    }
  }
}

/**
 * Find the class whose classroom is open right now, from the tutor's side.
 *
 * The Studio refuses outside T−10m to the end of the lesson BY DESIGN, so a
 * spec that hardcodes a session id tests the refusal rather than the room.
 * Both sandbox scripts seed exactly one joinable class.
 */
async function findOpenClass(page: Page): Promise<string> {
  await page.goto("/tutor/schedule/", { waitUntil: "domcontentloaded", timeout: CONNECT_MS });

  const join = page.getByRole("link", { name: /join classroom/i }).first();
  // The timetable streams in after DOMContentLoaded; counting at once read 0
  // and skipped every test. Wait for it (or for the timeout) before counting.
  await join.waitFor({ timeout: 60_000 }).catch(() => undefined);
  if ((await page.getByRole("link", { name: /join classroom/i }).count()) === 0) {
    test.skip(
      true,
      "No class is inside the T-10m join window. Re-seed both sandboxes:\n" +
        "  npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write\n" +
        "  npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write",
    );
  }

  await join.click({ timeout: CONNECT_MS }); // the click waits for its navigation: a cold classroom route takes > 20s
  await page.waitForURL(/\/studio\/[^/]+\/?$/, { timeout: CONNECT_MS });

  const id = /\/studio\/([^/?#]+)/.exec(page.url())?.[1];
  expect(id, "could not read a session id out of the classroom URL").toBeTruthy();
  return id!;
}

/** Through the pre-flight and into the room. */
async function goIn(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: /go in/i });
  await expect(button).toBeVisible({ timeout: CONNECT_MS });
  await button.click();
  await expect(page.getByRole("tab", { name: "Board" })).toBeVisible({ timeout: CONNECT_MS });
}

/**
 * After a reload in the middle of the lesson: straight back into the room. The
 * tab went through the pre-flight already, and a second one would be a check
 * nobody reads standing between a student and the lesson they just dropped
 * out of.
 */
async function backIn(page: Page): Promise<void> {
  await expect(page.getByRole("tab", { name: "Board" })).toBeVisible({ timeout: CONNECT_MS });
  await expect(page.getByRole("button", { name: /^go in/i })).toHaveCount(0);
}

/**
 * Draw one stroke on the open board.
 *
 * Mouse events on the canvas, not an injected element: Excalidraw builds its
 * scene from pointer input, and pushing an element into its state directly
 * would skip the `onChange` that publishes the diff — which is the only part
 * of this that is ours to get wrong.
 */
async function drawOnBoard(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Board" }).click();
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: CONNECT_MS });

  const box = await canvas.boundingBox();
  expect(box, "the board canvas has no box to draw in").not.toBeNull();

  // Excalidraw opens on the selection tool, and a drag with it draws nothing.
  // Its tool radios are `pointer-events: none` under their labels, so the
  // click is dispatched rather than aimed.
  await page.getByTestId("toolbar-freedraw").first().dispatchEvent("click");

  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;

  await page.mouse.move(x - 80, y - 40);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 40, { steps: 12 });
  await page.mouse.up();
}

/** How many elements the board holds, read from Excalidraw's own canvas. */
async function strokeCount(page: Page): Promise<number> {
  await page.getByRole("tab", { name: "Board" }).click();
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: CONNECT_MS });
  // Found 9 Dec: at 360x740 the board had a height of 0, so a student on a
  // phone saw no board at all. Said plainly, not as a getImageData error.
  expect((await canvas.boundingBox())?.height ?? 0, "the board has no height to show").toBeGreaterThan(150);

  /**
   * Measured as ink on the canvas rather than by reading Excalidraw's
   * internal state, which is not on `window` and would make this a test of a
   * private API.
   *
   * Ink is a pixel darker than any paper: the pen is Excalidraw's #1e1e1e.
   * The board opens on graph paper, so "differs from the corner pixel" counted
   * the grid's lines and read a blank page as drawn on. Dark mode is a CSS
   * filter over the same pixels, so it reads the same. Crude, and exactly as
   * strong as the claim being made: something was drawn and it arrived.
   */
  return canvas.evaluate((node) => {
    const element = node as HTMLCanvasElement;
    const context = element.getContext("2d", { willReadFrequently: true });
    if (!context) return -1;
    const { data } = context.getImageData(0, 0, element.width, element.height);
    let ink = 0;
    // Every 40th pixel: enough to see a stroke, cheap enough not to time out
    // on a 2000x1200 canvas.
    for (let at = 0; at < data.length; at += 160) {
      if (data[at + 3] > 0 && Math.max(data[at], data[at + 1], data[at + 2]) < 128) ink += 1;
    }
    return ink;
  });
}

/**
 * The student in the class, in their own browser: let in at the door if the
 * door holds them (admission is kept for the rest of the class), then through
 * the pre-flight. Close the returned context when done.
 */
async function studentIn(browser: Browser, tutor: Page, sessionId: string) {
  const context = await browser.newContext({ storageState: STUDENT_STATE });
  const studentPage = await context.newPage();
  await studentPage.goto(`/studio/${sessionId}/`, { waitUntil: "domcontentloaded", timeout: CONNECT_MS });
  if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
    await tutor.getByRole("tab", { name: "Hands" }).click();
    await tutor.getByRole("button", { name: /admit|let in/i }).first().click();
  }
  await goIn(studentPage).catch(() => {});
  return { context, studentPage };
}

/** Nothing wider than 360px, and Leave still on screen. */
async function fitsThePhone(target: Page, who: string): Promise<void> {
  const overflow = await target.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `the ${who}'s classroom overflows by ${overflow}px at 360`).toBeLessThanOrEqual(1);

  // Clipped off the bottom by an `overflow-hidden` is worse than scrolling,
  // because the person cannot get out of the room.
  await expect(target.getByRole("button", { name: /leave/i }).first()).toBeInViewport({ timeout: 30_000 });
}

test.describe("one lesson, two people", () => {
  // Not serial: a serial group re-runs EVERY test when one fails, and the HELD
  // test cannot pass twice in one room (admission is permanent by design), so
  // any later flake failed it too. One worker still runs these in order.
  test.describe.configure({ mode: "default", timeout: 600_000 });

  let student: BrowserContext | null = null;

  test.afterAll(async () => {
    await student?.close();
  });

  test("the student is HELD at the door until the tutor admits them", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);

    student = await browser.newContext({ storageState: STUDENT_STATE });
    const studentPage = await student.newPage();
    await studentPage.goto(`/studio/${sessionId}/`, {
      waitUntil: "domcontentloaded",
      timeout: CONNECT_MS,
    });

    /**
     * THE child-safety assertion in this file.
     *
     * Before the admission gate was enforced in the token, a student who
     * opened this link was connected to the SFU with `canPublish` BEFORE the
     * tutor admitted them: they could see the tutor, hear the tutor and
     * unmute, while their own screen said "Waiting to come in". The caption
     * was the only thing holding the door.
     *
     * So this asserts BOTH halves: that they see the waiting room, and that
     * they do NOT have the room. A spec that only checked for the waiting
     * text would have passed against the broken version.
     */
    await expect(studentPage.getByText(/waiting to come in/i)).toBeVisible({ timeout: CONNECT_MS });
    await expect(studentPage.getByRole("tab", { name: "Board" })).toHaveCount(0);
    await expect(studentPage.getByRole("button", { name: /unmute|mute/i })).toHaveCount(0);

    // The tutor is told somebody is there — a door that locks and a doorbell
    // that does not ring is worse than no lock.
    // Asserted on the admit control, not on the word "waiting": the queue's own
    // heading is "Waiting to come in", so a text match passed with nobody in it.
    await page.getByRole("tab", { name: "Hands" }).click();
    const letIn = page.getByRole("button", { name: /admit|let in/i }).first();
    await expect(letIn).toBeVisible({ timeout: 60_000 });

    // Admit, and the student's page moves on BY ITSELF — to the pre-flight,
    // which §T6 requires on every entry — and from there into the room.
    await letIn.click();
    await goIn(studentPage);
  });

  test("a stroke drawn before the student arrived still reaches them", async ({ page, browser }) => {
    /**
     * The catch-up protocol, which is the bug this test exists for.
     *
     * `onChange` only ever published `changedSince(elements, sent)` — a diff
     * against what THIS peer last sent — so strokes already on the tutor's
     * board were never re-sent to anybody. A student who opened the Board
     * after the first stroke saw a blank canvas and stayed blank for the whole
     * lesson, and neither person was told their boards differed.
     *
     * It is invisible with one browser open: the tutor sees their own strokes
     * perfectly. The order here is the test — draw FIRST, join SECOND.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    await drawOnBoard(page);

    // The board repaints on the next frame (EXCALIDRAW_THROTTLE_RENDER), so poll.
    await expect
      .poll(() => strokeCount(page), { message: "the tutor's own stroke did not render", timeout: 30_000 })
      .toBeGreaterThan(0);

    const late = await browser.newContext({ storageState: STUDENT_STATE });
    try {
      const studentPage = await late.newPage();
      await studentPage.goto(`/studio/${sessionId}/`, {
        waitUntil: "domcontentloaded",
        timeout: CONNECT_MS,
      });

      if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        await page.getByRole("tab", { name: "Hands" }).click();
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(studentPage).catch(() => {
        /* already in — the pre-flight only shows on a cold entry */
      });

      await expect(async () => {
        expect(await strokeCount(studentPage)).toBeGreaterThan(0);
      }).toPass({ timeout: 90_000, intervals: [2_000, 4_000, 6_000] });
    } finally {
      await late.close();
    }
  });

  test("a reconnect on a phone does not lose the board, and does not re-queue the student", async ({
    page,
    browser,
  }) => {
    /**
     * Two rules in one reload, because they fail together.
     *
     * A student whose connection drops mid-lesson must come back to the same
     * board — and must NOT be put back on the doorstep, which would need the
     * tutor to admit them again every time a train went through a tunnel.
     * The admit record survives precisely so that does not happen.
     *
     * The student is on a 360px phone and the tutor on a laptop, which is how
     * most of these lessons run: the tutor's stroke lands outside the phone's
     * view unless the board fits itself to what arrives (found 9 Dec). This
     * used to be `student-studio.spec.ts`; as its own file it sorted first and
     * admitted the student before the HELD test above could see the door.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    await drawOnBoard(page);

    const context = await browser.newContext({ storageState: STUDENT_STATE, viewport: PHONE });
    try {
      const studentPage = await context.newPage();
      await studentPage.goto(`/studio/${sessionId}/`, {
        waitUntil: "domcontentloaded",
        timeout: CONNECT_MS,
      });
      if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        await page.getByRole("tab", { name: "Hands" }).click();
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(studentPage).catch(() => {});
      await expect(studentPage.getByRole("tab", { name: "Board" })).toBeVisible({
        timeout: CONNECT_MS,
      });
      await fitsThePhone(studentPage, "student");

      // The stroke drawn before they arrived reaches the phone (the catch-up).
      await expect(async () => {
        expect(await strokeCount(studentPage)).toBeGreaterThan(0);
      }).toPass({ timeout: 90_000, intervals: [2_000, 4_000, 6_000] });

      // The drop.
      await studentPage.reload({ waitUntil: "domcontentloaded", timeout: CONNECT_MS });

      // No second admission. If this fails, every flaky connection becomes a
      // tutor interruption.
      await expect(studentPage.getByText(/waiting to come in/i)).toHaveCount(0, { timeout: 30_000 });

      await backIn(studentPage);
      await expect(async () => {
        expect(await strokeCount(studentPage)).toBeGreaterThan(0);
      }).toPass({ timeout: 90_000, intervals: [2_000, 4_000, 6_000] });
      await fitsThePhone(studentPage, "student");
    } finally {
      await context.close();
    }
  });

  test("a doubt the student pins reaches their homework record with the board behind it", async ({
    page,
    browser,
  }) => {
    /**
     * §5.7.7's loop end to end: the student pins (rail key D), the tutor takes
     * it into homework from the in-room note as the `• ` line `doubtLine`
     * writes, shares the note, and the student's class record shows the doubt
     * with the board as it was when it was pinned.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    await drawOnBoard(page);

    const context = await browser.newContext({ storageState: STUDENT_STATE });
    try {
      const studentPage = await context.newPage();
      await studentPage.goto(`/studio/${sessionId}/`, { waitUntil: "domcontentloaded", timeout: CONNECT_MS });
      if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        await page.getByRole("tab", { name: "Hands" }).click();
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(studentPage).catch(() => {});

      const doubt = `why does the sign flip ${Date.now()}`;
      await studentPage.locator("body").click({ position: { x: 5, y: 5 } });
      await studentPage.keyboard.press("d");
      await studentPage.getByLabel("Pin a doubt").fill(doubt);
      await studentPage.getByRole("button", { name: "Pin", exact: true }).click();

      await page.keyboard.press("n");
      await page.getByLabel("What the lesson covered").fill("Integration by parts, signs");
      // By role: React 19 makes a filled textarea's text part of its label's name.
      await page.getByRole("textbox", { name: /^Homework/ }).fill(`From the doubt you pinned in class:\n• ${doubt}`);
      await page.getByLabel("Share the topics and homework with the family").check();
      await page.getByRole("button", { name: "Save the note" }).click();
      await expect(page.getByRole("button", { name: "Save the note" })).toBeEnabled({ timeout: 30_000 });

      await studentPage.goto(`/student/schedule/${sessionId}/`, { waitUntil: "domcontentloaded", timeout: CONNECT_MS });
      await expect(studentPage.getByText(doubt, { exact: false }).first()).toBeVisible({ timeout: 30_000 });
      await expect(studentPage.getByRole("button", { name: "Show the board when this was pinned" }).first()).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("the tutor confirms attendance from the room, and the server keeps it", async ({ page, browser }) => {
    /**
     * The end of the lesson, from inside it: the Teach rail's "Mark attendance"
     * reads who the room saw, and one tap records a mark. Asserted on the
     * button's own word — "· recorded", which comes back from the server's
     * `marked` — and again after a reload, because a mark only the page
     * remembered would leave the family's package and the tutor's earnings
     * untouched while the screen said otherwise.
     *
     * "Present" is pressed rather than whatever is suggested: a student who
     * joined a minute ago has too little connected time for the room to
     * suggest anything but a guess, and this checks the confirmation, not the
     * proposal (`room-attendance.test.ts` pins that).
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);

    const context = await browser.newContext({ storageState: STUDENT_STATE });
    try {
      const studentPage = await context.newPage();
      await studentPage.goto(`/studio/${sessionId}/`, { waitUntil: "domcontentloaded", timeout: CONNECT_MS });
      if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        await page.getByRole("tab", { name: "Hands" }).click();
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(studentPage).catch(() => {});

      const openMarking = async () => {
        await page.locator("body").click({ position: { x: 5, y: 5 } });
        await page.keyboard.press("n");
        const marking = page.getByRole("region", { name: "Mark attendance" });
        await expect(marking).toBeVisible({ timeout: 30_000 });
        return marking;
      };

      const present = (await openMarking()).getByRole("button", { name: /^Present/ }).first();
      await expect(present).toBeVisible({ timeout: 30_000 });
      await present.click();
      await expect(present).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
      await expect(present).toContainText("recorded");

      // Kept by the server, not the page.
      await page.reload({ waitUntil: "domcontentloaded", timeout: CONNECT_MS });
      await backIn(page);
      await expect((await openMarking()).getByRole("button", { name: /^Present · recorded/ }).first()).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await context.close();
    }
  });

  test("the whole room fits 360px for both people at once", async ({ page, browser }) => {
    requireStates();
    await page.setViewportSize(PHONE);
    const sessionId = await findOpenClass(page);
    await goIn(page);

    const context = await browser.newContext({ storageState: STUDENT_STATE, viewport: PHONE });
    try {
      const studentPage = await context.newPage();
      await studentPage.goto(`/studio/${sessionId}/`, {
        waitUntil: "domcontentloaded",
        timeout: CONNECT_MS,
      });
      if (await studentPage.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        // At phone size the Hands tab is inside the closed chat sheet; "Let in" is in the lobby above the stage.
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(studentPage).catch(() => {});

      await fitsThePhone(page, "tutor");
      await fitsThePhone(studentPage, "student");
    } finally {
      await context.close();
    }
  });

  test("the class goes where the tutor goes, and a student who reloads is told the graph", async ({
    page,
    browser,
  }) => {
    /**
     * The tutor's tab and the graph are only in the tutor's browser: nothing
     * on the server holds them. So a student who arrives, or reloads, after
     * the tutor turned to the Graph and plotted must be told both by the
     * tutor's room (`useRetell`), or they sit on the faces with no curve.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    try {
      await page.getByRole("tab", { name: "Graph" }).click();
      await expect(studentPage.getByRole("tab", { name: "Graph" })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });

      await page.getByLabel("Equation").fill("7x");
      await page.getByRole("button", { name: "Plot", exact: true }).click();
      await expect(studentPage.getByText("7x", { exact: true })).toBeVisible({ timeout: 30_000 });

      await studentPage.reload({ waitUntil: "domcontentloaded", timeout: CONNECT_MS });
      await backIn(studentPage);
      await expect(studentPage.getByRole("tab", { name: "Graph" })).toHaveAttribute("aria-selected", "true", {
        timeout: 60_000,
      });
      await expect(studentPage.getByText("7x", { exact: true })).toBeVisible({ timeout: 30_000 });

      await page.getByRole("tab", { name: "Board" }).click();
      await expect(studentPage.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });
    } finally {
      await context.close();
    }
  });

  test("a hand raised from the bar reaches the tutor, and comes down", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    try {
      await page.getByRole("tab", { name: /^Hands/ }).click();
      const takeDown = page.getByRole("button", { name: /^Take .+'s hand down$/ });

      await studentPage.getByRole("button", { name: "Raise hand", exact: true }).first().click();
      await expect(takeDown).toBeVisible({ timeout: 30_000 });
      await expect(studentPage.getByRole("button", { name: "Lower hand", exact: true }).first()).toBeVisible();

      await studentPage.getByRole("button", { name: "Lower hand", exact: true }).first().click();
      await expect(takeDown).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText("Nobody has a hand up.")).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("Undo on a new page takes back that page's stroke, and never brings the last page's", async ({ page }) => {
    /**
     * Excalidraw keeps one history for the canvas, and the room swaps pages
     * into that one canvas. Without the history cleared at each turn, Undo on
     * a fresh page put the previous page's strokes onto it, for the whole
     * class. One person is enough to see it.
     */
    requireStates();
    await findOpenClass(page);
    await goIn(page);
    await drawOnBoard(page);
    await expect.poll(() => strokeCount(page), { timeout: 30_000 }).toBeGreaterThan(0);

    await page.getByTitle("Add a blank page").click();
    await expect.poll(() => strokeCount(page), { timeout: 30_000 }).toBe(0);
    await drawOnBoard(page);
    await expect.poll(() => strokeCount(page), { timeout: 30_000 }).toBeGreaterThan(0);

    // strokeCount clicks the Board tab; a drag on the canvas puts focus back here, where Excalidraw hears keys.
    await page.locator(".excalidraw-container").first().focus();
    for (let press = 0; press < 3; press += 1) await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => strokeCount(page), { timeout: 30_000 }).toBe(0);

    await page.getByRole("tab", { name: /^Page 1,/ }).click();
    await expect.poll(() => strokeCount(page), { timeout: 30_000 }).toBeGreaterThan(0);
  });

  test("microphone and camera chosen off before going in are off in the room", async ({ page }) => {
    requireStates();
    await findOpenClass(page);
    await expect(page.getByRole("heading", { name: /how you go in/i })).toBeVisible({ timeout: CONNECT_MS });
    // The word is the state, as on the bar's Mute and Unmute: there is no pressed state to read.
    for (const kind of ["Microphone", "Camera"]) {
      const on = page.getByRole("button", { name: `${kind} on`, exact: true });
      if (await on.count()) await on.click();
      await expect(page.getByRole("button", { name: `${kind} off`, exact: true })).toBeVisible();
    }
    await goIn(page);
    // "Unmute" is what the bar says before the call is up, so wait for the call, then for the
    // choice to have been applied after it (connect, the name, the devices), before reading it.
    await expect(page.getByRole("button", { name: "Unmute", exact: true }).first()).toBeEnabled({ timeout: CONNECT_MS });
    await page.waitForTimeout(5_000);
    await expect(page.getByRole("button", { name: "Mute", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop video", exact: true })).toHaveCount(0);
  });

  test("a student's laser reaches the tutor's screen", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    let pointing = true;
    let sweeps: Promise<void> = Promise.resolve();
    try {
      await page.getByRole("tab", { name: "Board" }).click();
      await expect(studentPage.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });
      await studentPage.getByRole("button", { name: "Laser pointer" }).click();
      const box = await studentPage.locator("canvas[data-laser]").boundingBox();
      expect(box, "the student has no laser layer over the board").not.toBeNull();
      const x = box!.x + box!.width / 2;
      const y = box!.y + box!.height / 2;

      // A trail fades in seconds, so keep pointing while the tutor's screen is read.
      sweeps = (async () => {
        while (pointing) {
          await studentPage.mouse.move(x - 120, y - 20);
          await studentPage.mouse.down();
          await studentPage.mouse.move(x + 120, y + 20, { steps: 16 });
          await studentPage.mouse.up();
        }
      })();
      await expect
        .poll(() => laserPixels(page), { message: "the student's laser never showed on the tutor's board", timeout: 30_000 })
        .toBeGreaterThan(0);
    } finally {
      pointing = false;
      await sweeps.catch(() => {});
      await context.close();
    }
  });

  test("the tutor's timer reaches the student, and a student's Got it reaches the tutor", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    try {
      await page.getByRole("button", { name: "Timer", exact: true }).click();
      await page.getByRole("button", { name: "1 min", exact: true }).click();
      // The lesson clock is a timer too, and stays on screen after Stop: this is the class timer's pill.
      const theirs = studentPage.getByRole("timer").filter({ hasText: "Class timer" });
      await expect(theirs).toContainText(/Class timer: (1:00|0:[0-5]\d)/, { timeout: 30_000 });
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(theirs).toHaveCount(0, { timeout: 30_000 });

      await studentPage.getByRole("button", { name: "Got it", exact: true }).click();
      await expect(page.getByText(/ got it$/)).toBeVisible({ timeout: 30_000 });
    } finally {
      await context.close();
    }
  });

  test("the paper the tutor chooses is the paper the student sees", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    const choosePaper = async (name: string) => {
      await page.getByRole("button", { name: /^Pen:/ }).click();
      // "White" and "Black" are inks too: the page colour's own group.
      await page.getByRole("radiogroup", { name: "Page colour" }).getByRole("radio", { name, exact: true }).click();
      await page.keyboard.press("Escape");
    };
    try {
      await page.getByRole("tab", { name: "Board" }).click();
      await choosePaper("Blackboard");
      await expect
        .poll(() => paperShare(studentPage, [37, 75, 56]), { message: "the student's board is not on blackboard paper", timeout: 30_000 })
        .toBeGreaterThan(0.5);
    } finally {
      // Later tests count dark pixels as ink, so the page goes back to white for everybody.
      await choosePaper("White").catch(() => {});
      await context.close();
    }
  });

  // After the paper test, which reads the open page's colour: this one leaves the class on a picture.
  test("a frame of the tutor's shared screen goes onto a new board page, and the class follows it there", async ({
    page,
    browser,
  }) => {
    /**
     * Annotate's frame grab, the JPEG, the upload, the new page and the class
     * following it there: a chain the unit tests see only in pieces, with the
     * canvas, the network and Excalidraw stood in for. That the picture then
     * draws on a student's screen is the PDF test's to show: the same kind of
     * board picture, fetched through the same media route.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    try {
      await page.getByRole("tab", { name: "People" }).click();
      await page.getByRole("button", { name: "Share an app", exact: true }).click();
      const shared = await page
        .getByRole("button", { name: "Stop sharing", exact: true })
        .waitFor({ timeout: 30_000 })
        .then(
          () => true,
          () => false,
        );
      test.skip(
        !shared,
        "This browser would not share a screen here: --auto-select-desktop-capture-source needs a screen to pick.",
      );

      const put = page.getByRole("button", { name: "Put on the board", exact: true });
      await expect(put, "the shared screen never showed a frame to put on the board").toBeEnabled({ timeout: 30_000 });
      await put.click();

      const shot = /^Page \d+, Shared screen · \d\d:\d\d, /;
      await expect(page.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tab", { name: shot })).toHaveAttribute("aria-selected", "true", { timeout: 60_000 });
      await expect(studentPage.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });
      await expect(studentPage.getByRole("tab", { name: shot })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });
    } finally {
      await context.close();
    }
  });

  // Last: it leaves the class on a page with a black block, which every ink count would read as drawn.
  test("a PDF the tutor imports becomes board pages, and the student sees them", async ({ page, browser }) => {
    /**
     * The whole path, none of which a unit test can see: pdf.js draws each
     * page in the tutor's browser, the upload route keeps it, only its
     * address crosses the data channel, and the student's browser fetches
     * the picture through the media route.
     */
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    const { context, studentPage } = await studentIn(browser, page, sessionId);
    try {
      await page.getByRole("tab", { name: "Board" }).click();
      await page.getByLabel("Choose a PDF").setInputFiles({
        name: "two-pages.pdf",
        mimeType: "application/pdf",
        buffer: twoPagePdf(),
      });
      const dialog = page.getByRole("dialog", { name: "Put a PDF on the board" });
      await expect(dialog.getByText("2 pages", { exact: true })).toBeVisible({ timeout: 60_000 });
      await expect(dialog.getByRole("radio", { name: "Each page on its own board page" })).toBeChecked();
      await dialog.getByRole("button", { name: "Import", exact: true }).click();
      await expect(dialog.getByText("Added 2 pages from two-pages.pdf.")).toBeVisible({ timeout: 120_000 });

      const first = /^Page \d+, two-pages · 1, /;
      await expect(page.getByRole("tab", { name: first })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tab", { name: /^Page \d+, two-pages · 2, / })).toBeVisible();

      await expect(studentPage.getByRole("tab", { name: first })).toHaveAttribute("aria-selected", "true", {
        timeout: 30_000,
      });
      await expect
        .poll(() => strokeCount(studentPage), { message: "the PDF page never showed on the student's board", timeout: 60_000 })
        .toBeGreaterThan(50);
    } finally {
      await context.close();
    }
  });
});

/** A two-page PDF, each page one black block, written out by hand so the test needs no PDF library. */
function twoPagePdf(): Buffer {
  const block = (y: number) => `0 0 0 rg 60 ${y} 475 280 re f`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>",
    `<< /Length ${block(500).length} >>\nstream\n${block(500)}\nendstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R >>",
    `<< /Length ${block(60).length} >>\nstream\n${block(60)}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const at = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

/** Pixels anybody's laser has painted on this screen's pointer layer. */
async function laserPixels(page: Page): Promise<number> {
  return page.locator("canvas[data-laser]").first().evaluate((node) => {
    const element = node as HTMLCanvasElement;
    const context = element.getContext("2d");
    if (!context || element.width === 0 || element.height === 0) return 0;
    const { data } = context.getImageData(0, 0, element.width, element.height);
    let lit = 0;
    for (let at = 3; at < data.length; at += 16) if (data[at] > 0) lit += 1;
    return lit;
  });
}

/** The share of the board's pixels within a few shades of one colour: the paper, with grid lines and ink as the rest. */
async function paperShare(page: Page, [r, g, b]: [number, number, number]): Promise<number> {
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: CONNECT_MS });
  return canvas.evaluate(
    (node, colour) => {
      const element = node as HTMLCanvasElement;
      const context = element.getContext("2d", { willReadFrequently: true });
      if (!context || element.width === 0) return 0;
      const { data } = context.getImageData(0, 0, element.width, element.height);
      let near = 0;
      let all = 0;
      for (let at = 0; at < data.length; at += 160) {
        all += 1;
        if (Math.abs(data[at] - colour[0]) + Math.abs(data[at + 1] - colour[1]) + Math.abs(data[at + 2] - colour[2]) < 24) near += 1;
      }
      return all ? near / all : 0;
    },
    [r, g, b],
  );
}
