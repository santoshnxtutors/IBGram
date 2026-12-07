import { expect, test } from "@playwright/test";

import { gotoAdmin } from "./helpers";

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
 * deliberately does not require — so the last test here asserts the fallback
 * instead.
 */

/** Long enough to see the first frames, short enough not to stall a suite. */
const READ_MS = 6_000;

test.describe("the SSE stream is not swallowed by the proxy", () => {
  test("sends the headers that stop a proxy buffering it", async ({ page }) => {
    // Driven through the page so the session cookie goes with it; the route
    // 401s without one, and a 401 would pass a naive header assertion.
    await gotoAdmin(page, "/admin/conversations/");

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
    await gotoAdmin(page, "/admin/conversations/");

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
    await gotoAdmin(page, "/admin/conversations/");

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

    await gotoAdmin(page, "/admin/conversations/");

    await expect(page.locator("#shell, main, body").first()).toBeVisible();
    const body = (await page.locator("body").textContent()) ?? "";
    expect(body.trim().length, "the page rendered nothing with the stream blocked").toBeGreaterThan(50);
    expect(failures, "blocking the stream threw in the page").toEqual([]);
  });
});
