import { describe, expect, it } from "vitest";

import {
  type AvailabilitySlot,
  type FilterableTutor,
  filterTutors,
  matchesAvailability,
  parseClock,
  shortlistCompare,
  zoneOffsetMinutes,
} from "@/lib/student/tutor-filters";

/** A deliberately bare tutor. Each test adds only the fields it is about. */
function tutor(overrides: Partial<FilterableTutor> & { tutorId: string }): FilterableTutor {
  return {
    slug: overrides.tutorId,
    displayName: overrides.tutorId,
    curricula: [],
    subjectSlugs: [],
    grades: [],
    modes: [],
    citySlugs: [],
    areaSlugs: [],
    languages: [],
    hourlyRate: null,
    currency: "INR",
    availability: [],
    rating: null,
    reviewCount: 0,
    experienceYears: null,
    verified: true,
    headline: null,
    education: null,
    successRate: null,
    responseTime: null,
    availabilityText: null,
    ...overrides,
  };
}

function slot(overrides: Partial<AvailabilitySlot> = {}): AvailabilitySlot {
  return {
    dayOfWeek: 1,
    startTime: "16:00",
    endTime: "18:00",
    timezone: "Asia/Kolkata",
    isActive: true,
    ...overrides,
  };
}

const ids = (result: { tutors: FilterableTutor[] }) => result.tutors.map((t) => t.tutorId);

/** A Monday. Used wherever the test is not about the date. */
const MONDAY = Date.parse("2026-07-13T06:00:00Z");

describe("parseClock", () => {
  it("reads HH:MM and H:MM", () => {
    expect(parseClock("16:30")).toBe(16 * 60 + 30);
    expect(parseClock("9:05")).toBe(9 * 60 + 5);
    expect(parseClock("00:00")).toBe(0);
    expect(parseClock("23:59")).toBe(23 * 60 + 59);
  });

  it("refuses times that are not times rather than guessing", () => {
    // 24:00 is the interesting one: it parses as digits but is not a clock
    // reading, and guessing "midnight" invents an hour of availability.
    for (const bad of ["24:00", "23:60", "99:99", "16", "16:0", "", "  ", "abc", "16:30:00"]) {
      expect(parseClock(bad), bad).toBeNull();
    }
    expect(parseClock(null)).toBeNull();
    expect(parseClock(undefined)).toBeNull();
  });
});

describe("zoneOffsetMinutes", () => {
  const jan = new Date("2026-01-15T12:00:00Z");
  const jul = new Date("2026-07-15T12:00:00Z");

  it("reads a fixed offset, including the half-hour ones", () => {
    expect(zoneOffsetMinutes(jan, "Asia/Kolkata")).toBe(330);
    expect(zoneOffsetMinutes(jul, "Asia/Kolkata")).toBe(330);
    expect(zoneOffsetMinutes(jan, "Asia/Dubai")).toBe(240);
  });

  it("reports zero for UTC, which Intl spells as a bare GMT", () => {
    expect(zoneOffsetMinutes(jan, "UTC")).toBe(0);
    expect(zoneOffsetMinutes(jan, "Europe/London")).toBe(0);
  });

  it("follows DST instead of a table", () => {
    expect(zoneOffsetMinutes(jul, "Europe/London")).toBe(60);
    expect(zoneOffsetMinutes(jan, "America/Los_Angeles")).toBe(-480);
    expect(zoneOffsetMinutes(jul, "America/Los_Angeles")).toBe(-420);
    // Southern hemisphere: the sign of the seasonal change is the other way.
    expect(zoneOffsetMinutes(jan, "Australia/Sydney")).toBe(660);
    expect(zoneOffsetMinutes(jul, "Australia/Sydney")).toBe(600);
  });

  it("returns null for a zone name that is not one", () => {
    expect(zoneOffsetMinutes(jan, "Mars/Olympus")).toBeNull();
    expect(zoneOffsetMinutes(jan, "")).toBeNull();
  });
});

