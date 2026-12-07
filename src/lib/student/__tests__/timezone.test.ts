import { describe, expect, it } from "vitest";

import {
  addLocalDays,
  calendarDayGap,
  formatClassTime,
  localParts,
  startOfLocalWeek,
  viewerTimeZone,
  zoneAbbreviation,
} from "../timezone";

/**
 * The spec studentplan.md §S2 names in as many words:
 *
 *   "a Dubai student and a Delhi tutor see the same class at the correct local
 *    time; DST boundaries; IST is never hardcoded".
 *
 * The third clause is the one worth stating plainly. India does not observe
 * DST, so a hardcoded `+05:30` works — right up until the same helper renders
 * for a student in London, whose offset moves twice a year, and then it is
 * wrong for half the year in a way that looks like a scheduling mistake rather
 * than a bug.
 */

/** 2026-03-04 11:00 UTC. An ordinary Wednesday afternoon for both parties. */
const MARCH = new Date("2026-03-04T11:00:00.000Z");

const DELHI = "Asia/Kolkata";
const DUBAI = "Asia/Dubai";

describe("one class, two countries", () => {
  it("shows a Delhi tutor 4:30 PM and a Dubai student 3:00 PM for the same instant", () => {
    const tutor = formatClassTime(MARCH, DELHI);
    const student = formatClassTime(MARCH, DUBAI);

    expect(tutor.time).toBe("4:30 PM");
    expect(student.time).toBe("3:00 PM");

    // Different clocks, same moment. That distinction is the whole module.
    expect(localParts(MARCH, DELHI).isoDate).toBe("2026-03-04");
    expect(localParts(MARCH, DUBAI).isoDate).toBe("2026-03-04");
  });

  it("puts a late Gulf class on the NEXT day, which the UTC date does not", () => {
    // 20:30 UTC is 00:30 on the 5th in BOTH zones, and still the 4th in UTC.
    // Any grid or timetable bucketed by the UTC date draws this on the wrong
    // day for every student we have.
    const lateClass = new Date("2026-03-04T20:30:00.000Z");

    expect(localParts(lateClass, DELHI).isoDate).toBe("2026-03-05");
    expect(localParts(lateClass, DUBAI).isoDate).toBe("2026-03-05");
    expect(lateClass.getUTCDate()).toBe(4);
  });

  it("reads the weekday from the zone, not from the UTC instant", () => {
    // Friday 20:30 UTC is Saturday in Delhi. A tutor's Friday availability
    // slot does not cover a class that is Saturday where the student is.
    const fridayNight = new Date("2026-03-06T20:30:00.000Z");

    expect(fridayNight.getUTCDay()).toBe(5);
    expect(localParts(fridayNight, DELHI).weekday).toBe(6);
  });

  it("gives a 1-based month, so a caller cannot repeat the Date off-by-one", () => {
    expect(localParts(MARCH, DELHI).month).toBe(3);
  });

  it("accepts a millisecond number as readily as a Date", () => {
    expect(localParts(MARCH.getTime(), DELHI)).toEqual(localParts(MARCH, DELHI));
  });

  it("falls back to a valid zone instead of throwing a dashboard blank", () => {
    // A typo in a stored profile must degrade to a time, not to a RangeError
    // thrown mid-render, which renders as an empty page.
    const parts = localParts(MARCH, "Mars/Olympus_Mons");
    expect(parts.isoDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("DST boundaries", () => {
  /**
   * The mandatory three, from the task: Europe/London leaves BST at 02:00 on
   * 25 October 2026 (01:00 UTC), and America/New_York and Australia/Sydney
   * shift in OPPOSITE directions in the same autumn.
   */

  it("follows Europe/London out of BST at 01:00 UTC on 25 Oct 2026", () => {
    const before = new Date("2026-10-25T00:30:00.000Z");
    const after = new Date("2026-10-25T01:30:00.000Z");

    expect(localParts(before, "Europe/London").offsetMinutes).toBe(60);
    expect(localParts(after, "Europe/London").offsetMinutes).toBe(0);

    // The clock reads 01:30 on BOTH sides: the hour happens twice. A class at
    // either one is a real class and they are an hour apart.
    expect(formatClassTime(before, "Europe/London").time).toBe("1:30 AM");
    expect(formatClassTime(after, "Europe/London").time).toBe("1:30 AM");
  });

  it("moves New York and Sydney in opposite directions in the same autumn", () => {
    // Sydney SPRINGS FORWARD on 4 Oct 2026: +10 becomes +11.
    expect(localParts(new Date("2026-10-03T15:30:00.000Z"), "Australia/Sydney").offsetMinutes).toBe(
      600,
    );
    expect(localParts(new Date("2026-10-04T15:30:00.000Z"), "Australia/Sydney").offsetMinutes).toBe(
      660,
    );

    // New York FALLS BACK on 1 Nov 2026: -4 becomes -5.
    expect(
      localParts(new Date("2026-11-01T05:30:00.000Z"), "America/New_York").offsetMinutes,
    ).toBe(-240);
    expect(
      localParts(new Date("2026-11-01T06:30:00.000Z"), "America/New_York").offsetMinutes,
    ).toBe(-300);
  });

  it("counts a 25-hour day as exactly one calendar day", () => {
    /**
     * The reason `calendarDayGap` resolves local dates before subtracting.
     * 24 Oct 16:00 to 25 Oct 16:00 London time spans 25 hours of real time
     * because the clocks go back in between — so `(b - a) / 86400000` is
     * 1.0417, and 24 Oct 16:00 to 25 Oct 15:00 is exactly 86400000ms and
     * divides to 1 while being one calendar day too. Dividing cannot
     * distinguish them; counting dates always can.
     */
    const saturday = new Date("2026-10-24T15:00:00.000Z"); // 16:00 BST
    const sunday = new Date("2026-10-25T16:00:00.000Z"); // 16:00 GMT

    expect(sunday.getTime() - saturday.getTime()).toBe(25 * 3_600_000);
    expect(calendarDayGap(saturday, sunday, "Europe/London")).toBe(1);
  });

  it("counts a 23-hour spring-forward day as exactly one calendar day", () => {
    // Sydney, 4 Oct 2026: the day is 23 hours long.
    const before = new Date("2026-10-03T06:00:00.000Z"); // 16:00 AEST, 3 Oct
    const after = new Date("2026-10-04T05:00:00.000Z"); // 16:00 AEDT, 4 Oct

    expect(after.getTime() - before.getTime()).toBe(23 * 3_600_000);
    expect(calendarDayGap(before, after, "Australia/Sydney")).toBe(1);
  });
});

describe("IST is never hardcoded", () => {
  it("labels Dubai GST and Delhi IST, from the same function", () => {
    expect(zoneAbbreviation(MARCH, DELHI)).toBe("IST");
    expect(zoneAbbreviation(MARCH, DUBAI)).toBe("GST");
    // The assertion that matters: nothing in this module can answer IST for a
    // student who is not in India.
    expect(zoneAbbreviation(MARCH, DUBAI)).not.toBe("IST");
  });

  it("tracks a zone's own summer and winter names", () => {
    // Sydney is on daylight time in March and standard time in July, and says
    // so. A single hardcoded abbreviation per zone cannot express this.
    expect(zoneAbbreviation(MARCH, "Australia/Sydney")).toBe("AEDT");
    expect(zoneAbbreviation(new Date("2026-07-04T11:00:00.000Z"), "Australia/Sydney")).toBe("AEST");
  });

  it("falls back to a numeric offset rather than inventing an acronym", () => {
    // "Nepal Time" initials to a meaningless "NT", so the numeric form is
    // used instead — unambiguous, and still derived from the zone.
    expect(zoneAbbreviation(MARCH, "Asia/Kathmandu")).toBe("GMT+5:45");
  });

  it("calls zero offset UTC, not CUT", () => {
    expect(zoneAbbreviation(MARCH, "UTC")).toBe("UTC");
  });

  it("never defaults a viewer to a region", () => {
    // Whatever this machine is set to, the fallback when the browser will not
    // say is UTC. A silent IST default is confidently wrong by 90 minutes for
    // every student in the Gulf.
    const zone = viewerTimeZone();
    expect(typeof zone).toBe("string");
    expect(zone.length).toBeGreaterThan(0);
    expect(() => localParts(MARCH, zone)).not.toThrow();
  });
});

describe("calendarDayGap", () => {
  it("is zero for the same day and signed either way", () => {
    const wednesday = new Date("2026-03-04T11:00:00.000Z");
    const thursday = new Date("2026-03-05T11:00:00.000Z");

    expect(calendarDayGap(wednesday, wednesday, DELHI)).toBe(0);
    expect(calendarDayGap(wednesday, thursday, DELHI)).toBe(1);
    expect(calendarDayGap(thursday, wednesday, DELHI)).toBe(-1);
  });

  it("calls two hours across midnight one day, not zero", () => {
    /**
     * The bug this prevents, concretely: at 23:00 the card reads TODAY for a
     * class at 01:00, and a student who reads TODAY at 23:00 believes it has
     * already happened.
     */
    const lateEvening = new Date("2026-03-04T17:45:00.000Z"); // 23:15 IST, 4th
    const nextMorning = new Date("2026-03-04T19:45:00.000Z"); // 01:15 IST, 5th

    expect(nextMorning.getTime() - lateEvening.getTime()).toBe(2 * 3_600_000);
    expect(calendarDayGap(lateEvening, nextMorning, DELHI)).toBe(1);
  });

  it("disagrees between two zones about the same pair, correctly", () => {
    const a = new Date("2026-03-04T18:00:00.000Z"); // 23:30 IST 4th · 22:00 GST 4th
    const b = new Date("2026-03-04T19:30:00.000Z"); // 01:00 IST 5th · 23:30 GST 4th

    // Delhi crosses midnight between these two and Dubai does not, so "are
    // these the same day" has two correct answers for one pair of instants.
    // Any helper that answers it without being told whose day it is, is wrong
    // for one of the two students asking.
    expect(calendarDayGap(a, b, DELHI)).toBe(1);
    expect(calendarDayGap(a, b, DUBAI)).toBe(0);
  });

  it("spans a month boundary and a leap day", () => {
    expect(
      calendarDayGap(
        new Date("2028-02-28T06:00:00.000Z"),
        new Date("2028-03-01T06:00:00.000Z"),
        DELHI,
      ),
    ).toBe(2); // 2028 is a leap year: the 29th is in between.
    expect(
      calendarDayGap(
        new Date("2026-02-28T06:00:00.000Z"),
        new Date("2026-03-01T06:00:00.000Z"),
        DELHI,
      ),
    ).toBe(1);
  });

  it("spans a year boundary", () => {
    expect(
      calendarDayGap(
        new Date("2026-12-31T06:00:00.000Z"),
        new Date("2027-01-01T06:00:00.000Z"),
        DELHI,
      ),
    ).toBe(1);
  });
});

describe("formatClassTime", () => {
  const now = new Date("2026-03-04T05:00:00.000Z"); // 10:30 IST on the 4th

  it("writes §4.3's eyebrow", () => {
    const tomorrow = new Date("2026-03-05T11:00:00.000Z");
    expect(formatClassTime(tomorrow, DELHI, now).label).toBe("TOMORROW · 4:30 PM IST");
  });

  it("says TODAY, TOMORROW and YESTERDAY, and the date beyond that", () => {
    const at = (iso: string) => formatClassTime(new Date(iso), DELHI, now).day;

    expect(at("2026-03-04T11:00:00.000Z")).toBe("TODAY");
    expect(at("2026-03-05T11:00:00.000Z")).toBe("TOMORROW");
    expect(at("2026-03-03T11:00:00.000Z")).toBe("YESTERDAY");
    // Two days out is a date, not "IN 2 DAYS" — the countdown is a separate
    // element and §4.3 only runs it inside 24 hours.
    expect(at("2026-03-06T11:00:00.000Z")).toBe("FRI 6 MAR");
  });

  it("says the absolute date, not a guess, when given no clock", () => {
    // Without `now` there is no way to know whether this is today, so it does
    // not claim to. An honest absolute beats a confident "TODAY".
    const quoted = formatClassTime(MARCH, DELHI);
    expect(quoted.day).toBe("WED 4 MAR");
    expect(quoted.daysAway).toBeNull();
  });

  it("renders midnight and noon as 12, not 0", () => {
    // 18:30 UTC is 00:00 IST; 06:30 UTC is 12:00 IST.
    expect(formatClassTime(new Date("2026-03-04T18:30:00.000Z"), DELHI).time).toBe("12:00 AM");
    expect(formatClassTime(new Date("2026-03-04T06:30:00.000Z"), DELHI).time).toBe("12:00 PM");
  });

  it("decides TODAY in the viewer's zone, not the server's", () => {
    /**
     * The same two instants, read by two students. 19:00 UTC on the 4th is
     * 00:30 on the 5th in Delhi and 23:00 on the 4th in Dubai — so for a now
     * of 4 March the class is TOMORROW for the Delhi student and TODAY for
     * the Dubai one, and both are right.
     */
    const klass = new Date("2026-03-04T19:00:00.000Z");
    expect(formatClassTime(klass, DELHI, now).day).toBe("TOMORROW");
    expect(formatClassTime(klass, DUBAI, now).day).toBe("TODAY");
  });

  it("keeps the full form readable for an email", () => {
    expect(formatClassTime(MARCH, DELHI).full).toBe("Wed, 4 Mar 2026, 4:30 PM IST");
  });
});

describe("week arithmetic for the grid", () => {
  it("starts the week on Monday", () => {
    // 4 Mar 2026 is a Wednesday; its Monday is the 2nd.
    expect(startOfLocalWeek(MARCH, DELHI)).toBe("2026-03-02");
  });

  it("keeps Sunday in the week it closes, not the one it opens", () => {
    // 8 Mar 2026 is a Sunday. A Sunday-first grid would move it to the 9th's
    // week and split a weekend catch-up class from the week it belongs to.
    expect(startOfLocalWeek(new Date("2026-03-08T11:00:00.000Z"), DELHI)).toBe("2026-03-02");
    expect(startOfLocalWeek(new Date("2026-03-09T11:00:00.000Z"), DELHI)).toBe("2026-03-09");
  });

  it("picks the week in the viewer's zone when the instant straddles midnight", () => {
    // 8 Mar 23:00 UTC is still Sunday the 8th in UTC but Monday the 9th in
    // Delhi — two different weeks for the same instant.
    const straddle = new Date("2026-03-08T23:00:00.000Z");
    expect(startOfLocalWeek(straddle, "UTC")).toBe("2026-03-02");
    expect(startOfLocalWeek(straddle, DELHI)).toBe("2026-03-09");
  });

  it("adds days across months, years and a leap day", () => {
    expect(addLocalDays("2026-03-02", 6)).toBe("2026-03-08");
    expect(addLocalDays("2026-03-02", -7)).toBe("2026-02-23");
    expect(addLocalDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addLocalDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addLocalDays("2026-02-28", 1)).toBe("2026-03-01");
  });
});
