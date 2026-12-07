import { describe, expect, it, vi } from "vitest";

/**
 * /jobs/ and /jobs/<slug>/ were force-dynamic: a Job query per view and
 * `private, no-store`, so no CDN could cache them. As ISR pages a database
 * error must throw (ISR keeps the last good copy) instead of rendering an
 * error, or "not found", into the cache.
 */

vi.mock("@/lib/jobs", () => ({
  JOB_SEO: {},
  getPublishedJobs: vi.fn(async () => {
    throw new Error("connection refused");
  }),
  getPublishedJobBySlug: vi.fn(async () => {
    throw new Error("connection refused");
  }),
}));
vi.mock("../JobsClient", () => ({ JobsClient: () => null }));

const list = await import("../page");
const detail = await import("../[slug]/page");

describe("the jobs pages as cached (ISR) pages", () => {
  it("are not force-dynamic", () => {
    for (const page of [list, detail]) {
      expect(page).not.toHaveProperty("dynamic", "force-dynamic");
      expect(page.revalidate).toBeGreaterThan(0);
    }
    expect(detail.generateStaticParams()).toEqual([]);
  });

  it("fail on a database error instead of caching an error page", async () => {
    await expect(list.default()).rejects.toThrow("connection refused");
    await expect(detail.default({ params: Promise.resolve({ slug: "maths-tutor" }) })).rejects.toThrow(
      "connection refused",
    );
  });
});
