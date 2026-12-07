import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  MIN_TERM_LENGTH,
  groupSearches,
  isLoggableTerm,
  normaliseTerm,
  shouldLogSearch,
  summariseGaps,
  type SearchRow,
} from "../gaps";

/**
 * The grouping key and the backlog ranking.
 *
 * The key is the whole feature: it is computed in the browser when a search is
 * written and again in the console when the backlog is read, so anything that
 * makes the two disagree splits one term into two entries with half the volume
 * each — and a backlog ranked by volume then ranks neither of them.
 *
 * Every expected value below is worked out by hand from the fixture, never
 * recomputed from the implementation.
 */

function row(overrides: Partial<SearchRow> & { term: string }): SearchRow {
  return {
    normalised: normaliseTerm(overrides.term),
    resultCount: 0,
    city: null,
    curriculum: null,
    createdAt: new Date("2026-11-01T10:00:00Z"),
    ...overrides,
  };
}

describe("normaliseTerm", () => {
  it("lowercases, collapses whitespace and trims", () => {
    expect(normaliseTerm("  IB   Maths\tAA\nHL  ")).toBe("ib maths aa hl");
  });

  it("groups the spellings a person actually types", () => {
    const key = "ib physics";
    expect(normaliseTerm("IB Physics")).toBe(key);
    expect(normaliseTerm("ib  physics")).toBe(key);
    expect(normaliseTerm("IB PHYSICS ")).toBe(key);
  });

  it("collapses a non-breaking space, which a paste from a website carries", () => {
    //   is the one whitespace character that looks identical on screen and
    // would otherwise produce a second, invisible backlog entry.
    expect(normaliseTerm("ib biology")).toBe("ib biology");
  });

  it("reduces whitespace-only input to the empty string", () => {
    expect(normaliseTerm("   \t \n ")).toBe("");
  });

  it("is locale-independent on a dotted capital I", () => {
    // `toLocaleLowerCase` under tr-TR gives "ıb maths" — a different key for
    // the same search depending on which machine computed it.
    expect(normaliseTerm("IB Maths")).toBe("ib maths");
  });
});

describe("isLoggableTerm", () => {
  it("rejects nothing and a single keystroke", () => {
    expect(MIN_TERM_LENGTH).toBe(2);
    expect(isLoggableTerm("")).toBe(false);
    expect(isLoggableTerm("i")).toBe(false);
    expect(isLoggableTerm("ib")).toBe(true);
  });
});

describe("shouldLogSearch", () => {
  const now = 1_000_000;

  it("logs a term never logged before", () => {
    expect(shouldLogSearch("ib maths", undefined, now)).toBe(true);
  });

  it("refuses a term too short to be a question", () => {
    expect(shouldLogSearch("i", undefined, now)).toBe(false);
    expect(shouldLogSearch("", undefined, now)).toBe(false);
  });

  it("suppresses the same term inside the repeat window", () => {
    // Nine minutes after the last write, with a ten-minute window.
    expect(shouldLogSearch("ib maths", now - 9 * 60_000, now)).toBe(false);
  });

  it("logs again once the window has passed", () => {
    expect(shouldLogSearch("ib maths", now - 10 * 60_000, now)).toBe(true);
    expect(shouldLogSearch("ib maths", now - 11 * 60_000, now)).toBe(true);
  });

  it("suppresses when the stamp is in the future", () => {
    // A corrected client clock must not open an unbounded write loop.
    expect(shouldLogSearch("ib maths", now + 60_000, now)).toBe(false);
  });

  it("honours a caller-supplied window", () => {
    expect(shouldLogSearch("ib maths", now - 5_000, now, 1_000)).toBe(true);
    expect(shouldLogSearch("ib maths", now - 500, now, 1_000)).toBe(false);
  });
});

