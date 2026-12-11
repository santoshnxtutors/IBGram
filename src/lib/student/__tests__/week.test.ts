import { describe, expect, it } from "vitest";

import {
  ATTAINMENT_MIN_NOTES,
  addCivilDays,
  attainmentBands,
  attendanceRate,
  civilDayGap,
  classTone,
  sessionsRemaining,
  weekCounts,
  weekStrip,
  type PackageLike,
  type WeekClassInput,
} from "@/lib/student/week";

const NY = "America/New_York";
const IST = "Asia/Kolkata";

describe("addCivilDays", () => {
  it("rolls into the next month and year", () => {
    expect(addCivilDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addCivilDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addCivilDays("2026-01-01", -1)).toBe("2025-12-31");
  });

  it("knows about leap days", () => {
    expect(addCivilDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addCivilDays("2026-02-28", 1)).not.toBe("2026-02-29");
  });

  it("crosses a spring-forward date without losing the short day", () => {
    // US DST 2026 starts on 8 March. The day is 23 hours long, which is the
    // case millisecond arithmetic gets wrong.
    expect(addCivilDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addCivilDays("2026-03-08", 1)).toBe("2026-03-09");
  });

  it("rejects a date that is not a date", () => {
    expect(addCivilDays("2026-02-30", 1)).toBeNull();
    expect(addCivilDays("2026-13-01", 1)).toBeNull();
    expect(addCivilDays("not-a-date", 1)).toBeNull();
    expect(addCivilDays("2026-03-04", 1.5)).toBeNull();
  });
});

describe("weekStrip", () => {
  const dates = (now: string, zone: string) =>
    weekStrip([], Date.parse(now), zone).map((day) => day.date);

  it("always returns seven consecutive days, even with no classes", () => {
    const strip = weekStrip([], Date.parse("2026-03-04T10:00:00Z"), IST);
    expect(strip).toHaveLength(7);
    expect(strip.map((day) => day.date)).toEqual([
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ]);
    expect(strip[0]!.isToday).toBe(true);
    expect(strip.slice(1).every((day) => !day.isToday)).toBe(true);
  });

  it("does not skip the day the clocks go forward", () => {
    // 23:30 on 6 March in New York. Adding 86,400,000ms twice from here lands
    // on 9 March 00:30 EDT and skips 8 March entirely.
    const days = dates("2026-03-07T04:30:00Z", NY);
    expect(days).toEqual([
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
      "2026-03-11",
      "2026-03-12",
    ]);
  });

  it("does not repeat the day the clocks go back", () => {
    // 00:30 on 1 November in New York, a 25-hour day. Millisecond arithmetic
    // yields 1 November twice and only six distinct dates.
    const days = dates("2026-11-01T04:30:00Z", NY);
    expect(days).toEqual([
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-07",
    ]);
    expect(new Set(days).size).toBe(7);
  });

  it("buckets a class by the viewer's calendar day, not by UTC", () => {
    // 20:00 UTC on 4 March is 01:30 on 5 March in India.
    const classes: WeekClassInput[] = [
      { id: "c1", subject: "Physics HL", scheduledAt: "2026-03-04T20:00:00Z", status: "scheduled" },
    ];
    const now = Date.parse("2026-03-04T06:00:00Z");

    const ist = weekStrip(classes, now, IST);
    expect(ist.find((day) => day.classes.length)?.date).toBe("2026-03-05");
    expect(ist.find((day) => day.classes.length)?.classes[0]!.time).toBe("01:30");

    const utc = weekStrip(classes, now, "UTC");
    expect(utc.find((day) => day.classes.length)?.date).toBe("2026-03-04");
    expect(utc.find((day) => day.classes.length)?.classes[0]!.time).toBe("20:00");
  });

  it("sorts a day's classes earliest first and tones them by status", () => {
    const classes: WeekClassInput[] = [
      { id: "late", subject: "Maths", scheduledAt: "2026-03-04T15:00:00Z", status: "cancelled" },
      { id: "early", subject: "Chem", scheduledAt: "2026-03-04T09:00:00Z", status: "completed" },
      { id: "mid", subject: "Bio", scheduledAt: "2026-03-04T12:00:00Z", status: "scheduled" },
    ];
    const day = weekStrip(classes, Date.parse("2026-03-04T06:00:00Z"), "UTC")[0]!;
    expect(day.classes.map((c) => c.id)).toEqual(["early", "mid", "late"]);
    expect(day.classes.map((c) => c.tone)).toEqual(["settled", "progress", "danger"]);
  });

  it("drops classes outside the seven days and unparseable ones", () => {
    const classes: WeekClassInput[] = [
      { id: "past", scheduledAt: "2026-02-20T09:00:00Z", status: "completed" },
      { id: "far", scheduledAt: "2026-04-20T09:00:00Z", status: "scheduled" },
      { id: "junk", scheduledAt: "whenever", status: "scheduled" },
      { id: "nan", scheduledAt: new Date(Number.NaN), status: "scheduled" },
      { id: "in", scheduledAt: "2026-03-06T09:00:00Z", status: "scheduled" },
    ];
    const strip = weekStrip(classes, Date.parse("2026-03-04T06:00:00Z"), "UTC");
    expect(strip.flatMap((day) => day.classes).map((c) => c.id)).toEqual(["in"]);
  });

  it("labels each day without a hardcoded weekday table", () => {
    // 4 March 2026 is a Wednesday.
    const strip = weekStrip([], Date.parse("2026-03-04T06:00:00Z"), "UTC");
    expect(strip[0]!.weekday).toBe("Wed");
    expect(strip[0]!.letter).toBe("W");
    expect(strip[0]!.dayOfMonth).toBe(4);
    expect(strip.map((day) => day.letter)).toEqual(["W", "T", "F", "S", "S", "M", "T"]);
  });

  it("falls back to a usable zone instead of throwing on a bad one", () => {
    expect(weekStrip([], Date.parse("2026-03-04T06:00:00Z"), "Mars/Olympus")).toHaveLength(7);
  });

  it("refuses a non-finite now rather than starting the week in 1970", () => {
    expect(() => weekStrip([], Number.NaN, "UTC")).toThrow(RangeError);
    expect(() => weekStrip([], new Date(Number.NaN), "UTC")).toThrow(RangeError);
  });
});

