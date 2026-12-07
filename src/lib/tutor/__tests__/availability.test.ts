import { describe, expect, it } from "vitest";

import type { SessionWindow } from "@/lib/sessions/conflicts";
import type { Holiday } from "@/lib/sessions/holidays";
import {
  checkBooking,
  coveredByAvailability,
  exceptionProblem,
  windowsOn,
  type AvailabilityException,
  type AvailabilityInput,
  type GridSlot,
} from "../availability";

/**
 * The tutor-side availability rules.
 *
 * What is NOT tested here, on purpose: overlap arithmetic, zone conversion and
 * holiday windows. Those are `src/lib/sessions/{conflicts,timezone,holidays}.ts`
 * and they have their own suites. Re-asserting them here would be a second copy
 * of a tested rule that can drift from the first.
 *
 * What IS tested here is the layer this file adds — the weekly grid plus
 * exceptions — and the five things the plan names: conflicts rejected,
 * back-to-back allowed, buffer respected, exceptions override the grid, DST
 * boundaries correct.
 */

/** 2026-01-06 is a Tuesday; 2026-01-07 a Wednesday. */
const TUESDAY = "2026-01-06";
const WEDNESDAY = "2026-01-07";

/** Tuesday 16:00–18:00 IST = 10:30–12:30 UTC. India has no DST, so this is stable. */
const GRID: GridSlot[] = [
  { id: "slot-tue", dayOfWeek: 2, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata" },
];

const BASE: AvailabilityInput = { tutorId: "tutor-1", timezone: "Asia/Kolkata", grid: GRID };

const utc = (iso: string) => new Date(iso);

function session(overrides: Partial<SessionWindow> & { id: string }): SessionWindow {
  return {
    scheduledAt: utc("2026-01-06T10:30:00.000Z"),
    durationMinutes: 60,
    tutorId: "tutor-1",
    ...overrides,
  };
}

function holiday(overrides: Partial<Holiday> & { id: string }): Holiday {
  return {
    scope: "tutor",
    tutorId: "tutor-1",
    name: "Leave",
    startDate: TUESDAY,
    endDate: TUESDAY,
    timezone: "Asia/Kolkata",
    ...overrides,
  };
}

describe("the weekly grid", () => {
  it("puts a slot where the tutor's own zone says it is, not where UTC does", () => {
    const [window] = windowsOn(BASE, TUESDAY);

    expect(window).toBeDefined();
    // 16:00 IST is 10:30 UTC. Reading the grid in UTC would have placed it at
    // 16:00Z, five and a half hours after the tutor finished.
    expect(window!.start.toISOString()).toBe("2026-01-06T10:30:00.000Z");
    expect(window!.end.toISOString()).toBe("2026-01-06T12:30:00.000Z");
    expect(window!.source).toBe("grid");
    expect(window!.sourceId).toBe("slot-tue");
  });

  it("gives nothing on a day the slot does not cover", () => {
    expect(windowsOn(BASE, WEDNESDAY)).toEqual([]);
  });

  it("ignores a retired slot", () => {
    const input = { ...BASE, grid: [{ ...GRID[0]!, isActive: false }] };
    expect(windowsOn(input, TUESDAY)).toEqual([]);
  });

  it("respects effectiveFrom and effectiveTo", () => {
    const notYet = { ...BASE, grid: [{ ...GRID[0]!, effectiveFrom: utc("2026-02-01T00:00:00Z") }] };
    expect(windowsOn(notYet, TUESDAY)).toEqual([]);

    const expired = { ...BASE, grid: [{ ...GRID[0]!, effectiveTo: utc("2026-01-01T00:00:00Z") }] };
    expect(windowsOn(expired, TUESDAY)).toEqual([]);
  });
});

describe("exceptions override the weekly grid", () => {
  const closedWholeDay: AvailabilityException = { id: "x1", date: TUESDAY, kind: "closed" };

  it("a whole-day closure removes the day and leaves every other Tuesday alone", () => {
    const input = { ...BASE, exceptions: [closedWholeDay] };

    expect(windowsOn(input, TUESDAY)).toEqual([]);
    // 2026-01-13 is the next Tuesday. The grid is a recurrence; the exception
    // is one date.
    expect(windowsOn(input, "2026-01-13")).toHaveLength(1);
  });

  it("a partial closure cuts the middle out and leaves the two ends", () => {
    const input = {
      ...BASE,
      exceptions: [
        { id: "x2", date: TUESDAY, kind: "closed", startTime: "16:30", endTime: "17:00" } as const,
      ],
    };

    const windows = windowsOn(input, TUESDAY);

    // 16:00–16:30 and 17:00–18:00 IST. Losing the whole slot to a half-hour
    // block, or losing nothing, are both wrong and both easy to write.
    expect(windows.map((w) => [w.start.toISOString(), w.end.toISOString()])).toEqual([
      ["2026-01-06T10:30:00.000Z", "2026-01-06T11:00:00.000Z"],
      ["2026-01-06T11:30:00.000Z", "2026-01-06T12:30:00.000Z"],
    ]);
  });

  it("an open exception REPLACES the grid for that date", () => {
    const input = {
      ...BASE,
      exceptions: [
        { id: "x3", date: TUESDAY, kind: "open", startTime: "09:00", endTime: "11:00" } as const,
      ],
    };

    const windows = windowsOn(input, TUESDAY);

    expect(windows).toHaveLength(1);
    expect(windows[0]!.source).toBe("exception");
    // 09:00 IST = 03:30 UTC. The 16:00 grid slot is gone — the tutor said this
    // Tuesday is different, and "different" has to mean instead of, not as
    // well as, or they cannot ever shorten a day.
    expect(windows[0]!.start.toISOString()).toBe("2026-01-06T03:30:00.000Z");
    expect(windows[0]!.end.toISOString()).toBe("2026-01-06T05:30:00.000Z");
  });

  it("opens a day the grid has nothing on", () => {
    const input = {
      ...BASE,
      exceptions: [
        { id: "x4", date: WEDNESDAY, kind: "open", startTime: "09:00", endTime: "10:00" } as const,
      ],
    };

    expect(windowsOn(input, WEDNESDAY)).toHaveLength(1);
  });

  it("blanks the date when the open exception is malformed, rather than falling back", () => {
    const input = {
      ...BASE,
      exceptions: [
        { id: "x5", date: TUESDAY, kind: "open", startTime: "18:00", endTime: "09:00" } as const,
      ],
    };

    // The safe direction: the tutor told us this Tuesday is not the normal
    // Tuesday, so serving the normal Tuesday would stand a student up.
    expect(windowsOn(input, TUESDAY)).toEqual([]);
    expect(exceptionProblem(input.exceptions[0]!)).toMatch(/after the start time/);
  });

  it("a closure still cuts an open exception", () => {
    const input = {
      ...BASE,
      exceptions: [
        { id: "x6", date: TUESDAY, kind: "open", startTime: "09:00", endTime: "12:00" } as const,
        { id: "x7", date: TUESDAY, kind: "closed", startTime: "10:00", endTime: "11:00" } as const,
      ],
    };

    expect(windowsOn(input, TUESDAY)).toHaveLength(2);
  });
});

describe("exceptionProblem", () => {
  it("names what is wrong rather than returning a boolean", () => {
    expect(exceptionProblem({ id: "a", date: "2026-02-30", kind: "closed" })).toMatch(/not a real date/);
    expect(exceptionProblem({ id: "b", date: TUESDAY, kind: "open" })).toMatch(/needs a start and an end/);
    expect(exceptionProblem({ id: "c", date: TUESDAY, kind: "closed", startTime: "09:00" })).toMatch(
      /both a start and an end/,
    );
  });

  it("accepts a whole-day closure with no times at all", () => {
    expect(exceptionProblem({ id: "d", date: TUESDAY, kind: "closed" })).toBeNull();
  });
});

describe("holidays close the grid", () => {
  it("a tutor's own leave removes the window", () => {
    const input = { ...BASE, holidays: [holiday({ id: "h1" })] };
    expect(windowsOn(input, TUESDAY)).toEqual([]);
  });

  it("another tutor's leave does not", () => {
    const input = { ...BASE, holidays: [holiday({ id: "h2", tutorId: "tutor-2" })] };
    expect(windowsOn(input, TUESDAY)).toHaveLength(1);
  });

  it("a half-day closure cuts only its hours", () => {
    const input = {
      ...BASE,
      holidays: [holiday({ id: "h3", startTime: "17:00", endTime: "19:00" })],
    };

    const windows = windowsOn(input, TUESDAY);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.end.toISOString()).toBe("2026-01-06T11:30:00.000Z");
  });
});

