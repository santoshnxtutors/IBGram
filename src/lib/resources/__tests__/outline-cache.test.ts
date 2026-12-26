import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The course outline is read once per course and kept in memory (questions.ts), so a course
 * page open no longer reads every question of the course from the database. Each holder still
 * gets only their years and tier; a change, a failure or ten minutes makes the next open read again.
 */

const db = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { resQuestion: { findMany: db.findMany } } }));

const { OUTLINE_TTL_MS, clearOutlineCache, outlineOf } = await import("../questions");

const rows = [
  { id: "a", year: null, extended: false, mode: "bank" },
  { id: "b", year: 4, extended: false, mode: "bank" },
  { id: "c", year: 5, extended: true, mode: "bank" },
];

beforeEach(() => {
  clearOutlineCache();
  db.findMany.mockReset();
  db.findMany.mockResolvedValue(rows);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("course outline kept in memory", () => {
  it("reads each course once, however many students open it, even at the same moment", async () => {
    const [one, two] = await Promise.all([outlineOf("p1"), outlineOf("p1")]);
    await outlineOf("p1", [4, 5], true);
    expect(db.findMany).toHaveBeenCalledTimes(1);
    expect(db.findMany.mock.calls[0][0].where).toEqual({ productId: "p1", status: "published" });
    expect(one.map((q) => q.id)).toEqual(["a", "b", "c"]);
    expect(two.map((q) => q.id)).toEqual(["a", "b", "c"]);

    await outlineOf("p2");
    expect(db.findMany).toHaveBeenCalledTimes(2);
  });

  it("still gives each holder only their years and tier", async () => {
    expect((await outlineOf("p1", [4], true)).map((q) => q.id)).toEqual(["a", "b"]);
    expect((await outlineOf("p1", [4, 5], false)).map((q) => q.id)).toEqual(["a", "b"]);
    expect((await outlineOf("p1", [5], true)).map((q) => q.id)).toEqual(["a", "c"]);
    expect(db.findMany).toHaveBeenCalledTimes(1);
  });

  it("reads again after a change clears it, and after ten minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-10T10:00:00Z"));
    await outlineOf("p1");
    clearOutlineCache("p1");
    await outlineOf("p1");
    expect(db.findMany).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date(Date.parse("2027-01-10T10:00:00Z") + OUTLINE_TTL_MS - 1));
    await outlineOf("p1");
    expect(db.findMany).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date(Date.parse("2027-01-10T10:00:00Z") + OUTLINE_TTL_MS + 1));
    await outlineOf("p1");
    expect(db.findMany).toHaveBeenCalledTimes(3);
  });

  it("does not keep a failed read", async () => {
    db.findMany.mockRejectedValueOnce(new Error("database down"));
    await expect(outlineOf("p1")).rejects.toThrow("database down");
    expect((await outlineOf("p1")).map((q) => q.id)).toEqual(["a", "b", "c"]);
    expect(db.findMany).toHaveBeenCalledTimes(2);
  });
});
