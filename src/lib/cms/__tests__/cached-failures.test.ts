// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * unstable_cache keeps whatever its function resolves to. The tutor loaders used
 * to catch their own errors and resolve null, so one database timeout became
 * "no tutors" for the whole cache window: every /tutor-profile/ answered 404.
 */

const h = vi.hoisted(() => ({ store: new Map<string, unknown>(), findMany: vi.fn() }));

vi.mock("next/cache", () => ({
  // The part of the real one that matters here: a resolved value is kept, a rejection is not.
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args]);
      if (h.store.has(key)) return h.store.get(key);
      const value = await fn(...args);
      h.store.set(key, value);
      return value;
    },
}));
vi.mock("@/lib/db", () => ({ prisma: { tutor: { findMany: h.findMany } } }));

const { getPublicTutor, getPublicTutorsFromDb, queryPublicTutorRoster } = await import("../public-tutors");

const row = {
  id: "t-1",
  slug: "priya",
  displayName: "Priya",
  headline: null,
  bio: null,
  about: null,
  experienceYears: 5,
  rating: 4.8,
  hourlyRate: null,
  currency: "INR",
  avatarUrl: null,
  verified: true,
  approved: true,
  status: "active",
  faqs: [],
  _count: { reviews: 0 },
  profile: null,
  subjects: [],
  curriculums: [],
  locations: [],
};

beforeEach(() => {
  h.store.clear();
  h.findMany.mockReset();
});

describe("a database failure in the tutor loaders", () => {
  it("is not cached as 'no tutors'", async () => {
    h.findMany.mockRejectedValueOnce(new Error("connection refused"));
    expect(await getPublicTutorsFromDb()).toBeNull();

    h.findMany.mockResolvedValueOnce([row]);
    expect((await getPublicTutorsFromDb())?.map((tutor) => tutor.slug)).toEqual(["priya"]);
  });

  it("makes the profile loader throw, so the page errors instead of answering 404", async () => {
    h.findMany.mockRejectedValueOnce(new Error("connection refused"));
    await expect(getPublicTutor("priya")).rejects.toThrow("connection refused");

    h.findMany.mockResolvedValueOnce([]);
    expect(await getPublicTutor("priya")).toBeNull();
  });
});

describe("the full-roster query", () => {
  it("runs once for callers that arrive while it is in flight", async () => {
    let release!: (rows: unknown[]) => void;
    h.findMany.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

    const first = queryPublicTutorRoster();
    const second = queryPublicTutorRoster();
    release([row]);

    expect(await second).toBe(await first);
    expect(h.findMany).toHaveBeenCalledTimes(1);
  });
});
