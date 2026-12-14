import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => { throw new Error("no db"); } }) }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: (...a: unknown[]) => unknown) => fn }));

describe("local preview", () => {
  it("serves post files in development only", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { getBlogCardPosts, getBlogPostBySlug } = await import("../blog");
    const cards = await getBlogCardPosts();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((c) => c.country === "uae" && !("body" in c))).toBe(true);
    const post = await getBlogPostBySlug("ib-subject-choices-uae");
    expect(post?.body).toContain(":::quiz");
    expect(post?.title.length).toBeGreaterThan(20);
    expect(post?.featuredImageUrl).toBe("/api/media/blog/mw4hxtuz-929c5ebc-IBGram_UAE.png");
    vi.stubEnv("NODE_ENV", "production");
    expect(await getBlogPostBySlug("ib-subject-choices-uae")).toBeNull();
    expect(await getBlogCardPosts()).toEqual([]);
    vi.unstubAllEnvs();
  });
});
