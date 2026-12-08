import path from "node:path";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

/**
 * The classroom from the student's side, on a phone: join at 360px, reload
 * the way a dropped connection does, and come back to the same board without
 * being sent back to the door.
 *
 * `studio.spec.ts` sweeps the lesson from the tutor's side; this is the
 * student's own path, at the width most of them join from. It needs a real
 * tutor in the room to admit them and to draw, so it opens the student as a
 * second context exactly as that file does.
 *
 * ## What it needs
 *
 *   npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write
 *   npm run build && npm run start        # NOT next dev
 *   npx playwright test --project=studio e2e/student-studio.spec.ts
 *
 * Its name also matches the `student` project's pattern, which has no fake
 * camera and no tutor session; it skips there rather than failing for a
 * reason that is not the classroom's.
 */

const TUTOR_STATE = path.join(__dirname, ".auth", "tutor.json");
const STUDENT_STATE = path.join(__dirname, ".auth", "student.json");

/** Two SFU connections, a board catch-up and a real network. */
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

/** The class open right now, from the tutor's timetable. Skips, never passes, when there is none. */
async function findOpenClass(page: Page): Promise<string> {
  await page.goto("/tutor/schedule/", { waitUntil: "domcontentloaded", timeout: CONNECT_MS });
  if ((await page.getByRole("link", { name: /join classroom/i }).count()) === 0) {
    test.skip(
      true,
      "No class is inside the T-10m join window. Re-seed both sandboxes:\n" +
        "  npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write\n" +
        "  npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write",
    );
  }
  await page.getByRole("link", { name: /join classroom/i }).first().click();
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

/** One stroke, drawn with the mouse so Excalidraw's own onChange publishes it. */
async function drawOnBoard(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Board" }).click();
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: CONNECT_MS });
  const box = await canvas.boundingBox();
  expect(box, "the board canvas has no box to draw in").not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x - 80, y - 40);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 40, { steps: 12 });
  await page.mouse.up();
}

/** Pixels on the board that differ from its background: above zero means something was drawn and arrived. */
async function strokePixels(page: Page): Promise<number> {
  await page.getByRole("tab", { name: "Board" }).click();
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: CONNECT_MS });
  return canvas.evaluate((node) => {
    const element = node as HTMLCanvasElement;
    const context = element.getContext("2d", { willReadFrequently: true });
    if (!context) return -1;
    const { data } = context.getImageData(0, 0, element.width, element.height);
    let different = 0;
    for (let at = 0; at < data.length; at += 160) {
      if (data[at] !== data[0] || data[at + 1] !== data[1] || data[at + 2] !== data[2]) different += 1;
    }
    return different;
  });
}

/** Nothing wider than the phone, and Leave still on screen. */
async function fitsThePhone(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `the student's classroom overflows by ${overflow}px at 360`).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: /leave/i }).first()).toBeInViewport({ timeout: 30_000 });
}

test.describe("the student's side of the room, at 360px", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test.beforeEach(() => {
    test.skip(
      test.info().project.name !== "studio",
      "Runs in the studio project, which has the fake camera, the tutor session and the student session.",
    );
  });

  test("joins at 360px, reloads, and comes back to the same board without knocking again", async ({ page, browser }) => {
    requireStates();
    const sessionId = await findOpenClass(page);
    await goIn(page);
    await drawOnBoard(page);
    expect(await strokePixels(page), "the tutor's own stroke did not render").toBeGreaterThan(0);

    const context = await browser.newContext({ storageState: STUDENT_STATE, viewport: PHONE });
    try {
      const student = await context.newPage();
      await student.goto(`/studio/${sessionId}/`, { waitUntil: "domcontentloaded", timeout: CONNECT_MS });

      // Held at the door until the tutor lets them in, on a phone as on a laptop.
      if (await student.getByText(/waiting to come in/i).isVisible().catch(() => false)) {
        await expect(student.getByRole("tab", { name: "Board" })).toHaveCount(0);
        await page.getByRole("tab", { name: "Hands" }).click();
        await page.getByRole("button", { name: /admit|let in/i }).first().click();
      }
      await goIn(student);
      await fitsThePhone(student);

      // The stroke drawn before they arrived reaches them (the catch-up).
      await expect(async () => {
        expect(await strokePixels(student)).toBeGreaterThan(0);
      }).toPass({ timeout: 90_000, intervals: [2_000, 4_000, 6_000] });

      // The drop: a reload, as a lost connection on a train does.
      await student.reload({ waitUntil: "domcontentloaded", timeout: CONNECT_MS });

      // Not back on the doorstep: the admission survives the reload.
      await expect(student.getByText(/waiting to come in/i)).toHaveCount(0, { timeout: 30_000 });
      await goIn(student).catch(() => {
        /* already in — the pre-flight only shows on a cold entry */
      });

      // The same board, from the room rather than from this page's memory.
      await expect(async () => {
        expect(await strokePixels(student)).toBeGreaterThan(0);
      }).toPass({ timeout: 90_000, intervals: [2_000, 4_000, 6_000] });
      await fitsThePhone(student);
    } finally {
      await context.close();
    }
  });
});