describe("filterTutors — an empty filter value is not a filter", () => {
  const all = [tutor({ tutorId: "a", subjectSlugs: ["physics"] }), tutor({ tutorId: "b" })];

  it("narrows nothing for every shape of 'no opinion'", () => {
    // The classic bug: a select whose placeholder submits "" matches no
    // tutor's subject slug and empties the whole directory on first paint.
    for (const value of ["", "   ", [], [""], ["  "], null, undefined] as const) {
      const result = filterTutors(all, { subject: value }, MONDAY);
      expect(ids(result), JSON.stringify(value)).toEqual(["a", "b"]);
      expect(result.invite).toBe(false);
      expect(result.applied.subject).toEqual([]);
    }
  });

  it("treats no filters at all as the whole directory", () => {
    expect(ids(filterTutors(all, {}, MONDAY))).toEqual(["a", "b"]);
  });
});

describe("filterTutors — each facet narrows", () => {
  it("matches subject slugs, ignoring case and padding on both sides", () => {
    const all = [
      tutor({ tutorId: "phys", subjectSlugs: ["Physics", "maths"] }),
      tutor({ tutorId: "chem", subjectSlugs: ["chemistry"] }),
    ];
    expect(ids(filterTutors(all, { subject: " PHYSICS " }, MONDAY))).toEqual(["phys"]);
    expect(ids(filterTutors(all, { subject: ["physics", "chemistry"] }, MONDAY))).toEqual([
      "phys",
      "chem",
    ]);
  });

  it("lets BOTH on either side match any curriculum", () => {
    const all = [
      tutor({ tutorId: "ib", curricula: ["IB"] }),
      tutor({ tutorId: "igcse", curricula: ["IGCSE"] }),
      tutor({ tutorId: "both", curricula: ["BOTH"] }),
    ];
    // The broadest tutors on the platform must not be the least findable.
    expect(ids(filterTutors(all, { curriculum: "IB" }, MONDAY))).toEqual(["ib", "both"]);
    expect(ids(filterTutors(all, { curriculum: "IGCSE" }, MONDAY))).toEqual(["igcse", "both"]);
    expect(ids(filterTutors(all, { curriculum: "BOTH" }, MONDAY))).toEqual(["ib", "igcse", "both"]);
  });

  it("satisfies hybrid with online-plus-home as well as with hybrid", () => {
    const all = [
      tutor({ tutorId: "hybrid", modes: ["hybrid"] }),
      tutor({ tutorId: "split", modes: ["online", "home"] }),
      tutor({ tutorId: "online", modes: ["online"] }),
    ];
    expect(ids(filterTutors(all, { mode: "hybrid" }, MONDAY))).toEqual(["hybrid", "split"]);
    expect(ids(filterTutors(all, { mode: "home" }, MONDAY))).toEqual(["split"]);
    expect(ids(filterTutors(all, { mode: "online" }, MONDAY))).toEqual(["split", "online"]);
  });

  it("keeps mode and city independent, so online-plus-a-city is not empty", () => {
    // A student ticking "online" may still name a city because they want
    // somebody in their own timezone. Folding city into mode kills that search.
    const all = [
      tutor({ tutorId: "gg", modes: ["online"], citySlugs: ["gurgaon"] }),
      tutor({ tutorId: "mum", modes: ["online"], citySlugs: ["mumbai"] }),
    ];
    expect(ids(filterTutors(all, { mode: "online", city: "gurgaon" }, MONDAY))).toEqual(["gg"]);
  });

  it("matches city, area, grade and language", () => {
    const all = [
      tutor({
        tutorId: "match",
        citySlugs: ["gurgaon"],
        areaSlugs: ["dlf-phase-1"],
        grades: ["Grade 10"],
        languages: ["English", "Hindi"],
      }),
      tutor({ tutorId: "other", citySlugs: ["noida"], grades: ["Grade 12"], languages: ["Tamil"] }),
    ];
    expect(ids(filterTutors(all, { city: "gurgaon" }, MONDAY))).toEqual(["match"]);
    expect(ids(filterTutors(all, { area: "dlf-phase-1" }, MONDAY))).toEqual(["match"]);
    expect(ids(filterTutors(all, { grade: "grade 10" }, MONDAY))).toEqual(["match"]);
    expect(ids(filterTutors(all, { language: "hindi" }, MONDAY))).toEqual(["match"]);
  });
});