describe("groupSearches", () => {
  it("groups spellings of one term and counts them once each", () => {
    const gaps = groupSearches([
      row({ term: "IB Maths", createdAt: new Date("2026-11-01T10:00:00Z") }),
      row({ term: "ib  maths", createdAt: new Date("2026-11-02T10:00:00Z") }),
      row({ term: "IB MATHS ", createdAt: new Date("2026-11-03T10:00:00Z") }),
    ]);

    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.normalised).toBe("ib maths");
    expect(gaps[0]!.searches).toBe(3);
    expect(gaps[0]!.zeroResults).toBe(3);
    expect(gaps[0]!.unmet).toBe(true);
    // The newest row's raw spelling, so the table shows what was last typed.
    expect(gaps[0]!.term).toBe("IB MATHS ");
    expect(gaps[0]!.firstSeen).toEqual(new Date("2026-11-01T10:00:00Z"));
    expect(gaps[0]!.lastSeen).toEqual(new Date("2026-11-03T10:00:00Z"));
  });

  it("re-normalises a stored key that does not match today's rule", () => {
    // A row written by an older writer, or by hand. Trusting the stored key
    // would list the same search twice with its volume split.
    const gaps = groupSearches([
      row({ term: "IB Chemistry", normalised: "IB  Chemistry" }),
      row({ term: "ib chemistry" }),
    ]);

    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.normalised).toBe("ib chemistry");
    expect(gaps[0]!.searches).toBe(2);
  });

  it("drops a row whose term normalises to nothing", () => {
    expect(groupSearches([row({ term: "   ", normalised: "   " })])).toEqual([]);
  });

  it("keeps the best result count ever seen, so one bad session is not a gap", () => {
    const gaps = groupSearches([
      row({ term: "economics", resultCount: 0 }),
      row({ term: "economics", resultCount: 4 }),
      row({ term: "economics", resultCount: 2 }),
    ]);

    expect(gaps[0]!.bestResultCount).toBe(4);
    expect(gaps[0]!.zeroResults).toBe(1);
    expect(gaps[0]!.unmet).toBe(false);
  });

  it("treats a nonsense result count as nothing found", () => {
    // `resultCount` is written from a browser; a negative or fractional value
    // must not read as "served".
    const gaps = groupSearches([
      row({ term: "art history", resultCount: -5 }),
      row({ term: "art history", resultCount: Number.NaN }),
    ]);

    expect(gaps[0]!.bestResultCount).toBe(0);
    expect(gaps[0]!.zeroResults).toBe(2);
    expect(gaps[0]!.unmet).toBe(true);
  });

  it("collects the facets, deduped and sorted, ignoring blanks", () => {
    const gaps = groupSearches([
      row({ term: "psychology", city: "Mumbai", curriculum: "IB" }),
      row({ term: "psychology", city: "Gurgaon", curriculum: "IB" }),
      row({ term: "psychology", city: "  ", curriculum: "IGCSE" }),
      row({ term: "psychology", city: " Mumbai ", curriculum: null }),
    ]);

    expect(gaps[0]!.cities).toEqual(["Gurgaon", "Mumbai"]);
    expect(gaps[0]!.curricula).toEqual(["IB", "IGCSE"]);
  });

  it("ranks never-served first, then partly served, then served", () => {
    const gaps = groupSearches([
      // Served every time, highest volume of all — must still sort last.
      row({ term: "biology", resultCount: 6 }),
      row({ term: "biology", resultCount: 6 }),
      row({ term: "biology", resultCount: 6 }),
      row({ term: "biology", resultCount: 6 }),
      // Served once, failed twice.
      row({ term: "latin", resultCount: 3 }),
      row({ term: "latin", resultCount: 0 }),
      row({ term: "latin", resultCount: 0 }),
      // Never served, two searches.
      row({ term: "mandarin" }),
      row({ term: "mandarin" }),
    ]);

    expect(gaps.map((gap) => gap.normalised)).toEqual(["mandarin", "latin", "biology"]);
  });

  it("ranks by volume inside a tier", () => {
    const gaps = groupSearches([
      row({ term: "music theory" }),
      row({ term: "ib music" }),
      row({ term: "ib music" }),
      row({ term: "ib music" }),
      row({ term: "philosophy" }),
      row({ term: "philosophy" }),
    ]);

    expect(gaps.map((gap) => [gap.normalised, gap.searches])).toEqual([
      ["ib music", 3],
      ["philosophy", 2],
      ["music theory", 1],
    ]);
  });

  it("breaks an exact tie by recency, then alphabetically", () => {
    const gaps = groupSearches([
      row({ term: "sociology", createdAt: new Date("2026-11-05T10:00:00Z") }),
      row({ term: "geography", createdAt: new Date("2026-11-09T10:00:00Z") }),
      // Same volume and the same timestamp as geography: the name decides, so
      // the order does not change between two renders of the same data.
      row({ term: "astronomy", createdAt: new Date("2026-11-09T10:00:00Z") }),
    ]);

    expect(gaps.map((gap) => gap.normalised)).toEqual(["astronomy", "geography", "sociology"]);
  });

  it("returns nothing for no rows", () => {
    expect(groupSearches([])).toEqual([]);
  });
});

describe("summariseGaps", () => {
  it("counts searches, terms and the unserved share by hand", () => {
    const gaps = groupSearches([
      row({ term: "mandarin" }),
      row({ term: "mandarin" }),
      row({ term: "latin", resultCount: 3 }),
      row({ term: "latin", resultCount: 0 }),
      row({ term: "biology", resultCount: 6 }),
    ]);

    // 5 rows, 3 terms; "mandarin" is the only never-served term; the searches
    // that found nothing are mandarin's 2 plus latin's 1.
    expect(summariseGaps(gaps)).toEqual({
      searches: 5,
      terms: 3,
      unmetTerms: 1,
      unmetSearches: 3,
    });
  });

  it("summarises an empty backlog to zeroes", () => {
    expect(summariseGaps([])).toEqual({ searches: 0, terms: 0, unmetTerms: 0, unmetSearches: 0 });
  });
});
