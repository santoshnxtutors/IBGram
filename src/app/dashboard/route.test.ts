/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

class AuthUnavailableError extends Error {}
const getServerUser = vi.fn();
vi.mock("@/lib/auth/server", () => ({ AuthUnavailableError, getServerUser }));

const { GET } = await import("./route");

describe("/dashboard/", () => {
  it("redirects to the homepage, not a 500, while the auth backend is unavailable", async () => {
    getServerUser.mockRejectedValueOnce(new AuthUnavailableError());
    const res = await GET(new Request("http://localhost/dashboard/") as never);

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://localhost/?site=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