describe("DST boundaries", () => {
  /** London: 2026-03-29 is the spring forward, 2026-10-25 the fall back. Both Sundays. */
  const london: AvailabilityInput = {
    tutorId: "tutor-1",
    timezone: "Europe/London",
    grid: [
      { id: "sun", dayOfWeek: 0, startTime: "00:30", endTime: "03:30", timezone: "Europe/London" },
    ],
  };

  it("a slot spanning the spring forward is an hour SHORTER in real time", () => {
    const [window] = windowsOn(london, "2026-03-29");

    expect(window).toBeDefined();
    expect(window!.start.toISOString()).toBe("2026-03-29T00:30:00.000Z");
    // 03:30 BST is 02:30 UTC. Three hours on the clock, two hours of teaching —
    // and a naive `start + 3h` would have had the tutor free for an hour that
    // does not exist.
    expect(window!.end.toISOString()).toBe("2026-03-29T02:30:00.000Z");
    expect(window!.end.getTime() - window!.start.getTime()).toBe(2 * 60 * 60 * 1000);
  });

  it("a slot spanning the fall back is an hour LONGER", () => {
    const [window] = windowsOn(london, "2026-10-25");

    expect(window).toBeDefined();
    expect(window!.end.getTime() - window!.start.getTime()).toBe(4 * 60 * 60 * 1000);
  });

  it("drops a slot that falls entirely in the skipped hour", () => {
    const skipped: AvailabilityInput = {
      ...london,
      grid: [
        { id: "gone", dayOfWeek: 0, startTime: "01:15", endTime: "01:45", timezone: "Europe/London" },
      ],
    };

    // 01:15 on 2026-03-29 never happens in London. A window there would let a
    // student book a class at a time that does not exist.
    expect(windowsOn(skipped, "2026-03-29")).toEqual([]);
    // The same slot on an ordinary Sunday is fine.
    expect(windowsOn(skipped, "2026-03-22")).toHaveLength(1);
  });
});

