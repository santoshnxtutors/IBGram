// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../route";

/**
 * /api/auth/me is asked on every public page view. Without a session cookie the answer is a
 * 401 that never reaches the backend; with one it is passed through, and nothing that comes
 * back from the backend may be stored by a CDN or nginx cache.
 */

const fetchMock = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const me = (cookie?: string) =>
  GET(new NextRequest("http://localhost/api/auth/me/", { headers: cookie ? { cookie } : {} }), {
    params: Promise.resolve({ path: ["me"] }),
  });

describe("GET /api/auth/me", () => {
  it("answers a visitor with no session itself", async () => {
    const res = await me("theme=dark");

    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("AUTHENTICATION_REQUIRED");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a session through to the backend, marked as not for shared caches", async () => {
    fetchMock.mockResolvedValue(Response.json({ success: true, data: { user: { id: "user_1" } } }));
    const res = await me("ibgram_session=tok");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/auth\/me$/);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keeps a Cache-Control the backend chose", async () => {
    fetchMock.mockResolvedValue(Response.json({ success: true }, { headers: { "cache-control": "no-cache" } }));
    const res = await me("ibgram_session=tok");

    expect(res.headers.get("cache-control")).toBe("no-cache");
  });
});
