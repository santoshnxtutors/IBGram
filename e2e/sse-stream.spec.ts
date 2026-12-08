import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * `/api/threads/stream` — does the Server-Sent Events stream survive the
 * proxy?
 *
 * The plan names this spec and adds one instruction in bold: **run it against
 * the production nginx config**, because the CloudPanel proxy in front of this
 * app has stripped a `Connection` header before and silently broke a live
 * feature. That is not a hypothetical lesson; it cost a working feature and
 * the cause took a long time to find, because every local test passed.
 *
 * ## What actually goes wrong, and why a local pass proves little
 *
 * nginx buffers proxied responses by default. With buffering on, an SSE stream
 * behaves perfectly in `next dev` — no proxy — and in production delivers
 * nothing at all until the buffer fills or the response ends, at which point
 * every event arrives at once, minutes late. The symptom reported by a human
 * is "chat is slow", which sends somebody looking at the database.
 *
 * Two headers answer it, and this spec asserts both:
 *
 *   - `X-Accel-Buffering: no` turns that buffering off per response, without
 *     touching the server config.
 *   - `Cache-Control: no-transform` stops an intermediary gzipping the stream,
 *     because a compressing proxy also buffers.
 *
 * Asserting the headers is the part that is meaningful everywhere. Asserting
 * the TIMING only means something behind the real proxy — which is why the
 * timing test says so in its own failure message rather than pretending a
 * local pass settles it.
 *
 * ## The stream is an accelerator, never a dependency
 *
 * The dashboards keep their poll. If the stream is blocked, chat still works a
 * few seconds at a time and only presence and typing feel dead. A test that
 * required SSE to work would therefore be testing something the product
 * deliberately does not require — so the fallback test asserts that instead.
 *
 * ## Whose session
 *
 * The stream authenticates the DASHBOARD session. The admin cookie is scoped
 * to `/admin`, so a fetch to `/api/threads/stream/` from an admin page carries
 * no session at all and can only ever answer 401 — which is what these tests
 * did while they ran from `/admin/conversations/`. They run as the saved
 * sandbox student instead, and skip without it:
 *
 *   npx playwright test --project=student-setup
 */

/** Long enough to see the first frames, short enough not to stall a suite. */
const READ_MS = 6_000;

const TUTOR_STATE = path.join(__dirname, ".auth", "tutor.json");
const STUDENT_STATE = path.join(__dirname, ".auth", "student.json");
const HAS_STUDENT = existsSync(STUDENT_STATE);
/** First compile of a dashboard route on `next dev` is slow. */
const OPEN_MS = 120_000;