describe("homework due in the week (W1)", () => {
  it("flags the viewer's calendar day it is due, not the UTC one", () => {
    // 20:00 UTC on 4 March is 01:30 on 5 March in India.
    const days = weekStrip([], "2026-03-04T06:00:00Z", IST, ["2026-03-04T20:00:00Z", null, "not a date"]);
    expect(days.find((day) => day.date === "2026-03-05")!.due).toBe(1);
    expect(days.reduce((sum, day) => sum + day.due, 0)).toBe(1);
  });

  it("counts the week's classes without the cancelled or the moved, and the homework due", () => {
    const classes: WeekClassInput[] = [
      { id: "a", scheduledAt: "2026-03-05T10:00:00Z", status: "scheduled" },
      { id: "b", scheduledAt: "2026-03-05T12:00:00Z", status: "cancelled" },
      { id: "c", scheduledAt: "2026-03-06T10:00:00Z", status: "rescheduled" },
      { id: "d", scheduledAt: "2026-03-07T10:00:00Z", status: "completed" },
    ];
    const days = weekStrip(classes, "2026-03-04T06:00:00Z", IST, ["2026-03-06T10:00:00Z"]);
    expect(weekCounts(days)).toEqual({ classes: 2, due: 1 });
  });
});

describe("civilDayGap", () => {
  it("counts calendar days in the zone: 11pm tonight is today, 1am is tomorrow", () => {
    const now = "2026-03-04T06:00:00Z"; // 11:30 in India
    expect(civilDayGap("2026-03-04T17:29:00Z", now, IST)).toBe(0); // 22:59
    expect(civilDayGap("2026-03-04T19:30:00Z", now, IST)).toBe(1); // 01:00 on the 5th
    expect(civilDayGap("2026-03-03T06:00:00Z", now, IST)).toBe(-1);
  });

  it("is not thrown by a 23-hour day", () => {
    // From 6 March into 9 March across New York's spring-forward night.
    expect(civilDayGap("2026-03-09T16:00:00Z", "2026-03-06T16:00:00Z", NY)).toBe(3);
  });
});

