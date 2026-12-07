/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";

/**
 * The anonymous review link: limited per address so a script cannot flood the
 * moderation queue, and no cache is expired for a review nobody can see yet.
 */

const h = vi.hoisted(() => ({ create: vi.fn(async () => ({})), revalidateTag: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("next/cache", () => ({ revalidateTag: h.revalidateTag, revalidatePath: h.revalidatePath }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => null }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findFirst: async () => ({ id: "t-1", slug: "priya" }) },
    tutorReview: { findFirst: async () => null, create: h.create },
  },
}));

const { POST } = await import("../route");

let n = 0;
const review = (ip: string) =>
  POST(
    new Request("http://localhost/api/reviews/priya/", {
      method: "POST",
      headers: { "x-real-ip": ip },
      body: JSON.stringify({ authorName: "A parent", rating: 5, quote: `Lovely classes, my daughter improved a lot (${n++}).` }),
    }),
    { params: Promise.resolve({ slug: "priya" }) },
  );

describe("POST /api/reviews/<slug>/", () => {
  it("queues a review without expiring the tutor's cached profile", async () => {
    expect((await review("9.9.9.9")).status).toBe(200);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.revalidateTag).not.toHaveBeenCalled();
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it("answers the 6th review from one address inside the hour with 429", async () => {
    for (let i = 0; i < 5; i++) expect((await review("8.8.8.8")).status).toBe(200);
    h.create.mockClear();

    expect((await review("8.8.8.8")).status).toBe(429);
    expect(h.create).not.toHaveBeenCalled();
  });
});
