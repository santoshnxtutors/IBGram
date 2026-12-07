import { describe, expect, it } from "vitest";

import { lateStartNote, lateStartsFor } from "../late-start";

const payout = {
  tutorId: "t1",
  periodStart: new Date("2026-11-01T00:00:00Z"),
  periodEnd: new Date("2026-11-30T23:59:59Z"),
};

describe("late starts against a payout", () => {
  it("flags only this tutor's late classes inside the period", () => {
    const late = lateStartsFor(payout, [
      { tutorId: "t1", scheduledAt: new Date("2026-11-10T10:00:00Z"), lateStartMinutes: 7 },
      { tutorId: "t1", scheduledAt: new Date("2026-12-02T10:00:00Z"), lateStartMinutes: 9 },
      { tutorId: "t2", scheduledAt: new Date("2026-11-10T10:00:00Z"), lateStartMinutes: 30 },
      { tutorId: "t1", scheduledAt: new Date("2026-11-11T10:00:00Z"), lateStartMinutes: 0 },
    ]);
    expect(late).toHaveLength(1);
    expect(lateStartNote(late)).toBe(" · REVIEW: 1 late start (7 min total)");
  });

  it("adds nothing when there is nothing to review", () => {
    expect(lateStartNote([])).toBe("");
  });
});
