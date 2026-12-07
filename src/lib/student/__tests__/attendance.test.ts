import { describe, expect, it } from "vitest";

import {
  type AttendanceRecord,
  type AttendanceStatus,
  attendanceBySubject,
  attendanceGrid,
  attendanceSummary,
  isAttendanceStatus,
  latestPerSession,
} from "../attendance";

/**
 * Attendance per subject: a track plus a dot grid, tutor-marked and
 * ops-correctable (studentplan.md §S2).
 *
 * The rule that decides whether any of it is trustworthy is that **a
 * correction supersedes the original rather than replacing it** — the history
 * stays, the latest mark for a session wins. Get it wrong in either direction
 * and the number a parent reads is wrong:
 *
 *   - Count both marks and one corrected class contributes twice. A student
 *     with ten classes shows eleven, a total the parent can see is wrong,
 *     attached to a percentage they cannot.
 *   - Keep the first and ops cannot correct anything, which is the whole
 *     reason `Attendance.markedById` exists.
 */

const DELHI = "Asia/Kolkata";

let seq = 0;
function mark(
  overrides: Partial<AttendanceRecord> & Pick<AttendanceRecord, "status">,
): AttendanceRecord {
  seq += 1;
  return {
    sessionId: `s${seq}`,
    subject: "Mathematics AA HL",
    scheduledAt: new Date("2026-03-04T11:00:00.000Z"),
    markedAt: new Date("2026-03-04T12:00:00.000Z"),
    ...overrides,
  };
}

describe("a correction supersedes the original", () => {
  it("counts the later mark and discards the earlier one", () => {
    const rows: AttendanceRecord[] = [
      {
        sessionId: "class-1",
        subject: "Physics HL",
        scheduledAt: new Date("2026-03-02T11:00:00.000Z"),
        status: "present",
        markedAt: new Date("2026-03-02T12:00:00.000Z"), // the tutor
      },
      {
        sessionId: "class-1",
        subject: "Physics HL",
        scheduledAt: new Date("2026-03-02T11:00:00.000Z"),
        status: "absent",
        markedAt: new Date("2026-03-03T09:00:00.000Z"), // ops, next morning
      },
    ];

    const summary = attendanceSummary(rows);

    // One class, not two, and the ops correction is the one that counts.
    expect(summary).not.toBeNull();
    expect(summary!.recorded).toBe(1);
    expect(summary!.counted).toBe(1);
    expect(summary!.absent).toBe(1);
    expect(summary!.present).toBe(0);
    expect(summary!.rate).toBe(0);
  });

  it("does not depend on the order the loader returned the rows in", () => {
    const tutorMark = mark({
      sessionId: "class-1",
      status: "present",
      markedAt: new Date("2026-03-02T12:00:00.000Z"),
    });
    const opsCorrection = mark({
      sessionId: "class-1",
      status: "absent",
      markedAt: new Date("2026-03-03T09:00:00.000Z"),
    });

    // A loader with no explicit ORDER BY can hand these over either way, and
    // a parent must not see a different percentage on a refresh.
    expect(latestPerSession([tutorMark, opsCorrection])[0]!.status).toBe("absent");
    expect(latestPerSession([opsCorrection, tutorMark])[0]!.status).toBe("absent");
  });

  it("survives a chain of corrections, keeping only the last", () => {
    const at = (iso: string, status: AttendanceStatus) =>
      mark({ sessionId: "class-1", status, markedAt: new Date(iso) });

    const rows = [
      at("2026-03-02T12:00:00.000Z", "present"),
      at("2026-03-03T09:00:00.000Z", "absent"),
      at("2026-03-04T15:00:00.000Z", "excused"),
    ];

    const latest = latestPerSession(rows);
    expect(latest).toHaveLength(1);
    expect(latest[0]!.status).toBe("excused");
  });

  it("breaks a same-millisecond tie deterministically rather than flickering", () => {
    const sameMs = new Date("2026-03-03T09:00:00.000Z");
    const rows = [
      mark({ sessionId: "class-1", status: "present", markedAt: sameMs }),
      mark({ sessionId: "class-1", status: "absent", markedAt: sameMs }),
    ];

    // Later in the input wins. Any rule would do; having none means the rate
    // changes between two renders of identical data.
    expect(latestPerSession(rows)[0]!.status).toBe("absent");
    expect(latestPerSession(rows)[0]!.status).toBe("absent");
  });

  it("leaves other sessions alone when one is corrected", () => {
    const rows = [
      mark({ sessionId: "a", status: "present", markedAt: new Date("2026-03-02T12:00:00.000Z") }),
      mark({ sessionId: "b", status: "present", markedAt: new Date("2026-03-03T12:00:00.000Z") }),
      mark({ sessionId: "a", status: "absent", markedAt: new Date("2026-03-04T12:00:00.000Z") }),
    ];

    const summary = attendanceSummary(rows)!;
    expect(summary.recorded).toBe(2);
    expect(summary.present).toBe(1);
    expect(summary.absent).toBe(1);
  });

  it("drops a row with an unreadable markedAt instead of poisoning the sort", () => {
    // NaN comparisons are false in both directions, so one bad row left in
    // the array makes the order undefined and can promote a superseded mark.
    const rows = [
      mark({ sessionId: "a", status: "absent", markedAt: new Date("nope") }),
      mark({ sessionId: "a", status: "present", markedAt: new Date("2026-03-02T12:00:00.000Z") }),
    ];

    expect(latestPerSession(rows)).toHaveLength(1);
    expect(latestPerSession(rows)[0]!.status).toBe("present");
  });

  it("drops a status the schema does not define", () => {
    // `Attendance.status` is a string column, so a bad value is reachable.
    // Counting it would make `counted` disagree with its own parts.
    const rows = [
      mark({ sessionId: "a", status: "showed_up" as AttendanceStatus }),
      mark({ sessionId: "b", status: "present" }),
    ];
    expect(latestPerSession(rows)).toHaveLength(1);
    expect(attendanceSummary(rows)!.recorded).toBe(1);
  });
});