describe("classTone", () => {
  it("maps the statuses the schema documents", () => {
    expect(classTone("scheduled")).toBe("progress");
    expect(classTone("completed")).toBe("settled");
    expect(classTone("cancelled")).toBe("danger");
    expect(classTone("no_show")).toBe("attention");
    expect(classTone("rescheduled")).toBe("attention");
  });

  it("stays neutral for a status it has never heard of", () => {
    expect(classTone("quantum")).toBe("muted");
    expect(classTone("")).toBe("muted");
    expect(classTone(null)).toBe("muted");
  });

  it("ignores case and padding, which admin writes have produced before", () => {
    expect(classTone(" Cancelled ")).toBe("danger");
  });
});

describe("attendanceRate", () => {
  it("is null with nothing recorded, not 0%", () => {
    expect(attendanceRate([])).toBeNull();
  });

  it("is null when every row is excused, because the denominator is empty", () => {
    expect(attendanceRate([{ status: "excused" }, { status: "excused" }])).toBeNull();
  });

  it("counts late as attended and excused as neither", () => {
    expect(
      attendanceRate([
        { status: "present" },
        { status: "late" },
        { status: "excused" },
        { status: "absent" },
      ]),
    ).toBe(67);
  });

  it("returns a real 0 for a student who attended nothing", () => {
    // Distinct from null: this student has had classes and missed them.
    expect(attendanceRate([{ status: "absent" }, { status: "absent" }])).toBe(0);
  });

  it("rounds to a whole percent", () => {
    expect(attendanceRate([{ status: "present" }, { status: "absent" }, { status: "absent" }])).toBe(33);
    expect(attendanceRate([{ status: "present" }, { status: "present" }, { status: "absent" }])).toBe(67);
    expect(attendanceRate([{ status: "present" }])).toBe(100);
  });

  it("ignores a status it does not recognise rather than guessing", () => {
    expect(attendanceRate([{ status: "present" }, { status: "maybe" }, { status: null }])).toBe(100);
    expect(attendanceRate([{ status: "maybe" }])).toBeNull();
  });
});

describe("sessionsRemaining", () => {
  const pkg = (sessionsTotal: number, sessionsUsed: number, status = "active"): PackageLike => ({
    sessionsTotal,
    sessionsUsed,
    status,
  });

  it("is null with no package at all", () => {
    expect(sessionsRemaining([])).toBeNull();
  });

  it("is null when nothing is active, rather than 0 of 0", () => {
    expect(sessionsRemaining([pkg(10, 10, "exhausted"), pkg(5, 0, "expired")])).toBeNull();
  });

  it("clamps per package so one over-consumed package cannot eat another", () => {
    // Summing first gives 10 - 12 + 5 - 0 = 3, which hides five paid-for
    // sessions behind somebody else's double-count.
    expect(sessionsRemaining([pkg(10, 12), pkg(5, 0)])).toEqual({ remaining: 5, total: 15 });
  });

  it("returns a real 0 when every active session has been used", () => {
    expect(sessionsRemaining([pkg(8, 8)])).toEqual({ remaining: 0, total: 8 });
  });

  it("ignores packages that cannot be drawn from", () => {
    expect(
      sessionsRemaining([pkg(10, 2), pkg(6, 0, "cancelled"), pkg(4, 0, "transferred")]),
    ).toEqual({ remaining: 8, total: 10 });
  });

  it("survives bad numbers without producing a negative or a fraction", () => {
    expect(sessionsRemaining([pkg(Number.NaN, 3), pkg(-4, 0), pkg(7.6, 1.2)])).toEqual({
      remaining: 6,
      total: 7,
    });
  });

  it("treats a missing count as zero rather than NaN", () => {
    expect(sessionsRemaining([{ status: "active" }])).toEqual({ remaining: 0, total: 0 });
  });
});