describe("checkBooking", () => {
  it("accepts a class inside the grid with nothing booked", () => {
    const decision = checkBooking(session({ id: "new" }), BASE);
    expect(decision.ok).toBe(true);
    expect(decision.problems).toEqual([]);
  });

  it("rejects a conflict with a class already booked", () => {
    const existing = session({ id: "booked" });
    const decision = checkBooking(
      session({ id: "new", scheduledAt: utc("2026-01-06T11:00:00.000Z") }),
      BASE,
      { booked: [existing] },
    );

    expect(decision.ok).toBe(false);
    expect(decision.problems.map((p) => p.code)).toEqual(["tutor-busy"]);
    expect(decision.problems[0]!.conflict?.with.id).toBe("booked");
  });

  it("allows back-to-back classes", () => {
    const existing = session({ id: "booked" });
    const decision = checkBooking(
      // Starts exactly when the other ends. A tutor teaching two lessons in a
      // row is a normal day, and refusing it makes the calendar unusable.
      session({ id: "new", scheduledAt: utc("2026-01-06T11:30:00.000Z") }),
      BASE,
      { booked: [existing] },
    );

    expect(decision.ok).toBe(true);
  });

  it("refuses back-to-back once a buffer is asked for", () => {
    const existing = session({ id: "booked" });
    const decision = checkBooking(
      session({ id: "new", scheduledAt: utc("2026-01-06T11:30:00.000Z") }),
      BASE,
      { booked: [existing], bufferMinutes: 15 },
    );

    expect(decision.ok).toBe(false);
    expect(decision.problems.map((p) => p.code)).toEqual(["tutor-busy"]);
  });

  it("refuses a time outside the tutor's hours", () => {
    const decision = checkBooking(
      session({ id: "new", scheduledAt: utc("2026-01-06T03:00:00.000Z") }),
      BASE,
    );

    expect(decision.ok).toBe(false);
    expect(decision.problems.map((p) => p.code)).toEqual(["outside-availability"]);
  });

  it("refuses a class that starts inside the hours and runs past them", () => {
    const decision = checkBooking(
      session({ id: "new", scheduledAt: utc("2026-01-06T12:00:00.000Z"), durationMinutes: 60 }),
      BASE,
    );

    expect(decision.ok).toBe(false);
    expect(decision.problems.map((p) => p.code)).toContain("outside-availability");
  });

  it("names the holiday instead of saying 'outside your hours'", () => {
    const decision = checkBooking(session({ id: "new" }), {
      ...BASE,
      holidays: [holiday({ id: "h4", name: "Republic Day", scope: "platform", tutorId: null })],
    });

    expect(decision.ok).toBe(false);
    // One fault, stated once. "You are not available" next to "Republic Day
    // covers this time" reads as two separate problems to fix.
    expect(decision.problems.map((p) => p.code)).toEqual(["holiday"]);
    expect(decision.problems[0]!.message).toContain("Republic Day");
  });

  it("reports every reason at once, not the first", () => {
    const decision = checkBooking(
      session({ id: "new", scheduledAt: utc("2026-01-06T03:00:00.000Z") }),
      BASE,
      { booked: [session({ id: "booked", scheduledAt: utc("2026-01-06T03:00:00.000Z") })] },
    );

    expect(decision.problems.map((p) => p.code).sort()).toEqual(["outside-availability", "tutor-busy"]);
  });

  it("refuses a class with no length", () => {
    const decision = checkBooking(session({ id: "new", durationMinutes: 0 }), BASE);
    expect(decision.problems.map((p) => p.code)).toEqual(["invalid"]);
  });

  it("treats a candidate with no tutor id as this tutor's", () => {
    const decision = checkBooking(
      { id: "new", scheduledAt: utc("2026-01-06T11:00:00.000Z"), durationMinutes: 60 },
      BASE,
      { booked: [session({ id: "booked" })] },
    );

    // Without the default, `findConflicts` compares a blank tutorId against
    // "tutor-1", matches nothing, and reports a clear slot on top of a class.
    expect(decision.problems.map((p) => p.code)).toEqual(["tutor-busy"]);
  });
});

describe("coveredByAvailability", () => {
  it("reads the candidate's local date in the tutor's zone, not in UTC", () => {
    // 23:00 IST on Tuesday is 17:30 UTC on the same Tuesday, but a late slot
    // would land on the next UTC date. The neighbouring days are gathered so
    // the boundary cannot produce a false "outside your hours".
    const late: AvailabilityInput = {
      tutorId: "tutor-1",
      timezone: "Asia/Kolkata",
      grid: [
        { id: "late", dayOfWeek: 2, startTime: "23:00", endTime: "23:45", timezone: "Asia/Kolkata" },
      ],
    };

    expect(
      coveredByAvailability(
        { id: "s", scheduledAt: utc("2026-01-06T17:30:00.000Z"), durationMinutes: 30 },
        late,
      ),
    ).toBe(true);
  });

  it("refuses a zero-length class", () => {
    expect(coveredByAvailability(session({ id: "s", durationMinutes: 0 }), BASE)).toBe(false);
  });
});
