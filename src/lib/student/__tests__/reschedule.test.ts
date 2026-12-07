import { describe, expect, it } from "vitest";

import { freeSlots } from "../reschedule";

/**
 * Self-serve reschedule offers only times `checkBooking` would accept: inside
 * the tutor's hours, clear of their other classes and the family's, never the
 * class's own current slot counted as a clash, and never in the next two hours.
 */

// Monday 2 March 2026, 09:00 in Kolkata (03:30 UTC).
const NOW = new Date("2026-03-02T03:30:00.000Z");
const hours = {
  tutorId: "tutor-1",
  timezone: "Asia/Kolkata",
  // Mondays 16:00–18:00 Kolkata = 10:30–12:30 UTC.
  grid: [{ dayOfWeek: 1, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata", isActive: true }],
};
const klass = { id: "class-1", durationMinutes: 60, tutorId: "tutor-1", studentId: "student-1" };

describe("freeSlots", () => {
  it("offers the half-hour starts inside the tutor's hours over the fortnight", () => {
    const slots = freeSlots({ hours, booked: [], klass, now: NOW }).map((d) => d.toISOString());
    expect(slots.slice(0, 3)).toEqual([
      "2026-03-02T10:30:00.000Z",
      "2026-03-02T11:00:00.000Z",
      "2026-03-02T11:30:00.000Z",
    ]);
    // 2 and 9 March, three starts each; 16 March 16:00 is past the 14-day horizon.
    expect(slots).toHaveLength(6);
  });

  it("leaves out anything clashing with the tutor's other classes, but not the class being moved", () => {
    const booked = [
      // Another student's class with this tutor, 16:00–17:00 Kolkata on 2 March.
      { id: "other", scheduledAt: new Date("2026-03-02T10:30:00.000Z"), durationMinutes: 60, tutorId: "tutor-1", studentId: "x" },
      // The class being moved, sitting on 9 March 16:00.
      { id: "class-1", scheduledAt: new Date("2026-03-09T10:30:00.000Z"), durationMinutes: 60, tutorId: "tutor-1", studentId: "student-1" },
    ];
    const slots = freeSlots({ hours, booked, klass, now: NOW }).map((d) => d.toISOString());
    expect(slots).not.toContain("2026-03-02T10:30:00.000Z");
    expect(slots).not.toContain("2026-03-02T11:00:00.000Z");
    expect(slots).toContain("2026-03-02T11:30:00.000Z");
    expect(slots).toContain("2026-03-09T10:30:00.000Z");
  });

  it("offers nothing within two hours of now", () => {
    const late = new Date("2026-03-02T09:15:00.000Z"); // 14:45 Kolkata
    const slots = freeSlots({ hours, booked: [], klass, now: late }).map((d) => d.toISOString());
    expect(slots).not.toContain("2026-03-02T10:30:00.000Z");
    expect(slots[0]).toBe("2026-03-02T11:30:00.000Z");
  });

  it("is empty for a tutor with no hours", () => {
    expect(freeSlots({ hours: { ...hours, grid: [] }, booked: [], klass, now: NOW })).toEqual([]);
  });
});