describe("attendanceSummary", () => {
  it("returns null when nothing is recorded", () => {
    // NEVER FABRICATE: a student whose first class has not happened has no
    // attendance rate. An invented 100% reads as a fact about their child.
    expect(attendanceSummary([])).toBeNull();
  });

  it("returns null when the subject asked for has nothing", () => {
    const rows = [mark({ subject: "Physics HL", status: "present" })];
    expect(attendanceSummary(rows, "Chemistry SL")).toBeNull();
  });

  it("returns null when every mark is excused", () => {
    /**
     * The subtle one. Excused is held out of the denominator, so two excused
     * classes give a `counted` of 0 and a rate of 0/0 — NaN, which renders as
     * "NaN%" or gets coerced to 0% and tells a parent their child attends
     * nothing. Absent is the honest answer.
     */
    const rows = [
      mark({ sessionId: "a", status: "excused" }),
      mark({ sessionId: "b", status: "excused" }),
    ];
    expect(attendanceSummary(rows)).toBeNull();
  });

  it("counts late as attended", () => {
    // The class happened and the tutor taught it. Lateness is a signal kept in
    // its own count, not a deduction from the rate.
    const rows = [
      mark({ sessionId: "a", status: "present" }),
      mark({ sessionId: "b", status: "late" }),
    ];
    const summary = attendanceSummary(rows)!;

    expect(summary.rate).toBe(100);
    expect(summary.late).toBe(1);
    expect(summary.present).toBe(1);
  });

  it("keeps an excused absence out of the denominator", () => {
    // Nine attended, one absent, one excused. 9/10, not 9/11 — a family that
    // told us about a bereavement is not punished for it twice.
    const rows = [
      ...Array.from({ length: 9 }, (_, index) =>
        mark({ sessionId: `p${index}`, status: "present" }),
      ),
      mark({ sessionId: "a", status: "absent" }),
      mark({ sessionId: "e", status: "excused" }),
    ];

    const summary = attendanceSummary(rows)!;
    expect(summary.counted).toBe(10);
    expect(summary.recorded).toBe(11);
    expect(summary.rate).toBe(90);
    expect(summary.excused).toBe(1);
  });

  it("rounds the rate to a whole number", () => {
    // 2 of 3 is 66.666…; a card showing "66.66666666666666%" has happened.
    const rows = [
      mark({ sessionId: "a", status: "present" }),
      mark({ sessionId: "b", status: "present" }),
      mark({ sessionId: "c", status: "absent" }),
    ];
    expect(attendanceSummary(rows)!.rate).toBe(67);
  });

  it("filters by subject without letting another subject's absence leak in", () => {
    const rows = [
      mark({ sessionId: "m1", subject: "Mathematics AA HL", status: "present" }),
      mark({ sessionId: "m2", subject: "Mathematics AA HL", status: "present" }),
      mark({ sessionId: "p1", subject: "Physics HL", status: "absent" }),
    ];

    expect(attendanceSummary(rows, "Mathematics AA HL")!.rate).toBe(100);
    expect(attendanceSummary(rows, "Physics HL")!.rate).toBe(0);
    expect(attendanceSummary(rows)!.rate).toBe(67);
  });

  it("is 0%, not null, for a student who has missed everything", () => {
    // A real 0 and an absent figure are different facts and must look it.
    const rows = [mark({ sessionId: "a", status: "absent" })];
    const summary = attendanceSummary(rows)!;
    expect(summary.rate).toBe(0);
    expect(summary.counted).toBe(1);
  });
});