describe("attainmentBands", () => {
  const syllabus = (subject: string, ...topics: string[]) =>
    topics.map((topic) => ({ subject, topic }));

  const notes = (subject: string, ratings: (number | null)[], topics: string[] = []) =>
    ratings.map((studentRating, i) => ({
      subject,
      studentRating,
      topicsCovered: topics[i] ?? "",
    }));

  it("omits a subject with fewer rated notes than the threshold", () => {
    expect(ATTAINMENT_MIN_NOTES).toBe(3);
    const two = notes("Physics HL", [4, 4]);
    expect(attainmentBands(two, syllabus("Physics HL", "Kinematics"))).toEqual([]);
  });

  it("includes a subject at exactly the threshold", () => {
    const bands = attainmentBands(notes("Physics HL", [4, 4, 4]), syllabus("Physics HL", "Kinematics"));
    expect(bands).toHaveLength(1);
    expect(bands[0]!.notes).toBe(3);
  });

  it("omits a subject with no syllabus, rather than claiming x of 0 topics", () => {
    expect(attainmentBands(notes("Physics HL", [4, 4, 4]), [])).toEqual([]);
    expect(attainmentBands(notes("Physics HL", [4, 4, 4]), syllabus("Maths AA HL", "Calculus"))).toEqual(
      [],
    );
  });

  it("maps a 1-5 mean onto the 1-7 band scale", () => {
    const band = (ratings: number[]) =>
      attainmentBands(notes("Maths AA HL", ratings), syllabus("Maths AA HL", "Calculus"))[0]!.band;
    expect(band([1, 1, 1])).toBe(1);
    expect(band([3, 3, 3])).toBe(4);
    expect(band([5, 5, 5])).toBe(7);
    expect(band([2, 3, 4])).toBe(4);
    expect(band([4, 4, 4])).toBe(6);
  });

  it("ignores a rating outside 1-5 instead of clamping bad data into a good report", () => {
    const rows = notes("Maths AA HL", [9, 9, 9, 1, 1, 1]);
    const bands = attainmentBands(rows, syllabus("Maths AA HL", "Calculus"));
    expect(bands[0]!.notes).toBe(3);
    expect(bands[0]!.band).toBe(1);
  });

  it("drops the subject when the only ratings were unusable", () => {
    expect(
      attainmentBands(notes("Maths AA HL", [0, 6, null]), syllabus("Maths AA HL", "Calculus")),
    ).toEqual([]);
  });

  it("treats one subject spelled two ways as one subject", () => {
    const rows = [...notes("Physics HL", [4, 4]), ...notes("physics  hl", [4])];
    const bands = attainmentBands(rows, syllabus("PHYSICS HL", "Kinematics"));
    expect(bands).toHaveLength(1);
    expect(bands[0]!.notes).toBe(3);
    // The first spelling seen is what the row renders.
    expect(bands[0]!.subject).toBe("Physics HL");
  });

  it("counts covered topics past punctuation and casing", () => {
    const rows = notes("Physics HL", [4, 4, 4], [
      "Covered: Kinematics, and SUVAT.",
      "Projectile motion — worked problems",
      "",
    ]);
    const bands = attainmentBands(
      rows,
      syllabus("Physics HL", "Kinematics", "Projectile Motion", "Thermal physics"),
    );
    expect(bands[0]!.topicsCovered).toBe(2);
    expect(bands[0]!.topicsTotal).toBe(3);
  });

  it("does not credit a topic that spans two notes", () => {
    const rows = notes("Physics HL", [4, 4, 4], [
      "kinematics and projectile",
      "motion graphs",
      "",
    ]);
    const bands = attainmentBands(rows, syllabus("Physics HL", "projectile motion"));
    expect(bands[0]!.topicsCovered).toBe(0);
  });

  it("does not let a duplicated syllabus row inflate the denominator", () => {
    const bands = attainmentBands(
      notes("Physics HL", [4, 4, 4]),
      syllabus("Physics HL", "Kinematics", "kinematics", "KINEMATICS "),
    );
    expect(bands[0]!.topicsTotal).toBe(1);
  });

  it("returns subjects alphabetically so the block does not reshuffle", () => {
    const rows = [...notes("Physics HL", [4, 4, 4]), ...notes("Chemistry SL", [3, 3, 3])];
    const topics = [...syllabus("Physics HL", "Kinematics"), ...syllabus("Chemistry SL", "Moles")];
    expect(attainmentBands(rows, topics).map((band) => band.subject)).toEqual([
      "Chemistry SL",
      "Physics HL",
    ]);
  });

  it("ignores rows with no subject at all", () => {
    const rows = [{ subject: "   ", studentRating: 4, topicsCovered: "x" }, ...notes("Physics HL", [4, 4, 4])];
    expect(attainmentBands(rows, syllabus("Physics HL", "Kinematics"))).toHaveLength(1);
  });

  it("is empty for empty input", () => {
    expect(attainmentBands([], [])).toEqual([]);
  });
});
