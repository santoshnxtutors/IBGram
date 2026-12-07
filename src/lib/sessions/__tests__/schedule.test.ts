import { describe, expect, it } from "vitest";

import { endOf, type SessionWindow } from "../conflicts";
import { planEndsAt, planPackageSessions, stillFree } from "../schedule";
import { inZone } from "../timezone";

/**
 * A paid package auto-generates conflict-free sessions.
 *
 * The plan's first "Done when" for Phase 8, word for word. The load-bearing
 * part is "conflict-free": it is easy to generate twelve dates and much harder
 * to generate twelve that do not collide with the tutor's existing calendar —
 * or, the mistake that is easier to make, with EACH OTHER.
 */

const TUTOR = "tutor-1";
const STUDENT = "student-1";

/** Tuesday and Thursday, 16:00-18:00, Delhi. */
const SLOTS = [
  { dayOfWeek: 2, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata" },
  { dayOfWeek: 4, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata" },
];

/** Sunday 1 March 2026. */
const FROM = new Date("2026-03-01T06:00:00.000Z");

function plan(count: number, extra: Partial<Parameters<typeof planPackageSessions>[0]> = {}) {
  return planPackageSessions({
    count,
    tutorId: TUTOR,
    studentId: STUDENT,
    slots: SLOTS,
    existing: [],
    from: FROM,
    tutorTimezone: "Asia/Kolkata",
    studentTimezone: "Asia/Dubai",
    ...extra,
  });
}

describe("generating a package's schedule", () => {
  it("places every session a package paid for", () => {
    const result = plan(12);

    expect(result.sessions).toHaveLength(12);
    expect(result.unplaced).toBe(0);
    expect(result.note).toBeNull();
  });

  it("puts them on the tutor's declared weekdays, in the tutor's zone", () => {
    const result = plan(4);

    for (const session of result.sessions) {
      const local = inZone(session.scheduledAt, "Asia/Kolkata");
      const [y, m, d] = local.date.split("-").map(Number);
      const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();

      expect([2, 4], `${local.label} is not a Tuesday or Thursday in Delhi`).toContain(weekday);
      expect(local.time).toBe("16:00");
    }
  });

  it("generates sessions that do not collide with EACH OTHER", () => {
    /**
     * The mistake this catches: checking each candidate against the EXISTING
     * calendar only. Every one of the twelve is then individually free, and
     * all twelve land in the same Tuesday slot on top of one another.
     */
    const result = plan(12);
    const starts = result.sessions.map((s) => s.scheduledAt.getTime());

    expect(new Set(starts).size, "two sessions were scheduled at the same instant").toBe(12);

    const sorted = [...result.sessions].sort(
      (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
    );
    for (let i = 1; i < sorted.length; i += 1) {
      const previousEnd = endOf({
        id: "p",
        scheduledAt: sorted[i - 1]!.scheduledAt,
        durationMinutes: sorted[i - 1]!.durationMinutes,
      });
      expect(sorted[i]!.scheduledAt.getTime()).toBeGreaterThanOrEqual(previousEnd.getTime());
    }
  });

  it("works around the tutor's existing calendar", () => {
    // Tuesday 3 March at 16:00 IST is already taken by another student.
    const existing: SessionWindow[] = [
      {
        id: "existing-1",
        scheduledAt: new Date("2026-03-03T10:30:00.000Z"),
        durationMinutes: 60,
        tutorId: TUTOR,
        studentId: "another-student",
        status: "scheduled",
      },
    ];

    const result = plan(2, { existing });

    expect(result.sessions).toHaveLength(2);
    for (const session of result.sessions) {
      expect(
        session.scheduledAt.getTime(),
        "a session was scheduled on top of an existing class",
      ).not.toBe(existing[0]!.scheduledAt.getTime());
    }
  });

  it("ignores a cancelled class when looking for room", () => {
    const existing: SessionWindow[] = [
      {
        id: "cancelled-1",
        scheduledAt: new Date("2026-03-03T10:30:00.000Z"),
        durationMinutes: 60,
        tutorId: TUTOR,
        studentId: "another-student",
        status: "cancelled",
      },
    ];

    const result = plan(1, { existing });

    // The cancelled class released its slot, so the first Tuesday is usable.
    expect(result.sessions[0]!.scheduledAt.toISOString()).toBe("2026-03-03T10:30:00.000Z");
  });

  it("never schedules in the past, or on the day of purchase", () => {
    const result = plan(3);
    for (const session of result.sessions) {
      expect(session.scheduledAt.getTime()).toBeGreaterThan(FROM.getTime());
    }
  });
});

describe("showing the plan to both parties", () => {
  it("renders each session in the tutor's AND the student's local time", () => {
    const result = plan(1);
    const session = result.sessions[0]!;

    // 16:00 in Delhi is 14:30 in Dubai — same instant, different clocks.
    expect(session.tutorLocal).toMatch(/16:00/);
    expect(session.studentLocal).toMatch(/14:30/);
  });

  it("reports when the package runs until", () => {
    const result = plan(4);
    const ends = planEndsAt(result);

    expect(ends).not.toBeNull();
    expect(ends!.getTime()).toBeGreaterThan(result.sessions[0]!.scheduledAt.getTime());
  });
});

describe("when it cannot place everything", () => {
  it("says how many it could not place, rather than quietly returning fewer", () => {
    /**
     * "You asked for 12 and I found 9" is actionable. Silently scheduling 9 is
     * discovered weeks later, by a family asking where their last three
     * lessons went.
     */
    const result = plan(500);

    expect(result.sessions.length).toBeLessThan(500);
    expect(result.unplaced).toBe(500 - result.sessions.length);
    expect(result.note).toMatch(/could be placed/i);
  });

  it("refuses outright when the tutor has no availability", () => {
    const result = plan(4, { slots: [] });

    expect(result.sessions).toEqual([]);
    expect(result.unplaced).toBe(4);
    expect(result.note).toMatch(/no availability/i);
  });

  it("ignores inactive slots", () => {
    const result = plan(2, {
      slots: SLOTS.map((slot) => ({ ...slot, isActive: false })),
    });

    expect(result.sessions).toEqual([]);
    expect(result.note).toMatch(/no availability/i);
  });

  it("handles a package with no sessions without pretending to work", () => {
    expect(plan(0).note).toMatch(/no sessions/i);
    expect(plan(-3).sessions).toEqual([]);
  });

  it("respects a slot that has stopped applying", () => {
    const result = plan(2, {
      slots: SLOTS.map((slot) => ({ ...slot, effectiveTo: new Date("2026-02-01T00:00:00.000Z") })),
    });

    expect(result.sessions).toEqual([]);
  });
});

describe("re-checking before the save", () => {
  it("passes when nothing has changed", () => {
    const result = plan(3);
    expect(stillFree(result.sessions, TUTOR, STUDENT, []).ok).toBe(true);
  });

  it("catches a tutor booked by somebody else between preview and confirm", () => {
    /**
     * A preview that was correct when it was drawn is not a promise that it is
     * correct when it is pressed. Without this re-check, two operators
     * scheduling two packages at once double-book the tutor and neither sees
     * a problem.
     */
    const result = plan(3);
    const sniped: SessionWindow[] = [
      {
        id: "sniped",
        scheduledAt: result.sessions[1]!.scheduledAt,
        durationMinutes: 60,
        tutorId: TUTOR,
        studentId: "someone-else",
        status: "scheduled",
      },
    ];

    const check = stillFree(result.sessions, TUTOR, STUDENT, sniped);

    expect(check.ok).toBe(false);
    expect(check.clashes).toHaveLength(1);
    expect(check.clashes[0]!.scheduledAt.getTime()).toBe(result.sessions[1]!.scheduledAt.getTime());
  });

  it("does not report a proposal as clashing with its own siblings", () => {
    // The proposals are mutually compatible by construction; re-checking them
    // against each other must not invent a conflict.
    const result = plan(6);
    expect(stillFree(result.sessions, TUTOR, STUDENT, []).clashes).toEqual([]);
  });
});
