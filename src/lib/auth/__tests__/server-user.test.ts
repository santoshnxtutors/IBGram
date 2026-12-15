// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * getServerUser is on the path of every signed-in render, route and server action. Pinned here:
 * it asks the backend at most once per session per 15 s, and a backend that cannot answer is
 * an error, never "signed out" (which every caller turns into /login) and never a user.
 */

const request = vi.hoisted(() => ({ cookie: null as string | null, userAgent: null as string | null }));
vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => (name === "cookie" ? request.cookie : name === "user-agent" ? request.userAgent : null),
  }),
}));
// The new-device check needs a user-agent, and only its own test below sends one.
const pastSignIns = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@/lib/db", () => ({ prisma: { session: { findMany: pastSignIns } } }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn(), recordEvent: vi.fn() }));

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const signedIn = (id = "user_1") => Response.json({ success: true, data: { user: { id, email: `${id}@example.com` } } });

let server: typeof import("../server");

beforeEach(async () => {
  vi.resetModules(); // a fresh session cache per test
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  request.userAgent = null;
  pastSignIns.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  server = await import("../server");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("getServerUser", () => {
  it("is signed out without a session cookie, and asks nobody", async () => {
    request.cookie = "theme=dark";
    await expect(server.getServerUser()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the backend once per session for 15 seconds, sending only the session cookie", async () => {
    request.cookie = "theme=dark; ibgram_session=tok_a; other=1";
    fetchMock.mockImplementation(async () => signedIn());

    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user_1" });
    await server.getServerUser();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("cookie")).toBe("ibgram_session=tok_a");

    vi.setSystemTime(Date.now() + 15_000);
    await server.getServerUser();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is signed out on a 401", async () => {
    request.cookie = "ibgram_session=revoked";
    fetchMock.mockResolvedValue(Response.json({ success: false }, { status: 401 }));
    await expect(server.getServerUser()).resolves.toBeNull();
  });

  it("does not sign anybody out when the backend cannot answer, and does not remember the failure", async () => {
    request.cookie = "ibgram_session=tok_b";

    // Refused twice: the first attempt and its one retry.
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(server.getServerUser()).rejects.toBeInstanceOf(server.AuthUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // A timeout has already used up the wait, so it is not retried.
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    await expect(server.getServerUser()).rejects.toBeInstanceOf(server.AuthUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
    await expect(server.getServerUser()).rejects.toBeInstanceOf(server.AuthUnavailableError);

    // None of those were cached: the next request asks again and gets the user.
    fetchMock.mockResolvedValueOnce(signedIn("user_b"));
    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user_b" });
  });

  it("retries a connection that dropped once", async () => {
    request.cookie = "ibgram_session=tok_c";
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(signedIn("user_c"));
    await expect(server.getServerUser()).resolves.toMatchObject({ id: "user_c" });
  });

  it("holds at most 50,000 sessions, dropping the least recently used", async () => {
    fetchMock.mockImplementation(async () => signedIn());
    const ask = (token: string) => {
      request.cookie = `ibgram_session=${token}`;
      return server.getServerUser();
    };

    for (let i = 0; i < 50_000; i += 1) await ask(`t${i}`);
    await ask("t0"); // used again, so t1 is now the least recent
    await ask("t50000");
    expect(fetchMock).toHaveBeenCalledTimes(50_001);

    await ask("t0");
    expect(fetchMock).toHaveBeenCalledTimes(50_001);
    await ask("t1");
    expect(fetchMock).toHaveBeenCalledTimes(50_002);
  });

  it("looks up somebody's past sign-ins once, not again when 5,000 more people have signed in", async () => {
    request.userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0.0.0 Safari/537.36";
    const visit = (person: number) => {
      request.cookie = `ibgram_session=p${person}`;
      fetchMock.mockImplementation(async () => signedIn(`user_${person}`));
      return server.getServerUser();
    };

    for (let i = 0; i <= 5_000; i += 1) await visit(i);
    await visit(0);
    expect(pastSignIns).toHaveBeenCalledTimes(5_001);
  });
});