describe("attendanceBySubject", () => {
  it("gives each subject its own track, in a stable order", () => {
    const rows = [
      mark({ sessionId: "p1", subject: "Physics HL", status: "absent" }),
      mark({ sessionId: "m1", subject: "Mathematics AA HL", status: "present" }),
      mark({ sessionId: "c1", subject: "Chemistry SL", status: "late" }),
    ];

    const tracks = attendanceBySubject(rows);

    // Sorted, not insertion-ordered: Map order follows the loader's row order,
    // which follows whatever the database felt like returning.
    expect(tracks.map((track) => track.subject)).toEqual([
      "Chemistry SL",
      "Mathematics AA HL",
      "Physics HL",
    ]);
    expect(tracks.find((track) => track.subject === "Physics HL")!.summary.rate).toBe(0);
  });

  it("omits a subject whose only marks are excused rather than showing 0%", () => {
    const rows = [
      mark({ sessionId: "m1", subject: "Mathematics AA HL", status: "present" }),
      mark({ sessionId: "p1", subject: "Physics HL", status: "excused" }),
    ];

    expect(attendanceBySubject(rows).map((track) => track.subject)).toEqual([
      "Mathematics AA HL",
    ]);
  });

  it("is empty, not a throw, for a student with no attendance at all", () => {
    expect(attendanceBySubject([])).toEqual([]);
  });
});

