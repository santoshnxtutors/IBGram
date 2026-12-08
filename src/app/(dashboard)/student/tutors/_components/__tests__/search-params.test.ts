/**
 * The Tutors page keeps all of its state in the URL, so this file is the one
 * that proves a shared link means the same thing to the parent who opens it.
 *
 * Only the decisions are tested — the ones where a wrong answer is silent:
 * a facet that fails to narrow, a budget that excludes everybody because of a
 * stray character, an availability window that quietly assumes IST, and a
 * shortlist click that drops the filters the student just set.
 */
import { describe, expect, it } from "vitest";

import {
  activeFacetCount,
  bandFor,
  compareHref,
  matchesQuery,
  parseFilters,
  parseQuery,
  parseShortlist,
  toggleShortlistHref,
} from "../search-params";

const tutor = {
  tutorId: "t1",
  slug: "priya-menon",
  displayName: "Priya Menon",
  curricula: ["IB"],
  subjectSlugs: ["maths-aa-hl"],
  grades: [],
  modes: ["online" as const],
  citySlugs: ["gurgaon"],
  areaSlugs: [],
  languages: ["English"],
  hourlyRate: "1800",
  currency: "INR",
  availability: [],
  rating: null,
  reviewCount: 0,
  experienceYears: null,
  verified: true,
  headline: "IB Maths specialist",
  education: null,
  successRate: null,
  responseTime: null,
  availabilityText: null,
};

describe("parseFilters", () => {
  it("reads a repeated key and a comma-joined one the same way", () => {
    expect(parseFilters({ subject: ["physics", "maths"] }).subject).toEqual(["physics", "maths"]);
    // A hand-edited or shared link tends to be written the second way.
    expect(parseFilters({ subject: "physics,maths" }).subject).toEqual(["physics", "maths"]);
  });

  it("drops a facet that is empty, blank or whitespace", () => {
    expect(parseFilters({ city: ["", "  "] }).city).toEqual([]);
  });

  it("keeps a budget as a string, and never as the wrong number", () => {
    expect(parseFilters({ min: "1200", max: "2000.50" }).budgetMin).toBe("1200");
    expect(parseFilters({ min: "1200", max: "2000.50" }).budgetMax).toBe("2000.50");
    // A rupee figure is written with a comma. This read as a floor of ₹2 until
    // a split meant for the multi-value facets was taken off the single ones.
    expect(parseFilters({ min: "2,000" }).budgetMin).toBe("2000");
    expect(parseFilters({ max: "2 500" }).budgetMax).toBe("2500");
    // Dropped, not partly parsed: nothing is better than a plausible wrong
    // ceiling, which silently hides tutors the student could afford.
    expect(parseFilters({ max: "about 2000" }).budgetMax).toBeNull();
  });

  it("does not cut the typed search at a comma", () => {
    // `q` reaches the content-gap board as the term somebody searched for.
    expect(parseQuery({ q: "maths, physics" })).toBe("maths, physics");
  });

  it("refuses an unknown mode rather than passing it through", () => {
    expect(parseFilters({ mode: ["online", "telepathy"] }).mode).toEqual(["online"]);
  });

  it("has no availability facet without the viewer's timezone", () => {
    // The whole point: no zone means no guess. An `Asia/Kolkata` default would
    // show a family in Dubai the wrong hours and look confident doing it.
    expect(parseFilters({ day: ["1", "3"], from: "16:00" }).availability).toBeNull();

    const withZone = parseFilters({ day: ["1", "3"], from: "16:00", to: "18:00", tz: "Asia/Dubai" });
    expect(withZone.availability).toEqual({
      timeZone: "Asia/Dubai",
      windows: [
        { dayOfWeek: 1, startTime: "16:00", endTime: "18:00" },
        { dayOfWeek: 3, startTime: "16:00", endTime: "18:00" },
      ],
    });
  });

  it("drops a day that is not a day and a time that is not a time", () => {
    const filters = parseFilters({ day: ["1", "9", "x"], from: "25:00", tz: "UTC" });
    expect(filters.availability).toEqual({
      timeZone: "UTC",
      // An unparseable clock means "any time that day", not "no day".
      windows: [{ dayOfWeek: 1, startTime: undefined, endTime: undefined }],
    });
  });
});

describe("matchesQuery", () => {
  it("matches a name, a headline or a subject, and ignores case", () => {
    expect(matchesQuery(tutor, "priya")).toBe(true);
    expect(matchesQuery(tutor, "SPECIALIST")).toBe(true);
    expect(matchesQuery(tutor, "maths-aa")).toBe(true);
    expect(matchesQuery(tutor, "chemistry")).toBe(false);
  });

  it("matches everybody when nothing was typed", () => {
    expect(matchesQuery(tutor, "")).toBe(true);
  });
});

describe("toggleShortlistHref", () => {
  it("adds and removes while carrying every other parameter over", () => {
    const raw = { subject: "maths-aa-hl", tz: "Asia/Dubai", shortlist: "t1" };

    const added = toggleShortlistHref(raw, "/student/tutors", "t2");
    expect(parseShortlist({ shortlist: new URL(added, "https://x").searchParams.get("shortlist")! })).toEqual([
      "t1",
      "t2",
    ]);
    // Dropping `tz` here would silently switch the availability filter off on
    // the next click; dropping `subject` would reset a filter nobody touched.
    expect(added).toContain("subject=maths-aa-hl");
    expect(added).toContain("tz=Asia%2FDubai");

    const removed = toggleShortlistHref(raw, "/student/tutors", "t1");
    expect(removed).not.toContain("shortlist");
  });

  it("returns the bare path when nothing is left", () => {
    expect(toggleShortlistHref({ shortlist: "t1" }, "/student/tutors", "t1")).toBe("/student/tutors");
  });
});

describe("compareHref", () => {
  it("needs two tutors, and names the two it compares", () => {
    expect(compareHref([])).toBeNull();
    expect(compareHref(["t1"])).toBeNull();
    expect(compareHref(["t1", "t2"])).toBe("/tutor-compare/t1-vs-t2");
    // The public comparison view takes a pair. The button says "the top two"
    // rather than quietly dropping the third.
    expect(compareHref(["t1", "t2", "t3"])).toBe("/tutor-compare/t1-vs-t2");
  });
});

describe("activeFacetCount", () => {
  it("counts what is narrowing the list, and nothing else", () => {
    expect(activeFacetCount({})).toBe(0);
    // `tz` and `shortlist` are not filters.
    expect(activeFacetCount({ tz: "UTC", shortlist: "t1" })).toBe(0);
    expect(activeFacetCount({ subject: "maths", mode: "online", min: "900", q: "priya" })).toBe(4);
  });
});

describe("bandFor", () => {
  const bands = [
    { subject: "Maths AA HL ", band: 5, topicsCovered: 3, topicsTotal: 10, notes: 2 },
    { subject: "Physics", band: 0, topicsCovered: 0, topicsTotal: 0, notes: 0 },
  ];

  it("matches on lowercased, trimmed subject", () => {
    expect(bandFor(bands, " maths aa hl")?.band).toBe(5);
  });

  it("returns null for no match, no subject, no bands, or a zero band", () => {
    expect(bandFor(bands, "Chemistry")).toBeNull();
    expect(bandFor(bands, null)).toBeNull();
    expect(bandFor(null, "Maths AA HL")).toBeNull();
    expect(bandFor(bands, "physics")).toBeNull();
  });
});