describe("filterTutors — unknown never matches", () => {
  it("hides a tutor with no published rate from a budget search", () => {
    const all = [
      tutor({ tutorId: "priced", hourlyRate: "1500.00" }),
      tutor({ tutorId: "unpriced", hourlyRate: null }),
    ];
    // A student who filtered to "under 2000" and gets quoted 5000 has been
    // lied to by the interface. A short list has a cure; a padded one does not.
    expect(ids(filterTutors(all, { budgetMax: "2000" }, MONDAY))).toEqual(["priced"]);
    expect(ids(filterTutors(all, {}, MONDAY))).toEqual(["priced", "unpriced"]);
  });

  it("hides a tutor with no recorded level from a grade search", () => {
    const all = [tutor({ tutorId: "stated", grades: ["Grade 10"] }), tutor({ tutorId: "blank" })];
    expect(ids(filterTutors(all, { grade: "Grade 10" }, MONDAY))).toEqual(["stated"]);
  });

  it("hides a tutor with no availability rows from a time search", () => {
    const all = [tutor({ tutorId: "free", availability: [slot()] }), tutor({ tutorId: "silent" })];
    const result = filterTutors(
      all,
      { availability: { timeZone: "Asia/Kolkata", windows: [{ dayOfWeek: 1 }] } },
      MONDAY,
    );
    expect(ids(result)).toEqual(["free"]);
  });

  it("excludes a rate the money layer refuses rather than treating it as zero", () => {
    const all = [
      tutor({ tutorId: "ok", hourlyRate: "1200" }),
      tutor({ tutorId: "junk", hourlyRate: "about two thousand" }),
      tutor({ tutorId: "empty", hourlyRate: "   " }),
    ];
    expect(ids(filterTutors(all, { budgetMax: "5000" }, MONDAY))).toEqual(["ok"]);
  });
});

describe("filterTutors — budget bounds", () => {
  const all = [
    tutor({ tutorId: "cheap", hourlyRate: "999.99" }),
    tutor({ tutorId: "edge-lo", hourlyRate: "1000.00" }),
    tutor({ tutorId: "mid", hourlyRate: "1500" }),
    tutor({ tutorId: "edge-hi", hourlyRate: "2000" }),
    tutor({ tutorId: "dear", hourlyRate: "2000.01" }),
  ];

  it("includes both endpoints", () => {
    // Inclusive, so a tutor charging exactly the stated maximum is affordable.
    expect(ids(filterTutors(all, { budgetMin: "1000", budgetMax: "2000" }, MONDAY))).toEqual([
      "edge-lo",
      "mid",
      "edge-hi",
    ]);
  });

  it("applies a lone bound on its own", () => {
    expect(ids(filterTutors(all, { budgetMax: "1000" }, MONDAY))).toEqual(["cheap", "edge-lo"]);
    expect(ids(filterTutors(all, { budgetMin: "2000" }, MONDAY))).toEqual(["edge-hi", "dear"]);
  });

  it("compares decimals exactly, not as floats", () => {
    // 0.1 + 0.2 territory: a float comparison of these two is a coin toss.
    const pennies = [
      tutor({ tutorId: "under", hourlyRate: "1000.29" }),
      tutor({ tutorId: "exact", hourlyRate: "1000.30" }),
      tutor({ tutorId: "over", hourlyRate: "1000.31" }),
    ];
    expect(ids(filterTutors(pennies, { budgetMax: "1000.30" }, MONDAY))).toEqual([
      "under",
      "exact",
    ]);
  });

  it("returns nothing, and the invite state, for an inverted budget", () => {
    const result = filterTutors(all, { budgetMin: "3000", budgetMax: "1000" }, MONDAY);
    expect(result.tutors).toEqual([]);
    expect(result.invite).toBe(true);
  });

  it("ignores a budget bound that is not an amount", () => {
    // A junk bound is no opinion about that end, not a wall.
    expect(ids(filterTutors(all, { budgetMax: "lots" }, MONDAY))).toEqual(all.map((t) => t.tutorId));
  });
});

