import { describe, expect, it } from "vitest";

import { endOf, findConflicts, holdsItsSlot, overlaps, slotCovers, type SessionWindow } from "../conflicts";
import { inZone } from "../timezone";

/**
 * Overlapping slots rejected; back-to-back allowed; buffer respected.
 *
 * The plan names those three in that order, and the middle one is the trap. It
 * is tempting to treat any shared boundary as a clash — but a tutor teaching
 * 16:00-17:00 and then 17:00-18:00 is an ordinary day, and a calendar that
 * refuses it is a calendar nobody can use.
 *
 * So the comparison is half-open, `[start, end)`, and these tests pin that
 * boundary from both sides.
 */

const TUTOR = "tutor-1";
const STUDENT = "student-1";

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
    tutorId: TUTOR,
    studentId: STUDENT,
    status: "scheduled",
    ...extra,
  };
}

describe("overlap, at the boundary", () => {
  it("rejects two classes that overlap", () => {
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T10:30:00.000Z");

    expect(overlaps(a, b)).toBe(true);
    expect(findConflicts(a, [b])).toHaveLength(1);
  });

  it("ALLOWS back-to-back classes", () => {
    // 10:00-11:00 then 11:00-12:00. The commonest shape of a teaching day.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T11:00:00.000Z");

    expect(overlaps(a, b)).toBe(false);
    expect(findConflicts(a, [b])).toEqual([]);
  });

  it("rejects a one-minute overlap", () => {
    // The other side of the same boundary: 10:59 is still inside 10:00-11:00.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T10:59:00.000Z");

    expect(overlaps(a, b)).toBe(true);
  });

  it("rejects a class fully contained in another", () => {
    const long = session("long", "2026-03-04T10:00:00.000Z", 180);
    const short = session("short", "2026-03-04T11:00:00.000Z", 30);

    expect(overlaps(long, short)).toBe(true);
    expect(overlaps(short, long)).toBe(true);
  });

  it("is symmetric", () => {
    // A clashing with B and B not clashing with A would make the result depend
    // on which row happened to be saved first.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T10:30:00.000Z");

    expect(overlaps(a, b)).toBe(overlaps(b, a));
  });
});

describe("the buffer", () => {
  it("turns back-to-back into a conflict when one is set", () => {
    // Correct for in-person teaching across a city, wrong for online — which
    // is why it is a parameter and not a constant.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T11:00:00.000Z");

    expect(overlaps(a, b, 0)).toBe(false);
    expect(overlaps(a, b, 15)).toBe(true);
    expect(findConflicts(a, [b], { bufferMinutes: 15 })).toHaveLength(1);
  });

  it("respects the exact buffer boundary", () => {
    // 10:00-11:00, then a class at 11:15 with a 15-minute buffer. The gap is
    // exactly the buffer, so it is allowed.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T11:15:00.000Z");

    expect(overlaps(a, b, 15)).toBe(false);
    expect(overlaps(a, b, 16)).toBe(true);
  });

  it("ignores a negative buffer rather than shrinking the window", () => {
    // A negative buffer would make two overlapping classes report as free.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const b = session("b", "2026-03-04T10:30:00.000Z");

    expect(overlaps(a, b, -60)).toBe(true);
  });
});

describe("who is actually double-booked", () => {
  it("reports a tutor clash", () => {
    const a = session("a", "2026-03-04T10:00:00.000Z", 60, { studentId: "other-student" });
    const b = session("b", "2026-03-04T10:30:00.000Z");

    const found = findConflicts(a, [b]);
    expect(found).toHaveLength(1);
    expect(found[0]!.who).toBe("tutor");
  });

  it("reports a student clash with a different tutor", () => {
    // A student cannot be in two classes at once either, even with two tutors.
    const a = session("a", "2026-03-04T10:00:00.000Z", 60, { tutorId: "other-tutor" });
    const b = session("b", "2026-03-04T10:30:00.000Z");

    const found = findConflicts(a, [b]);
    expect(found).toHaveLength(1);
    expect(found[0]!.who).toBe("student");
  });

  it("ignores an overlap between two unrelated people", () => {
    // Two different tutors teaching two different students at the same time is
    // just a busy Tuesday.
    const a = session("a", "2026-03-04T10:00:00.000Z", 60, {
      tutorId: "tutor-a",
      studentId: "student-a",
    });
    const b = session("b", "2026-03-04T10:30:00.000Z", 60, {
      tutorId: "tutor-b",
      studentId: "student-b",
    });

    expect(findConflicts(a, [b])).toEqual([]);
  });
});

