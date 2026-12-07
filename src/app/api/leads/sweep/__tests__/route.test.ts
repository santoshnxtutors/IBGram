import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The sweep endpoint's gate.
 *
 * This route writes to every overdue lead and fires escalations, and a
 * scheduler has no admin cookie to present — so it is the one write endpoint
 * in the console authenticated by a shared secret. That makes its gate worth
 * testing directly:
 *
 *   1. **No secret configured means disabled, not open.** Defaulting to open
 *      would leave an unauthenticated write endpoint on in any environment
 *      where somebody forgot to set a variable.
 *   2. **A wrong key gets 404, not 401.** The same disclosure rule the admin
 *      routes follow: a 401 confirms the endpoint exists.
 *   3. **The comparison is length-safe**, so a wrong-length guess cannot be
 *      told apart from a wrong-value one by the response alone.
 */

const h = vi.hoisted(() => ({ sweepBreaches: vi.fn() }));
vi.mock("@/lib/leads/breach", () => ({ sweepBreaches: h.sweepBreaches }));

const { POST } = await import("../route");

/** The route reads `request.nextUrl.searchParams` and one header. */
function request(options: { key?: string; bearer?: string } = {}) {
  const url = new URL("http://localhost/api/leads/sweep");
  if (options.key !== undefined) url.searchParams.set("key", options.key);
  return {
    nextUrl: url,
    headers: new Headers(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
  } as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.sweepBreaches.mockResolvedValue({ scanned: 3, breached: 2, escalated: 1, leadIds: ["a", "b"] });
  process.env.LEADS_SWEEP_SECRET = "correct-horse-battery";
});

describe("POST /api/leads/sweep", () => {
  it("runs the sweep and returns what it did", async () => {
    const response = await POST(request({ key: "correct-horse-battery" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, breached: 2, escalated: 1 });
    expect(h.sweepBreaches).toHaveBeenCalledTimes(1);
  });

  it("accepts the secret as a bearer token", async () => {
    const response = await POST(request({ bearer: "correct-horse-battery" }));
    expect(response.status).toBe(200);
  });

  it("is disabled, not open, when no secret is configured", async () => {
    delete process.env.LEADS_SWEEP_SECRET;
    const response = await POST(request({ key: "anything" }));
    expect(response.status).toBe(503);
    // The decisive assertion: nothing was swept.
    expect(h.sweepBreaches).not.toHaveBeenCalled();
  });

  it("answers 404 to a wrong key, so it does not confirm it exists", async () => {
    const response = await POST(request({ key: "wrong" }));
    expect(response.status).toBe(404);
    expect(h.sweepBreaches).not.toHaveBeenCalled();
  });

  it("answers 404 to no key at all", async () => {
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(h.sweepBreaches).not.toHaveBeenCalled();
  });

  it("rejects a key of the right length but the wrong value", async () => {
    const wrong = "x".repeat("correct-horse-battery".length);
    const response = await POST(request({ key: wrong }));
    expect(response.status).toBe(404);
  });

  it("does not accept a prefix of the secret", async () => {
    const response = await POST(request({ key: "correct-horse" }));
    expect(response.status).toBe(404);
  });

  it("surfaces a sweep failure as a 500 rather than a silent success", async () => {
    h.sweepBreaches.mockRejectedValue(new Error("connection terminated"));
    const response = await POST(request({ key: "correct-horse-battery" }));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ error: "connection terminated" });
  });
});
