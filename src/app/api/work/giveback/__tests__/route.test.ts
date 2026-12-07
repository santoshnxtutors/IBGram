import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The give-back endpoint's gate.
 *
 * This route reassigns every lead and work item whose cover has expired, and a
 * scheduler has no admin cookie to present — so it is secret-authenticated,
 * like the leads sweep. That makes the gate itself worth testing:
 *
 *   1. **No secret configured means DISABLED, not open.** An endpoint that
 *      moves everybody's queue must not default to open because somebody
 *      forgot an environment variable.
 *   2. **A wrong key gets 404, not 401** — the console's disclosure rule. A 401
 *      confirms the endpoint exists and is worth attacking.
 *   3. **The comparison is length-safe**, so a wrong-length guess cannot be
 *      distinguished from a wrong-value one by the response alone.
 */

const h = vi.hoisted(() => ({ runGiveBack: vi.fn() }));
vi.mock("@/lib/work/giveback", () => ({ runGiveBack: h.runGiveBack }));

const { POST } = await import("../route");

function request(options: { key?: string; bearer?: string } = {}) {
  const url = new URL("http://localhost/api/work/giveback");
  if (options.key !== undefined) url.searchParams.set("key", options.key);
  return {
    nextUrl: url,
    headers: new Headers(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
  } as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.runGiveBack.mockResolvedValue({ scanned: 4, leadsReturned: 2, workReturned: 1, kept: 1 });
  process.env.WORK_GIVEBACK_SECRET = "correct-horse-battery";
});

describe("POST /api/work/giveback", () => {
  it("runs the sweep and reports what it returned", async () => {
    const response = await POST(request({ key: "correct-horse-battery" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      leadsReturned: 2,
      workReturned: 1,
      kept: 1,
    });
    expect(h.runGiveBack).toHaveBeenCalledTimes(1);
  });

  it("accepts the secret as a bearer token", async () => {
    expect((await POST(request({ bearer: "correct-horse-battery" }))).status).toBe(200);
  });

  it("is disabled, not open, when no secret is configured", async () => {
    delete process.env.WORK_GIVEBACK_SECRET;
    const response = await POST(request({ key: "anything" }));
    expect(response.status).toBe(503);
    // The decisive assertion: nobody's queue was touched.
    expect(h.runGiveBack).not.toHaveBeenCalled();
  });

  it("answers 404 to a wrong key, so it does not confirm it exists", async () => {
    expect((await POST(request({ key: "wrong" }))).status).toBe(404);
    expect(h.runGiveBack).not.toHaveBeenCalled();
  });

  it("answers 404 to no key at all", async () => {
    expect((await POST(request())).status).toBe(404);
    expect(h.runGiveBack).not.toHaveBeenCalled();
  });

  it("rejects a key of the right length but the wrong value", async () => {
    const wrong = "x".repeat("correct-horse-battery".length);
    expect((await POST(request({ key: wrong }))).status).toBe(404);
  });

  it("does not accept a prefix of the secret", async () => {
    expect((await POST(request({ key: "correct-horse" }))).status).toBe(404);
  });

  it("surfaces a failure as a 500 rather than a silent success", async () => {
    h.runGiveBack.mockRejectedValue(new Error("connection terminated"));
    const response = await POST(request({ key: "correct-horse-battery" }));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ error: "connection terminated" });
  });
});