describe("what still holds a slot", () => {
  it("ignores a cancelled class", () => {
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const cancelled = session("b", "2026-03-04T10:30:00.000Z", 60, { status: "cancelled" });

    expect(holdsItsSlot(cancelled)).toBe(false);
    expect(findConflicts(a, [cancelled])).toEqual([]);
  });

  it("still blocks on a completed class", () => {
    // A completed class occupied that time. Letting a new one be booked over
    // it would corrupt the history, not just the calendar.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const done = session("b", "2026-03-04T10:30:00.000Z", 60, { status: "completed" });

    expect(findConflicts(a, [done])).toHaveLength(1);
  });

  it("treats an unknown status as blocking", () => {
    // Double-booking a tutor is worse than refusing a booking somebody can
    // retry, so an unrecognised status defaults to occupying the slot.
    const a = session("a", "2026-03-04T10:00:00.000Z");
    const odd = session("b", "2026-03-04T10:30:00.000Z", 60, { status: "pencilled-in" });

    expect(holdsItsSlot(odd)).toBe(true);
    expect(findConflicts(a, [odd])).toHaveLength(1);
  });

  it("never conflicts with itself", () => {
    // Without the id check, saving a session with its time unchanged would
    // always report a clash with the row being saved.
    const a = session("a", "2026-03-04T10:00:00.000Z");

    expect(findConflicts(a, [a])).toEqual([]);
  });

  it("reports every clash, not just the first", () => {
    // A tutor rescheduling a week needs to see them all at once.
    const a = session("a", "2026-03-04T10:00:00.000Z", 180);
    const clashes = [
      session("b", "2026-03-04T10:30:00.000Z"),
      session("c", "2026-03-04T11:30:00.000Z"),
      session("d", "2026-03-04T12:30:00.000Z"),
    ];

    expect(findConflicts(a, clashes)).toHaveLength(3);
  });

  it("refuses to evaluate a session with no duration", () => {
    const broken = session("a", "2026-03-04T10:00:00.000Z", 0);
    expect(findConflicts(broken, [session("b", "2026-03-04T10:00:00.000Z")])).toEqual([]);
  });
});

describe("endOf", () => {
  it("adds the duration to the start", () => {
    expect(endOf(session("a", "2026-03-04T10:00:00.000Z", 90)).toISOString()).toBe(
      "2026-03-04T11:30:00.000Z",
    );
  });
});

describe("a weekly slot covers a session, in the slot's own zone", () => {
  const localise = (instant: Date, zone: string | null | undefined) => inZone(instant, zone);

  it("covers a class inside a Delhi tutor's Wednesday slot", () => {
    // 2026-03-04 is a Wednesday. 11:00 UTC is 16:30 in Delhi.
    const slot = { dayOfWeek: 3, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata" };
    expect(slotCovers(slot, session("a", "2026-03-04T11:00:00.000Z"), localise)).toBe(true);
  });

  it("does NOT cover a class that is the next day in the tutor's zone", () => {
    /**
     * The case that makes this function necessary.
     *
     * 20:30 UTC on Wednesday is 02:00 on THURSDAY in Delhi. Comparing UTC
     * weekdays would see "Wednesday" and wave it through, putting a class
     * outside the tutor's declared availability and inside their night.
     */
    const slot = { dayOfWeek: 3, startTime: "16:00", endTime: "23:59", timezone: "Asia/Kolkata" };
    const lateClass = session("a", "2026-03-04T20:30:00.000Z");

    expect(lateClass.scheduledAt.getUTCDay()).toBe(3); // Wednesday in UTC
    expect(slotCovers(slot, lateClass, localise)).toBe(false);
  });

  it("rejects a class that starts inside the slot but runs past its end", () => {
    const slot = { dayOfWeek: 3, startTime: "16:00", endTime: "17:00", timezone: "Asia/Kolkata" };
    expect(slotCovers(slot, session("a", "2026-03-04T11:00:00.000Z", 90), localise)).toBe(false);
  });

  it("respects an inactive slot", () => {
    const slot = {
      dayOfWeek: 3,
      startTime: "16:00",
      endTime: "18:00",
      timezone: "Asia/Kolkata",
      isActive: false,
    };
    expect(slotCovers(slot, session("a", "2026-03-04T11:00:00.000Z"), localise)).toBe(false);
  });

  it("respects effectiveFrom and effectiveTo", () => {
    const base = { dayOfWeek: 3, startTime: "16:00", endTime: "18:00", timezone: "Asia/Kolkata" };
    const target = session("a", "2026-03-04T11:00:00.000Z");

    expect(
      slotCovers({ ...base, effectiveFrom: new Date("2026-04-01T00:00:00.000Z") }, target, localise),
    ).toBe(false);
    expect(
      slotCovers({ ...base, effectiveTo: new Date("2026-01-01T00:00:00.000Z") }, target, localise),
    ).toBe(false);
    expect(
      slotCovers(
        {
          ...base,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          effectiveTo: new Date("2026-12-31T00:00:00.000Z"),
        },
        target,
        localise,
      ),
    ).toBe(true);
  });

  it("refuses a malformed slot rather than guessing", () => {
    const target = session("a", "2026-03-04T11:00:00.000Z");
    expect(slotCovers({ dayOfWeek: 3, startTime: "nope", endTime: "18:00" }, target, localise)).toBe(false);
    // End before start is not a window, it is a typo.
    expect(slotCovers({ dayOfWeek: 3, startTime: "18:00", endTime: "16:00" }, target, localise)).toBe(false);
  });
});
