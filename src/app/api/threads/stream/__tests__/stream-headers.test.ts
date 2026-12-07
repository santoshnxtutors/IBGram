import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The four headers that make SSE survive this platform's proxy.
 *
 * ## Why this test exists at all
 *
 * The §5.4 plan says, in as many words: "verify against production nginx
 * before this phase closes — the CloudPanel proxy has previously stripped the
 * `Connection` header, which broke a live feature." That has happened on this
 * project once already, and the tutor self-signup outage was traced to exactly
 * it.
 *
 * No local test can see the deployed nginx config, so this does not pretend
 * to. It pins the half that *is* in this repository: the headers the route
 * sends. Those are the only lever the application has over proxy buffering,
 * and they are four string literals in a file somebody will eventually tidy.
 *
 * `Cache-Control` is the likeliest casualty — `no-cache` alone looks complete,
 * and dropping `no-transform` lets a compressing intermediary gzip the stream.
 * A gzipping proxy also buffers, so the symptom is not "no compression", it is
 * "presence and typing silently stop working in production and nowhere else".
 *
 * ## Why it reads the source instead of calling the route
 *
 * Invoking the handler needs an authenticated request, a Prisma connection and
 * a reader for a stream that is designed never to end. All three would make
 * this a slow integration test for a claim that is four literals — and the
 * failure it guards against is a text edit, which the text catches directly.
 *
 * The honest limit: this proves the route *sends* them. Whether nginx passes
 * them through is a deploy-day check, and it is in `afterdeploytask.md`.
 */

const ROUTE = join(process.cwd(), "src", "app", "api", "threads", "stream", "route.ts");
const source = readFileSync(ROUTE, "utf8");
/** The shared poller writes every frame after the headers, the heartbeat included. */
const hub = readFileSync(join(process.cwd(), "src", "lib", "threads", "hub.ts"), "utf8");

describe("the SSE response headers", () => {
  it("declares the event-stream content type", () => {
    // Without this the browser's EventSource rejects the response outright and
    // never calls onmessage — the stream "works" and delivers nothing.
    expect(source).toContain('"Content-Type": "text/event-stream; charset=utf-8"');
  });

  it("sends X-Accel-Buffering: no", () => {
    /**
     * The one that matters behind CloudPanel. nginx buffers proxied responses
     * by default, so without this the whole stream is held until the response
     * completes — and an SSE response never completes. Messages arrive in one
     * burst at timeout, or not at all.
     */
    expect(source).toContain('"X-Accel-Buffering": "no"');
  });

  it("sends no-transform alongside no-cache", () => {
    // `no-cache` on its own stops caching and permits transformation. A
    // compressing proxy also buffers, so losing `no-transform` reintroduces
    // exactly the bug `X-Accel-Buffering` is there to prevent.
    expect(source).toMatch(/"Cache-Control":\s*"no-cache,\s*no-transform"/);
  });

  it("keeps the connection alive", () => {
    // The header this platform's proxy has stripped before. Sending it is
    // necessary and not sufficient — the deploy-day check is the sufficient
    // half.
    expect(source).toMatch(/Connection:\s*"keep-alive"/);
  });

  it("has a heartbeat, so an idle stream is not killed as dead", () => {
    /**
     * A proxy with a read timeout closes a connection that has sent nothing
     * for N seconds. A chat stream is idle most of the time by nature, so
     * without a periodic write the stream dies during every quiet period and
     * reconnects — which presents as presence flickering rather than as a
     * network fault.
     *
     * Cloudflare drops a connection idle for 100 s and nginx's default read
     * timeout is 60 s, so the comment line has to go out well inside both.
     */
    expect(hub).toMatch(/`:\s*(heartbeat|ping|keep-?alive)/i);
    const every = Number(hub.match(/const HEARTBEAT_MS = ([\d_]+);/)?.[1]?.replace(/_/g, ""));
    expect(every).toBeGreaterThan(0);
    expect(every).toBeLessThanOrEqual(30_000);
  });
});
