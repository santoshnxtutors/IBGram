import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const revalidatePath = vi.fn();
const revalidateTag = vi.fn();

vi.mock("next/cache", () => ({
  revalidatePath,
  revalidateTag,
}));

// A VALID admin session, so a route that still falls back to the cookie would
// let the request through. Any self-registered account could mint one, and the
// cookie is path=/admin, so no browser ever sends it here.
vi.mock("@/app/admin/_lib/admin-auth", () => ({
  requireAdminRequest: () => ({ username: "student1", role: "viewer", permissions: [], issuedAt: 0, expiresAt: Date.now() + 60_000 }),
}));

describe("POST /api/revalidate", () => {
  const previousSecret = process.env.REVALIDATION_SECRET;

  beforeEach(() => {
    process.env.REVALIDATION_SECRET = "test-secret";
    revalidatePath.mockClear();
    revalidateTag.mockClear();
  });

  afterEach(() => {
    process.env.REVALIDATION_SECRET = previousSecret;
  });

  async function post(body: unknown, secret?: string) {
    const { POST } = await import("../route");
    return POST(
      new Request("http://localhost:3000/api/revalidate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(secret ? { "x-revalidation-secret": secret } : {}),
        },
        body: JSON.stringify(body),
      }) as unknown as NextRequest,
    );
  }

  it("rejects requests without a valid secret, even with an admin session", async () => {
    expect((await post({ path: "/" })).status).toBe(401);
    // Any length: the compare is constant-time and must refuse, not throw.
    expect((await post({ path: "/" }, "x")).status).toBe(401);
    expect((await post({ path: "/" }, "test-secret-but-longer")).status).toBe(401);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("revalidates allowed paths and tags", async () => {
    const response = await post({ path: "/blog/test", tag: "blog" }, "test-secret");
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith("/blog/test/");
    expect(revalidateTag).toHaveBeenCalledWith("blog", "max");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("accepts one tutor's own tag, which sibling instances relay", async () => {
    const response = await post({ tags: ["cms:tutor:t-1"] }, "test-secret");
    expect(response.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("cms:tutor:t-1", "max");
  });

  it("rejects unknown tags", async () => {
    const response = await post({ tag: "not-allowed" }, "test-secret");
    expect(response.status).toBe(400);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("accepts the jobs and SEO tags the admin routes relay to siblings", async () => {
    const tags = ["jobs", "seo:redirects", "seo:canonicals", "seo:robots", "seo:sitemap"];
    const response = await post({ tags }, "test-secret");
    expect(response.status).toBe(200);
    for (const tag of tags) expect(revalidateTag).toHaveBeenCalledWith(tag, "max");
  });

  it("applies a relayed expireNow as an immediate expiry", async () => {
    const response = await post({ tags: ["cms:tutor-reviews:t-1"], expireNow: true }, "test-secret");
    expect(response.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("cms:tutor-reviews:t-1", { expire: 0 });
  });
});

