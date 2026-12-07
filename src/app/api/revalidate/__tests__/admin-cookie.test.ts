// @vitest-environment node
import type { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

vi.mock("next/cache", () => h);
// What a cookie minted from any account's login (a student's) used to pass as.
vi.mock("@/app/admin/_lib/admin-auth", () => ({
  requireAdminRequest: () => ({ username: "asha.student", role: "viewer", permissions: [], issuedAt: 0, expiresAt: Date.now() + 60_000 }),
}));

describe("POST /api/revalidate", () => {
  it("purges nothing for an admin cookie without the secret", async () => {
    vi.stubEnv("REVALIDATION_SECRET", "test-secret");
    const { POST } = await import("../route");
    const response = await POST(
      new Request("http://localhost:3000/api/revalidate/", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "ibgram_admin_session=minted-from-a-student-login" },
        body: JSON.stringify({ tags: ["blog"], path: "/" }),
      }) as unknown as NextRequest,
    );

    expect(response.status).toBe(401);
    expect(h.revalidateTag).not.toHaveBeenCalled();
    expect(h.revalidatePath).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
