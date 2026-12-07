import { describe, expect, it } from "vitest";

import {
  DEFAULT_TIMEZONE,
  fromZone,
  inZone,
  isValidTimeZone,
  offsetMinutes,
  safeZone,
  sameInstant,
} from "../timezone";

/**
 * A Dubai student and a Delhi tutor see the same class at the right local time.
 *
 * Named by the Phase 8 plan, which asks for exactly three things: that the two
 * parties agree on the instant, that DST boundaries are handled, and that
 * **the IST offset is never hardcoded**.
 *
 * The third is the one worth stating plainly. India does not observe DST, so a
 * hardcoded `+05:30` works — right up until the same helper is pointed at a
 * student in London, whose offset changes twice a year, and then it is wrong
 * for half the year in a way that looks like a scheduling mistake rather than
 * a bug.
 */

/** 2026-03-04 11:00 UTC — an ordinary afternoon for both parties. */
const MARCH = new Date("2026-03-04T11:00:00.000Z");

describe("one instant, two people", () => {
  it("shows a Delhi tutor 16:30 and a Dubai student 15:00, for the same class", () => {
    const tutor = inZone(MARCH, "Asia/Kolkata");
    const student = inZone(MARCH, "Asia/Dubai");

    expect(tutor.time).toBe("16:30");
    expect(student.time).toBe("15:00");

    // Different clocks, same moment. That distinction is the entire module.
    expect(sameInstant(tutor, student)).toBe(true);
  });

  it("keeps them on the same calendar date when the class does not cross midnight", () => {
    expect(inZone(MARCH, "Asia/Kolkata").date).toBe("2026-03-04");
    expect(inZone(MARCH, "Asia/Dubai").date).toBe("2026-03-04");
  });

  it("puts a late Gulf class on the NEXT day in India", () => {
    /**
     * 20:30 UTC is 00:30 the following day in Delhi and 00:30 in Dubai too —
     * the case that breaks any code comparing UTC weekdays against a local
     * timetable. A tutor's "Wednesday" slot does not cover a class that is
     * Thursday where they are.
     */
    const lateClass = new Date("2026-03-04T20:30:00.000Z");

    expect(inZone(lateClass, "Asia/Kolkata").date).toBe("2026-03-05");
    expect(inZone(lateClass, "Asia/Dubai").date).toBe("2026-03-05");
    // And it is still the 4th in UTC, which is exactly the trap.
    expect(lateClass.getUTCDate()).toBe(4);
  });

  it("reports a Saudi student correctly, a zone this business actually serves", () => {
    const saudi = inZone(MARCH, "Asia/Riyadh");
    expect(saudi.time).toBe("14:00");
    expect(sameInstant(saudi, inZone(MARCH, "Asia/Kolkata"))).toBe(true);
  });
});

describe("the offset is derived, never hardcoded", () => {
  it("knows India is +05:30 without being told", () => {
    expect(offsetMinutes(MARCH, "Asia/Kolkata")).toBe(330);
  });

  it("knows Dubai is +04:00 and Riyadh +03:00", () => {
    expect(offsetMinutes(MARCH, "Asia/Dubai")).toBe(240);
    expect(offsetMinutes(MARCH, "Asia/Riyadh")).toBe(180);
  });

  it("gives London a DIFFERENT offset in winter and summer", () => {
    /**
     * The proof that nothing is hardcoded.
     *
     * If an offset were baked in anywhere, these two would be equal. London is
     * UTC+0 in January and UTC+1 in July, and a session booked in spring for a
     * date in August has to use August's rules — not today's.
     */
    const january = offsetMinutes(new Date("2026-01-15T12:00:00.000Z"), "Europe/London");
    const july = offsetMinutes(new Date("2026-07-15T12:00:00.000Z"), "Europe/London");

    expect(january).toBe(0);
    expect(july).toBe(60);
    expect(january).not.toBe(july);
  });

  it("handles a zone with a half-hour DST shift", () => {
    // Australia/Lord_Howe moves by 30 minutes, which breaks any code assuming
    // transitions are whole hours.
    const offsetA = offsetMinutes(new Date("2026-01-15T00:00:00.000Z"), "Australia/Lord_Howe");
    const offsetB = offsetMinutes(new Date("2026-07-15T00:00:00.000Z"), "Australia/Lord_Howe");
    expect(Math.abs(offsetA - offsetB)).toBe(30);
  });
});

