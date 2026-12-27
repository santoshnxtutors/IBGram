/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

class AuthUnavailableError extends Error {}
const getServerUser = vi.fn();
vi.mock("@/lib/auth/server", () => ({ AuthUnavailableError, getServerUser }));

const { GET } = await import("./route");

// Every redirect is a path on the visitor's own host. Built from request.url it was
// https://localhost:3005/student/ on the live server, a dead page for anyone signed in.
describe("/dashboard/", () => {
  it.each([
    ["student", "/student/"],
    ["tutor", "/tutor/"],
  ])("sends a signed-in %s to their dashboard on the same site", async (accountType, path) => {
    getServerUser.mockResolvedValueOnce({ id: "u", accountType });
    const res = await GET();

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(path);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("clears a stale session and goes to the homepage", async () => {
    getServerUser.mockResolvedValueOnce(null);
    const res = await GET();

    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("set-cookie")).toContain("ibgram_session=; Path=/; Max-Age=0");
  });

  it("redirects to the homepage, not a 500, while the auth backend is unavailable", async () => {
    getServerUser.mockRejectedValueOnce(new AuthUnavailableError());
    const res = await GET();

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?site=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
