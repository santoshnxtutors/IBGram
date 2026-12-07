import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  create: vi.fn(),
  getServerUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { searchLog: { create: h.create } } }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));

const { logSearch } = await import("../log");

/**
 * The writer.
 *
 * It sits on a public POST endpoint (that is what a server action is) on the
 * path a student takes to find a tutor, so the two things under test are the
 * trust boundary and the silence. Everything it receives is a claim from a
 * browser, and nothing it does may ever reach the page.
 */

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "user-1" });
  h.create.mockResolvedValue({ id: "log-1" });
});

function dataOf(): Record<string, unknown> {
  return h.create.mock.calls[0]![0].data as Record<string, unknown>;
}

describe("logSearch", () => {
  it("writes the raw term, the grouping key and the session's user", async () => {
    await logSearch({ term: "  IB   Maths AA HL ", resultCount: 0, sourcePage: "/student/tutors" });

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(dataOf()).toEqual({
      term: "IB   Maths AA HL",
      normalised: "ib maths aa hl",
      resultCount: 0,
      city: null,
      curriculum: null,
      sourcePage: "/student/tutors",
      userId: "user-1",
    });
  });

  it("records the facets it is given, and blanks as not recorded", async () => {
    await logSearch({ term: "psychology", resultCount: 3, city: " Mumbai ", curriculum: "   " });

    expect(dataOf()).toMatchObject({ city: "Mumbai", curriculum: null, resultCount: 3 });
  });

  it("refuses an empty term, which would group under a key nobody searched", async () => {
    await logSearch({ term: "", resultCount: 0 });
    await logSearch({ term: "   \t ", resultCount: 0 });
    await logSearch({ term: "i", resultCount: 0 });

    expect(h.create).not.toHaveBeenCalled();
  });

  it("writes nothing without a session, so an anonymous POST cannot fill the table", async () => {
    h.getServerUser.mockResolvedValue(null);
    await logSearch({ term: "ib maths", resultCount: 0 });

    expect(h.create).not.toHaveBeenCalled();
  });

  it("checks the term before it checks the session, so junk costs no backend call", async () => {
    await logSearch({ term: "", resultCount: 0 });
    expect(h.getServerUser).not.toHaveBeenCalled();
  });

  it("caps a pasted essay at 200 characters", async () => {
    await logSearch({ term: "x".repeat(5000), resultCount: 0 });

    const data = dataOf();
    expect((data.term as string).length).toBe(200);
    expect((data.normalised as string).length).toBe(200);
  });

  it("clamps a result count a browser could have made up", async () => {
    await logSearch({ term: "art history", resultCount: -5 });
    expect(dataOf().resultCount).toBe(0);

    h.create.mockClear();
    await logSearch({ term: "art history", resultCount: 3.7 });
    expect(dataOf().resultCount).toBe(3);

    h.create.mockClear();
    await logSearch({ term: "art history", resultCount: Number.NaN });
    expect(dataOf().resultCount).toBe(0);
  });

  it("never throws when the database is down", async () => {
    h.create.mockRejectedValue(new Error("too many connections"));
    await expect(logSearch({ term: "ib maths", resultCount: 0 })).resolves.toBeUndefined();
  });

  it("never throws when the session lookup fails", async () => {
    h.getServerUser.mockRejectedValue(new Error("backend unreachable"));
    await expect(logSearch({ term: "ib maths", resultCount: 0 })).resolves.toBeUndefined();
    expect(h.create).not.toHaveBeenCalled();
  });
});