describe("attendanceGrid", () => {
  /** Wednesday 4 March 2026, 10:30 IST. */
  const NOW = new Date("2026-03-04T05:00:00.000Z");

  it("builds whole Monday-to-Sunday weeks, oldest first", () => {
    const grid = attendanceGrid([], 4, NOW, DELHI);

    expect(grid.weeks).toHaveLength(4);
    for (const week of grid.weeks) expect(week).toHaveLength(7);

    // The window ends with the week containing `now`, so its shape does not
    // change when an old class is backfilled.
    expect(grid.from).toBe("2026-02-09");
    expect(grid.to).toBe("2026-03-08");
    expect(grid.weeks[3]![0]!.isoDate).toBe("2026-03-02");
    expect(grid.weeks[3]![6]!.isoDate).toBe("2026-03-08");
  });

  it("puts a class in the day it falls on IN THE VIEWER'S ZONE", () => {
    /**
     * The bug this prevents: 20:30 UTC on Wednesday is 02:00 Thursday in
     * Delhi. Bucketing by the UTC date draws a dot on a day the student had no
     * class and leaves the day they did blank — and then they dispute the one
     * that matters.
     */
    const lateClass = mark({
      sessionId: "late",
      status: "present",
      scheduledAt: new Date("2026-03-04T20:30:00.000Z"),
    });

    const inDelhi = attendanceGrid([lateClass], 1, NOW, DELHI);
    const inUtc = attendanceGrid([lateClass], 1, NOW, "UTC");

    const dotted = (grid: ReturnType<typeof attendanceGrid>) =>
      grid.weeks[0]!.filter((cell) => cell.status !== null).map((cell) => cell.isoDate);

    expect(dotted(inDelhi)).toEqual(["2026-03-05"]);
    expect(dotted(inUtc)).toEqual(["2026-03-04"]);
  });

  it("leaves a day with no class blank rather than guessing", () => {
    const grid = attendanceGrid([], 1, NOW, DELHI);
    for (const cell of grid.weeks[0]!) {
      expect(cell.status).toBeNull();
      expect(cell.classes).toBe(0);
    }
  });

  it("shows the WORST status when a day has more than one class", () => {
    // A student with two Tuesday classes who attended one and missed one has
    // missed one. A green dot for that day hides the only thing worth seeing.
    const tuesday = new Date("2026-03-03T11:00:00.000Z");
    const rows = [
      mark({ sessionId: "a", status: "present", scheduledAt: tuesday }),
      mark({ sessionId: "b", status: "absent", scheduledAt: tuesday }),
      mark({ sessionId: "c", status: "late", scheduledAt: tuesday }),
    ];

    const cell = attendanceGrid(rows, 1, NOW, DELHI).weeks[0]!.find(
      (day) => day.isoDate === "2026-03-03",
    )!;

    expect(cell.status).toBe("absent");
    expect(cell.classes).toBe(3);
  });

  it("ranks late above present and excused below it", () => {
    const tuesday = new Date("2026-03-03T11:00:00.000Z");
    const dayOf = (statuses: AttendanceStatus[]) =>
      attendanceGrid(
        statuses.map((status, index) =>
          mark({ sessionId: `x${index}`, status, scheduledAt: tuesday }),
        ),
        1,
        NOW,
        DELHI,
      ).weeks[0]!.find((day) => day.isoDate === "2026-03-03")!.status;

    expect(dayOf(["present", "late"])).toBe("late");
    // Excused is not a failure to attend, so it never overrides a real
    // attendance — and it is the only status that does not move the rate.
    expect(dayOf(["present", "excused"])).toBe("present");
    expect(dayOf(["excused"])).toBe("excused");
  });

  it("counts only the superseding mark on a corrected day", () => {
    const tuesday = new Date("2026-03-03T11:00:00.000Z");
    const rows = [
      mark({
        sessionId: "same",
        status: "absent",
        scheduledAt: tuesday,
        markedAt: new Date("2026-03-03T12:00:00.000Z"),
      }),
      mark({
        sessionId: "same",
        status: "present",
        scheduledAt: tuesday,
        markedAt: new Date("2026-03-03T18:00:00.000Z"),
      }),
    ];

    const cell = attendanceGrid(rows, 1, NOW, DELHI).weeks[0]!.find(
      (day) => day.isoDate === "2026-03-03",
    )!;

    // One class, and the correction wins — not two classes with the absence
    // still showing as the "worst" of the day.
    expect(cell.classes).toBe(1);
    expect(cell.status).toBe("present");
  });

  it("marks the rest of the current week as not yet past", () => {
    const grid = attendanceGrid([], 1, NOW, DELHI);
    const past = grid.weeks[0]!.filter((cell) => cell.past).map((cell) => cell.isoDate);

    // Wednesday the 4th counts as past, so a class earlier today is not drawn
    // as pending. Thursday onward is not.
    expect(past).toEqual(["2026-03-02", "2026-03-03", "2026-03-04"]);
  });

  it("ignores a class outside the window instead of stretching the grid", () => {
    const old = mark({
      sessionId: "old",
      status: "absent",
      scheduledAt: new Date("2025-11-04T11:00:00.000Z"),
    });

    const grid = attendanceGrid([old], 2, NOW, DELHI);
    expect(grid.weeks).toHaveLength(2);
    expect(grid.weeks.flat().every((cell) => cell.status === null)).toBe(true);
  });

  it("skips a class with an unreadable scheduledAt", () => {
    const rows = [mark({ sessionId: "bad", status: "present", scheduledAt: new Date("nope") })];
    const grid = attendanceGrid(rows, 1, NOW, DELHI);
    expect(grid.weeks.flat().every((cell) => cell.status === null)).toBe(true);
  });

  it("clamps a nonsensical week count to one whole week", () => {
    // The seven-cells-per-row contract is what the renderer lays out against.
    for (const weeks of [0, -3, 0.4, Number.NaN]) {
      const grid = attendanceGrid([], weeks, NOW, DELHI);
      expect(grid.weeks).toHaveLength(1);
      expect(grid.weeks[0]).toHaveLength(7);
    }
    expect(attendanceGrid([], 2.9, NOW, DELHI).weeks).toHaveLength(2);
  });

  it("stays correct across a DST boundary inside the window", () => {
    /**
     * London, 25 October 2026: the clocks go back, the day is 25 hours long.
     * Any day bucketing done by dividing elapsed milliseconds drifts by an
     * hour from here on and starts putting classes in the previous day.
     */
    const novemberNow = new Date("2026-11-04T12:00:00.000Z");
    const beforeChange = mark({
      sessionId: "before",
      status: "present",
      scheduledAt: new Date("2026-10-24T15:00:00.000Z"), // 16:00 BST, Sat 24th
    });
    const afterChange = mark({
      sessionId: "after",
      status: "absent",
      scheduledAt: new Date("2026-10-26T16:00:00.000Z"), // 16:00 GMT, Mon 26th
    });

    const grid = attendanceGrid([beforeChange, afterChange], 3, novemberNow, "Europe/London");
    const dotted = grid.weeks
      .flat()
      .filter((cell) => cell.status !== null)
      .map((cell) => `${cell.isoDate}:${cell.status}`);

    expect(dotted).toEqual(["2026-10-24:present", "2026-10-26:absent"]);
  });

  it("reports the zone it actually used, after validation", () => {
    expect(attendanceGrid([], 1, NOW, "Mars/Olympus_Mons").zone).not.toBe("Mars/Olympus_Mons");
  });
});

describe("isAttendanceStatus", () => {
  it("accepts the four the schema defines and nothing else", () => {
    for (const status of ["present", "absent", "late", "excused"]) {
      expect(isAttendanceStatus(status)).toBe(true);
    }
    for (const bad of ["Present", "no_show", "", null, undefined, 1, {}]) {
      expect(isAttendanceStatus(bad)).toBe(false);
    }
  });
});