describe("DST boundaries", () => {
  it("renders either side of a spring-forward correctly", () => {
    // Europe/London springs forward at 01:00 UTC on 2026-03-29.
    const before = inZone(new Date("2026-03-29T00:30:00.000Z"), "Europe/London");
    const after = inZone(new Date("2026-03-29T01:30:00.000Z"), "Europe/London");

    expect(before.time).toBe("00:30");
    // One hour of UTC later, but two hours of wall clock.
    expect(after.time).toBe("02:30");
  });

  it("refuses a local time that does not exist", () => {
    /**
     * 01:30 on the spring-forward morning never happens in London — the clock
     * jumps 01:00 to 02:00.
     *
     * Returning null rather than silently shifting it: a class quietly moved
     * an hour from where the tutor put it is a bug nobody can see, and the
     * tutor will be marked late for it.
     */
    expect(fromZone({ date: "2026-03-29", time: "01:30" }, "Europe/London")).toBeNull();
  });

  it("round-trips an ordinary local time back to the same instant", () => {
    const instant = fromZone({ date: "2026-03-04", time: "16:30" }, "Asia/Kolkata");

    expect(instant).not.toBeNull();
    expect(instant!.toISOString()).toBe("2026-03-04T11:00:00.000Z");
  });

  it("round-trips across zones: the tutor types their time, the student sees theirs", () => {
    // A tutor in Delhi schedules "16:30 on 4 March".
    const booked = fromZone({ date: "2026-03-04", time: "16:30" }, "Asia/Kolkata")!;
    // The student in Dubai is shown 15:00 on the same day.
    expect(inZone(booked, "Asia/Dubai").time).toBe("15:00");
  });

  it("round-trips a London summer time, where the offset is not the default", () => {
    const instant = fromZone({ date: "2026-07-15", time: "09:00" }, "Europe/London");
    expect(instant!.toISOString()).toBe("2026-07-15T08:00:00.000Z");
  });
});

describe("bad input degrades instead of throwing", () => {
  it("falls back to the default zone rather than crashing a dashboard", () => {
    // `Intl` throws a RangeError on an unknown zone, and a timetable that
    // throws while rendering is a blank page rather than a wrong time.
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(safeZone("Mars/Olympus_Mons")).toBe(DEFAULT_TIMEZONE);
    expect(safeZone(null)).toBe(DEFAULT_TIMEZONE);
    expect(safeZone("")).toBe(DEFAULT_TIMEZONE);

    expect(() => inZone(MARCH, "Mars/Olympus_Mons")).not.toThrow();
    expect(inZone(MARCH, "Mars/Olympus_Mons").time).toBe("16:30");
  });

  it("accepts the zones this business actually uses", () => {
    for (const zone of ["Asia/Kolkata", "Asia/Dubai", "Asia/Riyadh", "Europe/London", "UTC"]) {
      expect(isValidTimeZone(zone), `${zone} was rejected`).toBe(true);
    }
  });

  it("refuses a malformed local time", () => {
    expect(fromZone({ date: "not-a-date", time: "16:30" }, "Asia/Kolkata")).toBeNull();
    expect(fromZone({ date: "2026-03-04", time: "99:99" }, "Asia/Kolkata")).toBeNull();
    expect(fromZone({ date: "2026-03-04", time: "" }, "Asia/Kolkata")).toBeNull();
  });
});
