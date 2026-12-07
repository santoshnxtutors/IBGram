/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

class AuthUnavailableError extends Error {}
const getServerUser = vi.fn();
vi.mock("@/lib/auth/server", () => ({ AuthUnavailableError, getServerUser }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/threads/dual-write", () => ({ threadsTableReady: vi.fn() }));
vi.mock("@/lib/threads/hub", () => ({ subscribe: vi.fn() }));

const { GET } = await import("../route");

describe("/api/threads/stream/ when auth is unavailable", () => {
  it("answers 503 with Retry-After instead of throwing", async () => {
    getServerUser.mockRejectedValueOnce(new AuthUnavailableError());
    const res = await GET({ nextUrl: new URL("http://localhost/api/threads/stream/") } as never);

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("30");
  });
});
