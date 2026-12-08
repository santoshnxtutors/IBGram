import { describe, expect, it } from "vitest";

import { needsYou, theirTime } from "../t3-rules";

/**
 * §8: one class, two clocks. The tutor's timetable is in the tutor's zone; the
 * line under it is the same instant on the student's clock, asked per instant
 * so a clock change moves it by exactly the hour it should.
 */

const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);

describe("theirTime", () => {
  it("follows the student's clock across a DST change the tutor's zone does not have", () => {
    // Europe/London moved to BST at 01:00 UTC on 29 March 2026. India did not.
    const before = at("2026-03-28T10:00:00Z");
    const after = at("2026-03-30T10:00:00Z");

    expect(theirTime(before, new Date(before.getTime() + HOUR), "Asia/Kolkata", "Europe/London")).toBe(
      "Their time 10:00–11:00 · London",
    );
    expect(theirTime(after, new Date(after.getTime() + HOUR), "Asia/Kolkata", "Europe/London")).toBe(
      "Their time 11:00–12:00 · London",
    );
  });

  it("handles a class that spans the change itself", () => {
    // 00:30–01:30 UTC on 29 March: 00:30 GMT, then 02:30 BST once clocks jump.
    const start = at("2026-03-29T00:30:00Z");
    expect(theirTime(start, new Date(start.getTime() + HOUR), "Asia/Kolkata", "Europe/London")).toBe(
      "Their time 00:30–02:30 · London",
    );
  });

  it("names the day when the student is on a different one", () => {
    // 21:00 in Kolkata is 11:30 the same morning in New York, and 01:30 the
    // next morning in Sydney.
    const start = at("2026-07-10T15:30:00Z");
    const end = new Date(start.getTime() + HOUR);
    expect(theirTime(start, end, "Asia/Kolkata", "Australia/Sydney")).toBe("Their time 01:30–02:30 · Sydney, next day");
    const late = at("2026-07-10T20:00:00Z"); // 01:30 the 11th in Kolkata, 16:00 the 10th in New York
    expect(theirTime(late, new Date(late.getTime() + HOUR), "Asia/Kolkata", "America/New_York")).toBe(
      "Their time 16:00–17:00 · New York, previous day",
    );
  });

  it("says nothing when the clocks read the same, or the student gave no zone", () => {
    const start = at("2026-07-10T15:30:00Z");
    const end = new Date(start.getTime() + HOUR);
    expect(theirTime(start, end, "Asia/Kolkata", "Asia/Calcutta")).toBeNull();
    expect(theirTime(start, end, "Asia/Kolkata", null)).toBeNull();
    expect(theirTime(start, end, "Asia/Kolkata", "Mars/Olympus")).toBeNull();
  });
});

describe("needsYou", () => {
  it("lists only what is waiting, most time-sensitive first, in words", () => {
    expect(needsYou({ registers: 2, notes: 1, homework: 0, demos: 3, verification: null })).toEqual([
      { key: "demos", count: 3, href: "/tutor/work", label: "families waiting for a demo answer" },
      { key: "registers", count: 2, href: "/tutor/attendance", label: "classes to mark attendance for" },
      { key: "notes", count: 1, href: "/tutor/notes", label: "lesson note to write" },
    ]);
  });

  it("is empty when nothing waits, never a row of zeros", () => {
    expect(needsYou({ registers: 0, notes: 0, homework: 0, demos: 0, verification: 0 })).toEqual([]);
  });
});
