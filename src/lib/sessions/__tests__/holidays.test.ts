import { describe, expect, it } from "vitest";

import {
  HOLIDAY_SCOPES,
  MAX_HOLIDAY_DAYS,
  blockingHolidays,
  describeHoliday,
  holidayApplies,
  holidayDates,
  holidayKey,
  holidayProblem,
  holidayWindows,
  holidaysBlockingSession,
  holidaysBlockingSlot,
  isHolidayScope,
  sessionsInHoliday,
  slotWindowOn,
  startOfLocalDay,
  type Holiday,
} from "../holidays";
import { inZone } from "../timezone";
import type { SessionWindow } from "../conflicts";

/**
 * Three things are being pinned here, in order of how badly they would hurt.
 *
 * 1. **A holiday is a date, not an instant.** "26 January" in Delhi and "26
 *    January" in Dubai are different 24 hours, and a class at 19:00 UTC on the
 *    26th falls inside one and outside the other. If this module ever reads a
 *    date as midnight UTC, those two tests swap answers.
 * 2. **Whose holiday it is decides who is affected.** A tutor's leave must not
 *    close the business and a family's absence must not free up the tutor's
 *    slot for nobody.
 * 3. **The boundary is half-open.** A lesson ending exactly when a closure
 *    begins goes ahead. With `<=` on either side it would not, and every
 *    last-afternoon-before-the-holidays class would read as a clash.
 */

const TUTOR = "tutor-1";
const STUDENT = "student-1";

function holiday(extra: Partial<Holiday> = {}): Holiday {
  return {
    id: "h1",
    scope: "platform",
    name: "Republic Day",
    startDate: "2026-01-26",
    endDate: "2026-01-26",
    timezone: "Asia/Kolkata",
    ...extra,
  };
}

function session(
  id: string,
  startIso: string,
  durationMinutes = 60,
  extra: Partial<SessionWindow> = {},
): SessionWindow {
  return {
    id,
    scheduledAt: new Date(startIso),
    durationMinutes,
    status: "scheduled",
    tutorId: TUTOR,
    studentId: STUDENT,
    ...extra,
  };
}

/* -------------------------------------------------------------------------- */
/* The date is a date in a zone                                               */
/* -------------------------------------------------------------------------- */