describe("filterTutors — combined filters intersect, never union", () => {
  it("returns nothing when two filters each match but their intersection is empty", () => {
    const all = [
      tutor({ tutorId: "ib-chem", curricula: ["IB"], subjectSlugs: ["chemistry"] }),
      tutor({ tutorId: "igcse-phys", curricula: ["IGCSE"], subjectSlugs: ["physics"] }),
    ];
    // Each facet on its own finds somebody...
    expect(ids(filterTutors(all, { curriculum: "IB" }, MONDAY))).toEqual(["ib-chem"]);
    expect(ids(filterTutors(all, { subject: "physics" }, MONDAY))).toEqual(["igcse-phys"]);
    // ...and together they find nobody. A union would wrongly return both.
    const both = filterTutors(all, { curriculum: "IB", subject: "physics" }, MONDAY);
    expect(both.tutors).toEqual([]);
    expect(both.invite).toBe(true);
  });

  it("intersects all eight facets at once", () => {
    const fit = tutor({
      tutorId: "fit",
      curricula: ["IB"],
      subjectSlugs: ["physics"],
      grades: ["IB DP Year 1"],
      modes: ["online"],
      citySlugs: ["gurgaon"],
      areaSlugs: ["sector-54"],
      languages: ["English"],
      hourlyRate: "1800",
      availability: [slot({ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" })],
    });
    const nearly = { ...fit, tutorId: "nearly", languages: ["French"] };
    const filters = {
      curriculum: "IB",
      subject: "physics",
      grade: "ib dp year 1",
      mode: "online" as const,
      city: "gurgaon",
      area: "sector-54",
      language: "english",
      budgetMin: "1000",
      budgetMax: "2000",
      availability: {
        timeZone: "Asia/Kolkata",
        windows: [{ dayOfWeek: 1, startTime: "17:00", endTime: "19:00" }],
      },
    };
    const result = filterTutors([fit, nearly], filters, MONDAY);
    expect(ids(result)).toEqual(["fit"]);
  });
});

describe("filterTutors — result shape", () => {
  it("preserves input order rather than re-ranking", () => {
    const all = [
      tutor({ tutorId: "third", rating: 3, subjectSlugs: ["maths"] }),
      tutor({ tutorId: "first", rating: 5, subjectSlugs: ["maths"] }),
      tutor({ tutorId: "second", rating: 4, subjectSlugs: ["maths"] }),
    ];
    expect(ids(filterTutors(all, { subject: "maths" }, MONDAY))).toEqual([
      "third",
      "first",
      "second",
    ]);
  });

  it("reports an empty directory as the invite state", () => {
    const result = filterTutors([], { subject: "physics" }, MONDAY);
    expect(result.invite).toBe(true);
  });

  it("reports the normalised facets, for the lead a failed search raises", () => {
    const result = filterTutors(
      [],
      {
        subject: [" Physics ", "physics", ""],
        curriculum: "ib",
        city: null,
        budgetMax: "  2000  ",
      },
      MONDAY,
    );
    // Deduplicated and trimmed, so `Lead.subject` gets one clean value.
    expect(result.applied.subject).toEqual(["physics"]);
    expect(result.applied.curriculum).toEqual(["ib"]);
    expect(result.applied.city).toEqual([]);
    expect(result.applied.budgetMax).toBe("2000");
    expect(result.applied.availability).toBeNull();
  });

  it("does not mutate the array it was given", () => {
    const all = [tutor({ tutorId: "a" }), tutor({ tutorId: "b" })];
    const snapshot = all.map((t) => t.tutorId);
    filterTutors(all, { subject: "physics" }, MONDAY);
    expect(all.map((t) => t.tutorId)).toEqual(snapshot);
  });
});

describe("matchesAvailability — overlap, not containment", () => {
  const ist = (windows: { dayOfWeek: number; startTime?: string; endTime?: string }[]) => ({
    timeZone: "Asia/Kolkata",
    windows,
  });

  it("matches a partial overlap", () => {
    const t = { availability: [slot({ startTime: "17:00", endTime: "20:00" })] };
    // Student free 16:00-18:00, tutor teaches 17:00-20:00: they meet at 17:00.
    expect(matchesAvailability(t, ist([{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }]), MONDAY)).toBe(true);
  });

  it("does not match intervals that merely touch", () => {
    const t = { availability: [slot({ startTime: "18:00", endTime: "20:00" })] };
    // Half-open: a slot starting exactly when the window closes is not a class.
    expect(matchesAvailability(t, ist([{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }]), MONDAY)).toBe(false);
    const before = { availability: [slot({ startTime: "14:00", endTime: "16:00" })] };
    expect(matchesAvailability(before, ist([{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }]), MONDAY)).toBe(false);
  });

  it("matches a one-minute overlap at either end", () => {
    const late = { availability: [slot({ startTime: "17:59", endTime: "21:00" })] };
    expect(matchesAvailability(late, ist([{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }]), MONDAY)).toBe(true);
    const early = { availability: [slot({ startTime: "14:00", endTime: "16:01" })] };
    expect(matchesAvailability(early, ist([{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }]), MONDAY)).toBe(true);
  });

  it("treats a window with no clock as the whole day, and keeps days apart", () => {
    const t = { availability: [slot({ dayOfWeek: 1, startTime: "06:00", endTime: "07:00" })] };
    expect(matchesAvailability(t, ist([{ dayOfWeek: 1 }]), MONDAY)).toBe(true);
    expect(matchesAvailability(t, ist([{ dayOfWeek: 2 }]), MONDAY)).toBe(false);
  });

  it("matches if any one window hits", () => {
    const t = { availability: [slot({ dayOfWeek: 3, startTime: "10:00", endTime: "11:00" })] };
    expect(
      matchesAvailability(t, ist([{ dayOfWeek: 1 }, { dayOfWeek: 3 }, { dayOfWeek: 5 }]), MONDAY),
    ).toBe(true);
  });

  it("returns false when the student asked but every window was malformed", () => {
    const t = { availability: [slot()] };
    // "I asked for 25:00" is not the same as "I have no opinion" — the filter
    // was set, so nothing can satisfy it.
    expect(matchesAvailability(t, ist([{ dayOfWeek: 1, startTime: "25:00" }]), MONDAY)).toBe(false);
    expect(matchesAvailability(t, ist([{ dayOfWeek: 9 }]), MONDAY)).toBe(false);
    expect(
      matchesAvailability(t, ist([{ dayOfWeek: 1, startTime: "18:00", endTime: "16:00" }]), MONDAY),
    ).toBe(false);
  });

  it("drops a slot it cannot read instead of throwing", () => {
    const t = {
      availability: [
        slot({ startTime: "nonsense" }),
        slot({ endTime: "16:00", startTime: "18:00" }),
        slot({ timezone: "Mars/Olympus" }),
        slot({ dayOfWeek: 11 }),
      ],
    };
    expect(matchesAvailability(t, ist([{ dayOfWeek: 1 }]), MONDAY)).toBe(false);
  });
});

describe("matchesAvailability — timezones and DST", () => {
  it("reads the student's window in the student's own zone", () => {
    const t = { availability: [slot({ dayOfWeek: 1, startTime: "18:00", endTime: "20:00" })] };
    // IST is +05:30 and Dubai is +04:00, so the tutor's 18:00-20:00 slot is
    // 16:30-18:30 to a student in Dubai. Reading the student's clock as if it
    // were the tutor's would be ninety minutes wrong in every direction.
    const dubai = (startTime: string, endTime: string) => ({
      timeZone: "Asia/Dubai",
      windows: [{ dayOfWeek: 1, startTime, endTime }],
    });
    expect(matchesAvailability(t, dubai("16:00", "17:00"), MONDAY)).toBe(true);
    expect(matchesAvailability(t, dubai("18:00", "20:00"), MONDAY)).toBe(true);
    // Before it opens and after it closes, in Dubai terms.
    expect(matchesAvailability(t, dubai("14:00", "16:00"), MONDAY)).toBe(false);
    expect(matchesAvailability(t, dubai("18:30", "20:00"), MONDAY)).toBe(false);
  });

  it("is an identity when both sides share a zone", () => {
    const t = { availability: [slot({ startTime: "16:00", endTime: "18:00" })] };
    expect(
      matchesAvailability(
        t,
        { timeZone: "Asia/Kolkata", windows: [{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00" }] },
        MONDAY,
      ),
    ).toBe(true);
  });

  it("moves the answer across a DST change", () => {
    const t = { availability: [slot({ dayOfWeek: 1, startTime: "18:00", endTime: "19:00" })] };
    // 18:00-19:00 IST is 12:30-13:30 in London in winter (GMT) and 13:30-14:30
    // in summer (BST). The same search gives a different answer in July.
    const londonWinter = {
      timeZone: "Europe/London",
      windows: [{ dayOfWeek: 1, startTime: "12:30", endTime: "13:30" }],
    };
    const jan = Date.parse("2026-01-12T09:00:00Z");
    const jul = Date.parse("2026-07-13T09:00:00Z");
    expect(matchesAvailability(t, londonWinter, jan)).toBe(true);
    expect(matchesAvailability(t, londonWinter, jul)).toBe(false);

    const londonSummer = {
      timeZone: "Europe/London",
      windows: [{ dayOfWeek: 1, startTime: "13:30", endTime: "14:30" }],
    };
    expect(matchesAvailability(t, londonSummer, jul)).toBe(true);
    expect(matchesAvailability(t, londonSummer, jan)).toBe(false);
  });

  it("rolls the weekday when the shift crosses midnight", () => {
    // Monday 02:00-03:00 IST is Sunday 12:30-13:30 in Los Angeles (PDT).
    const t = { availability: [slot({ dayOfWeek: 1, startTime: "02:00", endTime: "03:00" })] };
    const la = "America/Los_Angeles";
    expect(
      matchesAvailability(t, { timeZone: la, windows: [{ dayOfWeek: 0 }] }, MONDAY),
    ).toBe(true);
    expect(
      matchesAvailability(t, { timeZone: la, windows: [{ dayOfWeek: 1 }] }, MONDAY),
    ).toBe(false);
    expect(
      matchesAvailability(
        t,
        { timeZone: la, windows: [{ dayOfWeek: 0, startTime: "13:00", endTime: "14:00" }] },
        MONDAY,
      ),
    ).toBe(true);
  });

  it("wraps across the week boundary in both directions", () => {
    // Sunday 02:00 IST viewed from Los Angeles is Saturday 12:30 — week-minute
    // zero minus the shift, which a naive clamp would lose entirely.
    const sunday = { availability: [slot({ dayOfWeek: 0, startTime: "02:00", endTime: "03:00" })] };
    expect(
      matchesAvailability(
        sunday,
        { timeZone: "America/Los_Angeles", windows: [{ dayOfWeek: 6 }] },
        MONDAY,
      ),
    ).toBe(true);

    // And the other way: Saturday 23:00 IST is Sunday 03:30 in Sydney.
    const saturday = {
      availability: [slot({ dayOfWeek: 6, startTime: "23:00", endTime: "23:59" })],
    };
    expect(
      matchesAvailability(
        saturday,
        { timeZone: "Australia/Sydney", windows: [{ dayOfWeek: 0 }] },
        MONDAY,
      ),
    ).toBe(true);
  });
});

describe("matchesAvailability — the slot's own lifetime", () => {
  const anyMonday = { timeZone: "Asia/Kolkata", windows: [{ dayOfWeek: 1 }] };

  it("ignores an inactive slot", () => {
    expect(matchesAvailability({ availability: [slot({ isActive: false })] }, anyMonday, MONDAY)).toBe(false);
  });

  it("treats a missing isActive as active, matching the schema default", () => {
    // `isActive` defaults to true in the schema, so an absent flag must not
    // read as "switched off" — that would hide every slot a lean loader
    // forgot to select.
    const withoutFlag: AvailabilitySlot = {
      dayOfWeek: 1,
      startTime: "16:00",
      endTime: "18:00",
      timezone: "Asia/Kolkata",
    };
    expect(matchesAvailability({ availability: [withoutFlag] }, anyMonday, MONDAY)).toBe(true);
  });

  it("ignores a slot whose term has not started", () => {
    const future = slot({ effectiveFrom: new Date("2026-09-01T00:00:00Z") });
    expect(matchesAvailability({ availability: [future] }, anyMonday, MONDAY)).toBe(false);
  });

  it("treats both effective endpoints as inclusive", () => {
    const from = Date.parse("2026-07-13T06:00:00Z");
    const exactly = slot({ effectiveFrom: new Date(from), effectiveTo: new Date(from) });
    // Starting exactly now counts, and ending exactly now still counts: a term
    // that ends on Friday must not switch off on Friday morning.
    expect(matchesAvailability({ availability: [exactly] }, anyMonday, from)).toBe(true);
    expect(matchesAvailability({ availability: [exactly] }, anyMonday, from - 1)).toBe(false);
    expect(matchesAvailability({ availability: [exactly] }, anyMonday, from + 1)).toBe(false);
  });

  it("accepts ISO strings as well as Dates for the effective dates", () => {
    const ended = slot({ effectiveTo: "2026-01-01T00:00:00Z" });
    expect(matchesAvailability({ availability: [ended] }, anyMonday, MONDAY)).toBe(false);
    const live = slot({ effectiveFrom: "2026-01-01T00:00:00Z" });
    expect(matchesAvailability({ availability: [live] }, anyMonday, MONDAY)).toBe(true);
  });

  it("ignores an unparseable effective date rather than hiding the slot", () => {
    // A junk date is missing data about the term, not evidence the slot ended.
    const junk = slot({ effectiveFrom: "not a date", effectiveTo: "also not" });
    expect(matchesAvailability({ availability: [junk] }, anyMonday, MONDAY)).toBe(true);
  });

  it("accepts a Date for now as readily as a number", () => {
    expect(matchesAvailability({ availability: [slot()] }, anyMonday, new Date(MONDAY))).toBe(true);
  });
});

describe("shortlistCompare", () => {
  const priya = tutor({
    tutorId: "priya",
    displayName: "Priya",
    subjectSlugs: ["physics", "maths"],
    education: "MSc Physics, IIT Delhi\nB.Ed",
    experienceYears: 9,
    rating: 4.9,
    reviewCount: 23,
    successRate: "92% scored 6 or 7",
    responseTime: "Within 2 hours",
    availabilityText: "Weekday evenings",
    hourlyRate: "1500",
    currency: "INR",
  });
  const amit = tutor({ tutorId: "amit", displayName: "Amit", experienceYears: 1 });

  const cell = (c: ReturnType<typeof shortlistCompare>, key: string, tutorId: string) =>
    c.rows.find((row) => row.key === key)?.cells.find((entry) => entry.tutorId === tutorId)?.value;

  it("orders columns the way the student added them, not the way the list arrived", () => {
    const compared = shortlistCompare([priya, amit], ["amit", "priya"]);
    expect(compared.tutors.map((t) => t.tutorId)).toEqual(["amit", "priya"]);
    expect(compared.rows[0].cells.map((c) => c.tutorId)).toEqual(["amit", "priya"]);
  });

  it("reports an id it could not find instead of silently dropping a column", () => {
    const compared = shortlistCompare([priya], ["priya", "unpublished"]);
    expect(compared.tutors.map((t) => t.tutorId)).toEqual(["priya"]);
    expect(compared.missingIds).toEqual(["unpublished"]);
    expect(compared.rows[0].cells).toHaveLength(1);
  });

  it("collapses a duplicated id to one column", () => {
    const compared = shortlistCompare([priya, amit], ["priya", "priya", "amit"]);
    expect(compared.tutors.map((t) => t.tutorId)).toEqual(["priya", "amit"]);
  });

  it("returns the row set with no cells for an empty shortlist", () => {
    const compared = shortlistCompare([priya], []);
    expect(compared.tutors).toEqual([]);
    expect(compared.rows.length).toBeGreaterThan(0);
    expect(compared.rows.every((row) => row.cells.length === 0)).toBe(true);
  });

  it("reads the real values", () => {
    const compared = shortlistCompare([priya], ["priya"]);
    expect(cell(compared, "expertise", "priya")).toBe("physics, maths");
    // One qualification per line in the source; a run-on sentence otherwise.
    expect(cell(compared, "education", "priya")).toBe("MSc Physics, IIT Delhi · B.Ed");
    expect(cell(compared, "experience", "priya")).toBe("9 years");
    expect(cell(compared, "feedback", "priya")).toBe("4.9 from 23 reviews");
    expect(cell(compared, "success", "priya")).toBe("92% scored 6 or 7");
    expect(cell(compared, "rate", "priya")).toContain("1,500.00");
    expect(cell(compared, "rate", "priya")).toContain("/ hour");
  });

  it("rounds the rating as the stored double rounds, not as a human would", () => {
    // `Tutor.rating` is a `Float?`, and the double nearest 4.85 is
    // 4.84999999999999964, so `toFixed(1)` gives "4.8". Documented rather than
    // papered over: the alternative is arithmetic that nudges a rating upward,
    // and a review score IBGram quietly rounds in its own favour is worse than
    // a tenth nobody notices.
    const edge = tutor({ tutorId: "edge", rating: 4.85, reviewCount: 2 });
    expect(cell(shortlistCompare([edge], ["edge"]), "feedback", "edge")).toBe("4.8 from 2 reviews");
  });

  it("singularises one year and one review", () => {
    const solo = tutor({ tutorId: "solo", experienceYears: 1, rating: 5, reviewCount: 1 });
    const compared = shortlistCompare([solo], ["solo"]);
    expect(cell(compared, "experience", "solo")).toBe("1 year");
    expect(cell(compared, "feedback", "solo")).toBe("5.0 from 1 review");
  });

  it("keeps zero years, which is a real answer, out of the not-stated bucket", () => {
    const fresh = tutor({ tutorId: "fresh", experienceYears: 0 });
    expect(cell(shortlistCompare([fresh], ["fresh"]), "experience", "fresh")).toBe("0 years");
  });

  it("says no reviews yet rather than printing a rating with nothing behind it", () => {
    const unrated = tutor({ tutorId: "unrated", rating: 4.9, reviewCount: 0 });
    expect(cell(shortlistCompare([unrated], ["unrated"]), "feedback", "unrated")).toBe(
      "No reviews yet",
    );
    const noScore = tutor({ tutorId: "noscore", rating: null, reviewCount: 4 });
    expect(cell(shortlistCompare([noScore], ["noscore"]), "feedback", "noscore")).toBe(
      "No reviews yet",
    );
  });

  it("leaves an unstated field null for the surface to label", () => {
    const compared = shortlistCompare([amit], ["amit"]);
    expect(cell(compared, "education", "amit")).toBeNull();
    expect(cell(compared, "success", "amit")).toBeNull();
    expect(cell(compared, "response", "amit")).toBeNull();
    expect(cell(compared, "availability", "amit")).toBeNull();
    expect(cell(compared, "rate", "amit")).toBeNull();
    expect(cell(compared, "expertise", "amit")).toBeNull();
  });

  it("treats whitespace-only text as unstated", () => {
    const blanks = tutor({
      tutorId: "blanks",
      education: "\n  \n",
      successRate: "   ",
      hourlyRate: "   ",
    });
    const compared = shortlistCompare([blanks], ["blanks"]);
    expect(cell(compared, "education", "blanks")).toBeNull();
    expect(cell(compared, "success", "blanks")).toBeNull();
    expect(cell(compared, "rate", "blanks")).toBeNull();
  });

  it("shows a corrupt rate as unstated rather than taking the table down", () => {
    const bad = tutor({ tutorId: "bad", hourlyRate: "1,500/-" });
    expect(cell(shortlistCompare([bad], ["bad"]), "rate", "bad")).toBeNull();
  });
});