/** The student's messages page, signed in: the page the stream serves. */
async function openMessages(page: Page): Promise<void> {
  await page.goto("/student/messages/", { waitUntil: "domcontentloaded", timeout: OPEN_MS });
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe("the SSE stream is not swallowed by the proxy", () => {
  test.skip(!HAS_STUDENT, `No saved student session at ${STUDENT_STATE}. Run: npx playwright test --project=student-setup`);
  test.use({ storageState: HAS_STUDENT ? STUDENT_STATE : undefined });

  test("sends the headers that stop a proxy buffering it", async ({ page }) => {
    // Driven through the page so the session cookie goes with it; the route
    // 401s without one, and a 401 would pass a naive header assertion.
    await openMessages(page);

    const headers = await page.evaluate(async () => {
      const response = await fetch("/api/threads/stream/", { headers: { accept: "text/event-stream" } });
      const out: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        out[key.toLowerCase()] = value;
      });
      out["__status"] = String(response.status);
      // Release the connection: an unread stream would otherwise hold a
      // Postgres connection open, and this database has max_connections = 100.
      await response.body?.cancel();
      return out;
    });

    expect(headers["__status"], "the stream did not open").toBe("200");
    expect(headers["content-type"] ?? "").toMatch(/text\/event-stream/);

    expect(
      headers["x-accel-buffering"],
      "X-Accel-Buffering is missing — nginx will buffer the whole stream and deliver nothing until it gives up",
    ).toBe("no");

    expect(
      headers["cache-control"] ?? "",
      "Cache-Control lacks no-transform, so a compressing proxy may still buffer the stream",
    ).toMatch(/no-transform/);
  });

  test("sends its first frame immediately, not when the first message arrives", async ({ page }) => {
    /**
     * The first byte is what tells a proxy this is a streaming response, and
     * what tells the client it is connected rather than blocked.
     *
     * A stream whose first byte arrives with the first real message would be
     * indistinguishable from a blocked one for as long as the conversation is
     * quiet — which is most of the time. So the route sends a `ready` event
     * before anything else.
     *
     * NOTE: a pass here on a dev server proves only that the ROUTE is prompt.
     * It says nothing about the proxy. Run this against the production nginx
     * config before trusting it — that is the plan's explicit instruction and
     * the reason this spec exists.
     */
    await openMessages(page);

    const first = await page.evaluate(async (readMs) => {
      const started = Date.now();
      const response = await fetch("/api/threads/stream/", {
        headers: { accept: "text/event-stream" },
      });
      const reader = response.body?.getReader();
      if (!reader) return { ms: -1, text: "", status: response.status };

      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), readMs));
      const chunk = await Promise.race([reader.read(), timeout]);

      const text =
        chunk && "value" in chunk && chunk.value
          ? new TextDecoder().decode(chunk.value)
          : "";

      await reader.cancel();
      return { ms: Date.now() - started, text, status: response.status };
    }, READ_MS);

    expect(first.status).toBe(200);
    expect(
      first.ms,
      `the first frame took ${first.ms}ms. Behind nginx this means the response is being buffered — check X-Accel-Buffering reaches the proxy`,
    ).toBeLessThan(READ_MS);
    expect(
      first.text,
      "the stream opened but said nothing, so a client cannot tell it apart from a blocked one",
    ).toMatch(/event:\s*ready/);
  });

  test("refuses a conversation the viewer is not in, before opening the stream", async ({ page }) => {
    /**
     * Authorisation happens before the stream opens.
     *
     * A stream that opens and then discovers the viewer is not a participant
     * has already confirmed the conversation exists, and closing it afterwards
     * reads to the client as a network problem rather than a refusal.
     */
    await openMessages(page);

    const status = await page.evaluate(async () => {
      const response = await fetch("/api/threads/stream/?c=definitely-not-a-real-conversation-id", {
        headers: { accept: "text/event-stream" },
      });
      await response.body?.cancel();
      return response.status;
    });

    expect(status, "a stream opened for a conversation the viewer is not in").toBe(404);
  });
});

test.describe("chat does not depend on the stream", () => {
  test.skip(!HAS_STUDENT, `No saved student session at ${STUDENT_STATE}. Run: npx playwright test --project=student-setup`);
  test.use({ storageState: HAS_STUDENT ? STUDENT_STATE : undefined });

  test("the messages page still loads and shows threads with the stream unavailable", async ({
    page,
  }) => {
    /**
     * The fallback is the whole safety argument for using SSE at all.
     *
     * With every request to the stream route failed, the dashboard must still
     * render its threads and still be usable — a few seconds behind, on its
     * poll. If this test fails, the proxy stripping a header stops being a
     * degraded experience and becomes an outage.
     */
    await page.route("**/api/threads/stream*", (route) => route.abort());

    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await openMessages(page);

    await expect(page.getByRole("heading", { level: 1, name: /Messages/i })).toBeVisible({ timeout: OPEN_MS });
    const body = (await page.locator("body").textContent()) ?? "";
    expect(body.trim().length, "the page rendered nothing with the stream blocked").toBeGreaterThan(50);
    expect(failures, "blocking the stream threw in the page").toEqual([]);
  });
});

/**
 * The point of the stream: a line written on one side appears on the other
 * side's open page, without a reload.
 *
 * Everything above checks the pipe. This sends something down it, between the
 * two people a tutoring thread actually has: the sandbox tutor writes, and the
 * sandbox student's already-open thread shows it. It needs both saved
 * sessions, which this project does not create, so it SKIPS with the command
 * rather than passing without them:
 *
 *   npx playwright test --project=tutor-setup --project=student-setup --project=admin e2e/sse-stream.spec.ts
 *
 * Arrival within LIVE_MS is the stream's doing: once the student's stream says
 * `ready`, the page's own poll drops to a 60-second backstop. And the page is
 * the same page throughout, which a marker on `window` proves.
 *
 * Writes one message, and only into a thread BOTH sandbox accounts hold, so
 * never into a real family's. That is deliberate: the check that matters is
 * this one with PLAYWRIGHT_BASE_URL pointed at the deployed site, behind the
 * production nginx, which is the owner's step.
 */