describe("a holiday is a DATE, read in its own zone", () => {
  it("turns 26 January in Delhi into the right 24 hours", () => {
    // IST is +05:30, so the local day runs 18:30 UTC on the 25th to 18:30 UTC
    // on the 26th. Midnight UTC would have been five and a half hours late.
    const windows = holidayWindows(holiday());

    expect(windows).toHaveLength(1);
    expect(windows[0]!.start.toISOString()).toBe("2026-01-25T18:30:00.000Z");
    expect(windows[0]!.end.toISOString()).toBe("2026-01-26T18:30:00.000Z");
  });

  it("turns the SAME date in Dubai into a different 24 hours", () => {
    // +04:00, so the same calendar date is a window ninety minutes later at
    // both ends. This is the fact that makes the zone load-bearing rather than
    // decorative.
    const windows = holidayWindows(holiday({ timezone: "Asia/Dubai" }));

    expect(windows[0]!.start.toISOString()).toBe("2026-01-25T20:00:00.000Z");
    expect(windows[0]!.end.toISOString()).toBe("2026-01-26T20:00:00.000Z");
  });

  it("blocks a class the Dubai reading covers and the Delhi reading does not", () => {
    /**
     * The whole point, in one assertion.
     *
     * A class at 19:00 UTC on the 26th is 00:30 on the 27th in Delhi — past the
     * end of the Indian holiday — and 23:00 on the 26th in Dubai, still inside
     * the Emirati one. An operator who declared "the 26th" has to be told which
     * 26th they meant, and the row says so.
     */
    const lateClass = session("a", "2026-01-26T19:00:00.000Z");

    expect(holidaysBlockingSession(lateClass, [holiday({ timezone: "Asia/Kolkata" })])).toEqual([]);
    expect(holidaysBlockingSession(lateClass, [holiday({ timezone: "Asia/Dubai" })])).toHaveLength(1);
  });

  it("covers a multi-day closure as one contiguous window", () => {
    const windows = holidayWindows(holiday({ startDate: "2026-01-26", endDate: "2026-01-28" }));

    // One window, not three: the days in between are contiguous and the last
    // day is included, so the end is the morning AFTER the 28th.
    expect(windows).toHaveLength(1);
    expect(windows[0]!.start.toISOString()).toBe("2026-01-25T18:30:00.000Z");
    expect(windows[0]!.end.toISOString()).toBe("2026-01-28T18:30:00.000Z");
  });

  it("includes the last day of the range", () => {
    // The off-by-one that would otherwise let a class on the final afternoon of
    // a week-long closure go ahead.
    const week = holiday({ startDate: "2026-01-26", endDate: "2026-02-01" });
    const lastAfternoon = session("a", "2026-02-01T11:00:00.000Z"); // 16:30 IST

    expect(holidaysBlockingSession(lastAfternoon, [week])).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The local day's first instant                                              */
/* -------------------------------------------------------------------------- */

describe("startOfLocalDay", () => {
  it("is local midnight, not UTC midnight", () => {
    expect(startOfLocalDay("2026-01-26", "Asia/Kolkata")!.toISOString()).toBe(
      "2026-01-25T18:30:00.000Z",
    );
    expect(startOfLocalDay("2026-01-26", "Asia/Dubai")!.toISOString()).toBe(
      "2026-01-25T20:00:00.000Z",
    );
    expect(startOfLocalDay("2026-01-26", "UTC")!.toISOString()).toBe("2026-01-26T00:00:00.000Z");
  });

  it("is the EARLIEST instant on that local date, in every zone it is asked about", () => {
    /**
     * The invariant rather than a hardcoded transition.
     *
     * Some zones move their clocks at midnight, which either skips 00:00 or
     * makes it happen twice — and which zones those are, and on what dates,
     * comes from the runtime's tz data and changes between Node releases.
     * Pinning one of them would make this test a liability. The property is
     * what matters and it is checkable everywhere: the returned instant is on
     * the asked-for local date, and one minute earlier is not.
     */
    const zones = [
      "Asia/Kolkata",
      "Asia/Dubai",
      "UTC",
      "Europe/London",
      "America/Santiago", // moves its clocks at midnight
      "Asia/Beirut", // likewise
      "Australia/Lord_Howe", // a 30-minute shift
      "Pacific/Chatham", // a :45 offset
    ];
    const dates = ["2026-01-26", "2026-03-29", "2026-09-06", "2026-10-25", "2026-11-01"];

    for (const zone of zones) {
      for (const date of dates) {
        const begins = startOfLocalDay(date, zone);
        expect(begins, `${date} in ${zone}`).not.toBeNull();
        expect(inZone(begins!, zone).date, `${date} in ${zone} lands on the right day`).toBe(date);
        expect(
          inZone(new Date(begins!.getTime() - 60_000), zone).date,
          `${date} in ${zone} is the FIRST minute of the day`,
        ).not.toBe(date);
      }
    }
  });

  it("refuses a date that does not exist rather than rolling it over", () => {
    // `Date.UTC` would turn this into March 2nd, and the holiday would quietly
    // land two days from where it was typed.
    expect(startOfLocalDay("2026-02-30", "Asia/Kolkata")).toBeNull();
    expect(startOfLocalDay("not-a-date", "Asia/Kolkata")).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The boundary                                                               */
/* -------------------------------------------------------------------------- */

describe("the boundary is half-open", () => {
  const republicDay = holiday(); // [2026-01-25T18:30Z, 2026-01-26T18:30Z)

  it("ALLOWS a class that ends exactly when the holiday begins", () => {
    // 17:30-18:30 UTC on the 25th is 23:00-00:00 IST. The last lesson of the
    // evening before a closure is not in the closure.
    const before = session("a", "2026-01-25T17:30:00.000Z");
    expect(holidaysBlockingSession(before, [republicDay])).toEqual([]);
  });

  it("blocks a class that starts exactly when the holiday begins", () => {
    const onTheLine = session("a", "2026-01-25T18:30:00.000Z");
    expect(holidaysBlockingSession(onTheLine, [republicDay])).toHaveLength(1);
  });

  it("ALLOWS a class that starts exactly when the holiday ends", () => {
    const after = session("a", "2026-01-26T18:30:00.000Z");
    expect(holidaysBlockingSession(after, [republicDay])).toEqual([]);
  });

  it("blocks a class that merely overlaps the last minute", () => {
    // 17:45-18:45 UTC on the 26th straddles the end. Part of it is inside the
    // holiday, so it is a clash a human has to look at.
    const straddling = session("a", "2026-01-26T17:45:00.000Z");
    expect(holidaysBlockingSession(straddling, [republicDay])).toHaveLength(1);
  });

  it("ignores a zero-length or reversed span", () => {
    const at = new Date("2026-01-26T06:00:00.000Z");
    expect(blockingHolidays({ start: at, end: at }, [republicDay])).toEqual([]);
    expect(
      blockingHolidays({ start: at, end: new Date(at.getTime() - 3_600_000) }, [republicDay]),
    ).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Whose holiday it is                                                        */
/* -------------------------------------------------------------------------- */

describe("a holiday is whose?", () => {
  const classWithTutor = session("a", "2026-01-26T06:00:00.000Z");

  it("a platform closure blocks everybody", () => {
    expect(holidaysBlockingSession(classWithTutor, [holiday({ scope: "platform" })])).toHaveLength(1);

    const somebodyElse = session("b", "2026-01-26T06:00:00.000Z", 60, {
      tutorId: "tutor-9",
      studentId: "student-9",
    });
    expect(holidaysBlockingSession(somebodyElse, [holiday({ scope: "platform" })])).toHaveLength(1);
  });

  it("a tutor's leave blocks that tutor and nobody else", () => {
    const leave = holiday({ scope: "tutor", tutorId: TUTOR, name: "Dentist" });

    expect(holidaysBlockingSession(classWithTutor, [leave])).toHaveLength(1);
    expect(
      holidaysBlockingSession(session("b", "2026-01-26T06:00:00.000Z", 60, { tutorId: "tutor-9" }), [
        leave,
      ]),
    ).toEqual([]);
  });

  it("a family's absence blocks that family's class and NOT the tutor's slot", () => {
    /**
     * The distinction a single "blocked day" table cannot express.
     *
     * The family is in Sri Lanka for a week. Their Wednesday lesson is off —
     * but the tutor is at their desk and free to teach somebody else in that
     * hour, so the SLOT is still available. A model that could not tell these
     * apart would either keep billing a lesson nobody attends or wrongly show
     * a working tutor as away.
     */
    const awayOnHoliday = holiday({ scope: "student", studentId: STUDENT, name: "Family away" });

    expect(holidaysBlockingSession(classWithTutor, [awayOnHoliday])).toHaveLength(1);

    const theTutorsSlot = slotWindowOn(
      { startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata", tutorId: TUTOR },
      "2026-01-26",
    );
    expect(blockingHolidays(theTutorsSlot!, [awayOnHoliday])).toEqual([]);
  });

  it("a tutor's leave DOES close their slot", () => {
    const leave = holiday({ scope: "tutor", tutorId: TUTOR, name: "Leave" });
    const theTutorsSlot = slotWindowOn(
      { startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata", tutorId: TUTOR },
      "2026-01-26",
    );

    expect(blockingHolidays(theTutorsSlot!, [leave])).toHaveLength(1);
  });

  it("a scoped holiday with no id on it applies to nobody", () => {
    // Belt and braces: `holidayProblem` refuses to save one, and if a row like
    // this ever reaches the reader it must not match every tutor at once.
    expect(holidayApplies({ ...holiday(), scope: "tutor", tutorId: null }, { tutorId: TUTOR })).toBe(
      false,
    );
    expect(
      holidayApplies({ ...holiday(), scope: "student", studentId: null }, { studentId: STUDENT }),
    ).toBe(false);
  });

  it("covers every declared scope", () => {
    // A fourth scope added to the list without a branch here would silently
    // apply to nobody.
    expect(HOLIDAY_SCOPES).toEqual(["platform", "tutor", "student"]);
    expect(isHolidayScope("platform")).toBe(true);
    expect(isHolidayScope("company")).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Half days                                                                  */
/* -------------------------------------------------------------------------- */

describe("a half day", () => {
  const halfDay = holiday({
    name: "School closes at one",
    startDate: "2026-01-26",
    endDate: "2026-01-28",
    startTime: "09:00",
    endTime: "13:00",
  });

  it("repeats its window on each day in the range", () => {
    const windows = holidayWindows(halfDay);

    expect(windows.map((w) => w.date)).toEqual(["2026-01-26", "2026-01-27", "2026-01-28"]);
    // 09:00 IST is 03:30 UTC.
    expect(windows[0]!.start.toISOString()).toBe("2026-01-26T03:30:00.000Z");
    expect(windows[0]!.end.toISOString()).toBe("2026-01-26T07:30:00.000Z");
  });

  it("leaves the rest of the day alone", () => {
    // 16:00 IST on the 27th. A whole-day holiday would have reported this as a
    // clash and sent somebody looking for a lesson that was going ahead fine.
    const afternoon = session("a", "2026-01-27T10:30:00.000Z");
    expect(holidaysBlockingSession(afternoon, [halfDay])).toEqual([]);

    const morning = session("b", "2026-01-27T05:00:00.000Z"); // 10:30 IST
    expect(holidaysBlockingSession(morning, [halfDay])).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Already-booked classes                                                     */
/* -------------------------------------------------------------------------- */

describe("classes already booked inside a new holiday", () => {
  it("lists them instead of cancelling them", () => {
    /**
     * Cancelling runs the fee policy and touches money. This function's whole
     * job is to hand an operator the list so a human decides each one.
     */
    const closure = holiday({ startDate: "2026-01-26", endDate: "2026-01-27" });
    const booked = [
      session("inside-1", "2026-01-26T06:00:00.000Z"),
      session("inside-2", "2026-01-27T06:00:00.000Z"),
      session("outside", "2026-01-29T06:00:00.000Z"),
    ];

    expect(sessionsInHoliday(closure, booked).map((s) => s.id)).toEqual(["inside-1", "inside-2"]);
  });

  it("ignores a class that already released its time", () => {
    // A cancelled or moved lesson inside a closure is not a problem anybody
    // has to resolve, and reporting it would bury the ones that are.
    const closure = holiday();
    const released = [
      session("cancelled", "2026-01-26T06:00:00.000Z", 60, { status: "cancelled" }),
      session("moved", "2026-01-26T07:00:00.000Z", 60, { status: "rescheduled" }),
      session("live", "2026-01-26T08:00:00.000Z"),
    ];

    expect(sessionsInHoliday(closure, released).map((s) => s.id)).toEqual(["live"]);
  });

  it("only lists the classes the holiday's scope actually reaches", () => {
    const leave = holiday({ scope: "tutor", tutorId: TUTOR });
    const booked = [
      session("theirs", "2026-01-26T06:00:00.000Z"),
      session("someone-elses", "2026-01-26T06:00:00.000Z", 60, { tutorId: "tutor-9" }),
    ];

    expect(sessionsInHoliday(leave, booked).map((s) => s.id)).toEqual(["theirs"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

describe("holidayProblem", () => {
  it("accepts a well-formed holiday", () => {
    expect(holidayProblem(holiday())).toBeNull();
    expect(holidayProblem(holiday({ scope: "tutor", tutorId: TUTOR }))).toBeNull();
    expect(holidayProblem(holiday({ scope: "student", studentId: STUDENT }))).toBeNull();
    expect(holidayProblem(holiday({ startTime: "09:00", endTime: "13:00" }))).toBeNull();
  });

  it("names the field, never just 'invalid'", () => {
    // Every message has to be actionable on its own: these are shown to an
    // operator who cannot see the code.
    const problems = [
      holidayProblem({ ...holiday(), scope: "company" as never }),
      holidayProblem(holiday({ scope: "tutor" })),
      holidayProblem(holiday({ scope: "student" })),
      holidayProblem(holiday({ scope: "platform", tutorId: TUTOR })),
      holidayProblem(holiday({ name: "  " })),
      holidayProblem(holiday({ timezone: "Mars/Olympus" })),
      holidayProblem(holiday({ startDate: "26-01-2026" })),
      holidayProblem(holiday({ endDate: "2026-02-30" })),
      holidayProblem(holiday({ startDate: "2026-01-26", endDate: "2026-01-20" })),
      holidayProblem(holiday({ startTime: "09:00" })),
      holidayProblem(holiday({ startTime: "13:00", endTime: "09:00" })),
      holidayProblem(holiday({ startTime: "25:00", endTime: "26:00" })),
    ];

    for (const problem of problems) {
      expect(problem).toBeTruthy();
      expect(problem!.length).toBeGreaterThan(15);
      expect(problem).not.toMatch(/invalid input/i);
    }
  });

  it("refuses a range long enough to be a typo", () => {
    expect(holidayProblem(holiday({ startDate: "2026-01-26", endDate: "2126-01-26" }))).toMatch(
      /at most 370/,
    );
    // And the cap itself is reachable, so a genuine academic year still saves.
    const lastGoodDay = new Date(
      Date.UTC(2026, 0, 26) + (MAX_HOLIDAY_DAYS - 1) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    expect(holidayProblem(holiday({ startDate: "2026-01-26", endDate: lastGoodDay }))).toBeNull();
  });

  it("rejects a bad zone rather than silently defaulting it", () => {
    /**
     * `safeZone` falls back to Asia/Kolkata everywhere else, which is right for
     * rendering a time — a wrong-looking clock is visible. Here the fallback
     * would change WHICH 24 hours the holiday is, invisibly. So a typo in the
     * zone is refused at the form.
     */
    expect(holidayProblem(holiday({ timezone: "Asia/Kolkatta" }))).toMatch(/not a timezone/);
  });

  it("blocks nothing at all when the holiday is invalid or lifted", () => {
    expect(holidayWindows(holiday({ endDate: "2026-01-20" }))).toEqual([]);
    expect(holidayWindows(holiday({ isActive: false }))).toEqual([]);

    const theClass = session("a", "2026-01-26T06:00:00.000Z");
    expect(holidaysBlockingSession(theClass, [holiday({ isActive: false })])).toEqual([]);
  });
});

describe("holidayDates", () => {
  it("lists both ends", () => {
    expect(holidayDates(holiday())).toEqual(["2026-01-26"]);
    expect(holidayDates(holiday({ startDate: "2026-02-27", endDate: "2026-03-02" }))).toEqual([
      "2026-02-27",
      "2026-02-28",
      "2026-03-01",
      "2026-03-02",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* The natural key                                                            */
/* -------------------------------------------------------------------------- */

describe("holidayKey", () => {
  it("is stable for the same holiday", () => {
    expect(holidayKey(holiday())).toBe(holidayKey(holiday({ id: "different-row", name: "Other" })));
  });

  it("collapses the nulls a platform closure has in both id columns", () => {
    /**
     * Why this exists at all: Postgres treats NULLs in a unique index as
     * distinct, so a composite index over (scope, tutorId, studentId, dates)
     * would guard a tutor's leave and a family's absence and quietly allow the
     * business to be closed twice for the same week. The key has no nulls.
     */
    const key = holidayKey(holiday({ tutorId: null, studentId: null }));
    expect(key).not.toMatch(/null|undefined/);
    expect(key).toBe("platform|||2026-01-26|2026-01-26||");
  });

  it("separates holidays that are genuinely different", () => {
    const keys = new Set([
      holidayKey(holiday()),
      holidayKey(holiday({ scope: "tutor", tutorId: TUTOR })),
      holidayKey(holiday({ scope: "student", studentId: STUDENT })),
      holidayKey(holiday({ endDate: "2026-01-27" })),
      holidayKey(holiday({ startTime: "09:00", endTime: "13:00" })),
    ]);
    expect(keys.size).toBe(5);
  });
});

describe("describeHoliday", () => {
  it("always prints the zone, because the date is meaningless without it", () => {
    expect(describeHoliday(holiday())).toBe(
      "IB Gram closed — Republic Day (2026-01-26, Asia/Kolkata)",
    );
    expect(describeHoliday(holiday({ scope: "tutor", tutorId: TUTOR, endDate: "2026-01-28" }))).toBe(
      "Tutor on leave — Republic Day (2026-01-26 → 2026-01-28, Asia/Kolkata)",
    );
    expect(describeHoliday(holiday({ startTime: "09:00", endTime: "13:00" }))).toBe(
      "IB Gram closed — Republic Day (2026-01-26 09:00–13:00, Asia/Kolkata)",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* A slot inside a holiday reads as unavailable                               */
/* -------------------------------------------------------------------------- */

describe("holidaysBlockingSlot", () => {
  // 2026-01-26 is a Monday, so this week runs Mon 26 Jan → Sun 1 Feb.
  const WEEK = "2026-01-26";

  const slot = (dayOfWeek: number, extra: Record<string, unknown> = {}) => ({
    dayOfWeek,
    startTime: "16:00",
    endTime: "18:00",
    timezone: "Asia/Kolkata",
    tutorId: TUTOR,
    isActive: true,
    ...extra,
  });

  it("closes the slot on the holiday's own weekday and no other", () => {
    const republicDay = holiday(); // Monday 26 January, platform-wide

    expect(holidaysBlockingSlot(slot(1), WEEK, [republicDay])).toHaveLength(1); // Monday
    expect(holidaysBlockingSlot(slot(2), WEEK, [republicDay])).toEqual([]); // Tuesday
  });

  it("puts Sunday at the END of a Monday-first week", () => {
    /**
     * The off-by-six.
     *
     * `dayOfWeek` is 0 = Sunday, so a naive `monday + dayOfWeek` days lands
     * Sunday's slot on the Monday — which would mark the wrong day closed and,
     * worse, read as correct on five days out of seven.
     */
    const sunday = holiday({ startDate: "2026-02-01", endDate: "2026-02-01", name: "Sunday off" });

    expect(holidaysBlockingSlot(slot(0), WEEK, [sunday])).toHaveLength(1);
    expect(holidaysBlockingSlot(slot(1), WEEK, [sunday])).toEqual([]);
  });

  it("reads the slot's hours in the SLOT's zone, not the holiday's", () => {
    /**
     * A Delhi slot of 16:00-18:00 IST is 10:30-12:30 UTC. A half-day closure
     * declared 09:00-13:00 in DUBAI is 05:00-09:00 UTC — which ends before the
     * slot begins, so the slot is open. The same hours declared in Delhi land
     * squarely on 03:30-07:30 UTC and also miss it. Declared 15:00-19:00 in
     * Delhi, they hit.
     */
    const dubaiMorning = holiday({ startTime: "09:00", endTime: "13:00", timezone: "Asia/Dubai" });
    expect(holidaysBlockingSlot(slot(1), WEEK, [dubaiMorning])).toEqual([]);

    const delhiEvening = holiday({ startTime: "15:00", endTime: "19:00" });
    expect(holidaysBlockingSlot(slot(1), WEEK, [delhiEvening])).toHaveLength(1);
  });

  it("a family's absence does NOT close the tutor's slot", () => {
    // The distinction the whole scope model exists for, asserted on the
    // surface an operator actually reads.
    const familyAway = holiday({ scope: "student", studentId: STUDENT, name: "Family away" });
    const tutorLeave = holiday({ scope: "tutor", tutorId: TUTOR, name: "Leave" });

    expect(holidaysBlockingSlot(slot(1), WEEK, [familyAway])).toEqual([]);
    expect(holidaysBlockingSlot(slot(1), WEEK, [tutorLeave])).toHaveLength(1);
  });

  it("says nothing about a retired slot or a nonsense weekday", () => {
    expect(holidaysBlockingSlot(slot(1, { isActive: false }), WEEK, [holiday()])).toEqual([]);
    expect(holidaysBlockingSlot(slot(9), WEEK, [holiday()])).toEqual([]);
    expect(holidaysBlockingSlot(slot(1), "not-a-monday", [holiday()])).toEqual([]);
  });
});

describe("slotWindowOn", () => {
  it("reads the slot's hours in the slot's own zone", () => {
    const window = slotWindowOn(
      { startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata", tutorId: TUTOR },
      "2026-01-26",
    );

    expect(window!.start.toISOString()).toBe("2026-01-26T10:30:00.000Z");
    expect(window!.end.toISOString()).toBe("2026-01-26T12:30:00.000Z");
    expect(window!.tutorId).toBe(TUTOR);
  });

  it("refuses a malformed slot rather than guessing", () => {
    expect(slotWindowOn({ startTime: "18:00", endTime: "16:00" }, "2026-01-26")).toBeNull();
    expect(slotWindowOn({ startTime: "nope", endTime: "16:00" }, "2026-01-26")).toBeNull();
    expect(slotWindowOn({ startTime: "16:00", endTime: "18:00" }, "2026-02-30")).toBeNull();
  });
});
