/**
 * The month calendar's one promise (studentplan.md §S2): **timezone-correct.**
 *
 * Overseas students are a live segment, not an edge case, and a calendar is
 * the place a zone bug is most believable — a dot on the wrong day looks like
 * a fact. What these pin down is where a class lands, for whom, and that the
 * grid is whole weeks that start where the rest of the page says weeks start.
 */
import { describe, expect, it } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

import { longDate, monthGrid, monthLabel, shiftMonth } from "../month";

const DUBAI = "Asia/Dubai";
const DELHI = "Asia/Kolkata";

/** Only the fields the grid reads; the rest of a class is irrelevant here. */
const at = (id: string, iso: string) => ({ id, scheduledAt: new Date(iso) }) as StudentClass;

const dayOf = (weeks: ReturnType<typeof monthGrid>, isoDate: string) =>
  weeks.flat().find((day) => day.isoDate === isoDate);

describe("monthGrid", () => {
  it("puts one class on two different dates for a Dubai student and a Delhi tutor", () => {
    /**
     * 19:00 UTC on Wednesday 4 March is 23:00 that Wednesday in Dubai and
     * 00:30 on Thursday in Delhi. Both are right, for the person looking —
     * and the UTC date happens to agree with Dubai, which is exactly how a
     * grid bucketed on UTC passes a test run in Dubai and fails in Delhi.
     */
    const classes = [at("c1", "2026-03-04T19:00:00.000Z")];

    expect(dayOf(monthGrid(classes, "2026-03", DUBAI), "2026-03-04")?.classes.map((c) => c.id)).toEqual(["c1"]);
    expect(dayOf(monthGrid(classes, "2026-03", DUBAI), "2026-03-05")?.classes).toEqual([]);

    expect(dayOf(monthGrid(classes, "2026-03", DELHI), "2026-03-04")?.classes).toEqual([]);
    expect(dayOf(monthGrid(classes, "2026-03", DELHI), "2026-03-05")?.classes.map((c) => c.id)).toEqual(["c1"]);
  });

  it("carries a late class on the last of the month into the next one, for the zone that crosses", () => {
    // 22:00 UTC on 31 March is 1 April in Dubai. It belongs to April's grid,
    // shown in March's only as a padding day — never on 31 March.
    const classes = [at("late", "2026-03-31T22:00:00.000Z")];
    const march = monthGrid(classes, "2026-03", DUBAI);

    expect(dayOf(march, "2026-03-31")?.classes).toEqual([]);
    expect(dayOf(march, "2026-04-01")).toMatchObject({ inMonth: false });
    expect(dayOf(march, "2026-04-01")?.classes.map((c) => c.id)).toEqual(["late"]);
  });

  it("lists a day's classes earliest first, whatever order they arrived in", () => {
    const classes = [at("pm", "2026-03-04T12:00:00.000Z"), at("am", "2026-03-04T05:00:00.000Z")];

    expect(dayOf(monthGrid(classes, "2026-03", DUBAI), "2026-03-04")?.classes.map((c) => c.id)).toEqual([
      "am",
      "pm",
    ]);
  });

  it("is whole Monday-first weeks that cover the month and nothing beyond its last week", () => {
    /**
     * 1 March 2026 is a Sunday, so the first row starts on Monday 23 February
     * — the same Monday the attendance grid on this page would start that
     * week on. 31 March is a Tuesday, so the last row ends on Sunday 5 April.
     */
    const weeks = monthGrid([], "2026-03", DUBAI);

    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]![0]!.isoDate).toBe("2026-02-23");
    expect(weeks.at(-1)!.at(-1)!.isoDate).toBe("2026-04-05");
    expect(weeks.flat().filter((day) => day.inMonth)).toHaveLength(31);
  });
});

describe("shiftMonth and the labels", () => {
  it("crosses a year in both directions", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("names a calendar date without moving it a day", () => {
    // Formatted in UTC on purpose: read in a zone west of UTC, midnight on the
    // 1st is still the previous evening, and March would be labelled February.
    expect(monthLabel("2026-03")).toBe("March 2026");
    expect(longDate("2026-03-05")).toBe("Thursday 5 March");
  });
});