/** Well inside the 60s backstop poll, well outside the hub's 2s tick. */
const LIVE_MS = 20_000;

type ListedThread = { id: string; kind?: string; status?: string };

/** A tutoring thread both sandbox accounts can see, or null. */
async function sharedThread(tutor: BrowserContext, student: BrowserContext): Promise<string | null> {
  const list = async (context: BrowserContext): Promise<ListedThread[]> => {
    const response = await context.request.get("/api/chat/conversations/");
    if (!response.ok()) return [];
    return ((await response.json()) as { conversations?: ListedThread[] }).conversations ?? [];
  };
  const open = (thread: ListedThread) => !thread.kind && thread.status !== "closed";

  const [tutorThreads, studentThreads] = await Promise.all([list(tutor), list(student)]);
  const studentIds = new Set(studentThreads.filter(open).map((thread) => thread.id));
  return tutorThreads.find((thread) => open(thread) && studentIds.has(thread.id))?.id ?? null;
}

test.describe("a message reaches the other side live", () => {
  test("the tutor writes, and the student's open thread shows it without a reload", async ({ browser }) => {
    for (const [who, file] of [
      ["tutor", TUTOR_STATE],
      ["student", STUDENT_STATE],
    ] as const) {
      test.skip(
        !existsSync(file),
        `No saved ${who} session at ${file}. Run: npx playwright test --project=${who}-setup`,
      );
    }

    const tutor = await browser.newContext({ storageState: TUTOR_STATE });
    const student = await browser.newContext({ storageState: STUDENT_STATE });
    try {
      const id = await sharedThread(tutor, student);
      test.skip(
        !id,
        "The sandbox tutor and student share no open thread. Re-seed both sandboxes:\n" +
          "  npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write\n" +
          "  npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write",
      );
      const thread = encodeURIComponent(id!);

      // The student opens the thread first and waits for the stream to be live.
      const studentPage = await student.newPage();
      const streamOpen = studentPage.waitForResponse(
        (response) => response.url().includes("/api/threads/stream/") && response.url().includes(`c=${thread}`),
        { timeout: OPEN_MS },
      );
      await studentPage.goto(`/student/messages/?c=${thread}`, { waitUntil: "domcontentloaded", timeout: OPEN_MS });
      await expect(studentPage).not.toHaveURL(/\/login/);
      expect((await streamOpen).status(), "the student's stream did not open").toBe(200);
      await studentPage.evaluate(() => {
        (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
      });

      // The tutor writes.
      const tutorPage = await tutor.newPage();
      await tutorPage.goto(`/tutor/messages/?c=${thread}`, { waitUntil: "domcontentloaded", timeout: OPEN_MS });
      await expect(tutorPage).not.toHaveURL(/\/login/);
      const box = tutorPage.getByRole("textbox", { name: "Message" });
      // `waitFor`, not `isVisible`: the latter does not wait, and the thread loads after the page.
      const writable = await box
        .waitFor({ state: "visible", timeout: OPEN_MS })
        .then(() => true)
        .catch(() => false);
      test.skip(!writable, "The shared thread has no composer for the tutor (locked or closed). Re-seed both sandboxes.");

      // Bubbles only (`msg-<id>`): the thread list's preview carries the same words.
      const bubble = (page: typeof tutorPage, text: string) => page.locator('[id^="msg-"]').filter({ hasText: text });
      const line = `Live check ${Date.now()}`;
      await box.fill(line);
      await box.press("Enter");
      await expect(bubble(tutorPage, line)).toBeVisible({ timeout: LIVE_MS });

      // The student sees it, on the same page.
      await expect(
        bubble(studentPage, line),
        "the line did not reach the student's open page within the stream's window — behind nginx, check X-Accel-Buffering",
      ).toBeVisible({ timeout: LIVE_MS });
      expect(
        await studentPage.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true),
        "the student's page reloaded to show the line",
      ).toBe(true);
    } finally {
      await tutor.close();
      await student.close();
    }
  });
});
