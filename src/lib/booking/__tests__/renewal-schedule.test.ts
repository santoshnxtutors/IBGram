import { describe, expect, it } from "vitest";

import type { SessionWindow } from "@/lib/sessions/conflicts";
import type { GridSlot } from "@/lib/tutor/availability";

import { agreedWeeklySlots, renewalSchedule, type TaughtClass } from "../renewal-schedule";

/**
 * Renewing a package puts its classes on the timetable — but only in times the
 * family and the tutor already keep (§S5: "buying a package immediately creates
 * its sessions on the timetable").
 *
 * The failure that matters is not a missing class, it is an INVENTED one: a
 * class the family never agreed to, created on their calendar, that they are
 * then marked absent from. So most of these cases are about what does NOT
 * become a slot — a make-up lesson, a cancelled week, an arrangement that
 * stopped — and about the tutor's availability today overruling a habit from
 * last month.
 *
 * Dates are in March 2026. The 15th is a Sunday; Tuesdays are the 3rd, 10th,
 * 17th and so on. 16:00 in Delhi is 10:30 UTC.
 */

const IST = "Asia/Kolkata";
const NOW = new Date("2026-03-15T09:30:00Z");

const at = (iso: string) => new Date(iso);
const taught = (iso: string, over: Partial<TaughtClass> = {}): TaughtClass => ({
  scheduledAt: at(iso),
  durationMinutes: 60,
  status: "completed",
  ...over,
});

/** Four Tuesdays at 16:00 IST — a family on a weekly lesson. */
const WEEKLY_TUESDAY = [
  taught("2026-02-17T10:30:00Z"),
  taught("2026-02-24T10:30:00Z"),
  taught("2026-03-03T10:30:00Z"),
  taught("2026-03-10T10:30:00Z"),
];

const TUESDAY_SLOT = {
  dayOfWeek: 2,
  startTime: "16:00",
  endTime: "17:00",
  timezone: IST,
  durationMinutes: 60,
};

/** The tutor's declared hours: Tuesday 15:00-19:00 in Delhi. */
const GRID: GridSlot[] = [{ dayOfWeek: 2, startTime: "15:00", endTime: "19:00", timezone: IST, isActive: true }];

describe("agreedWeeklySlots — what counts as an arrangement", () => {
  it("finds the weekly time a family has been taught in", () => {
    expect(agreedWeeklySlots(WEEKLY_TUESDAY, IST, NOW)).toEqual([TUESDAY_SLOT]);
  });

  it("keeps both slots of a twice-weekly family, in week order", () => {
    const thursdays = ["2026-02-26T12:00:00Z", "2026-03-05T12:00:00Z", "2026-03-12T12:00:00Z"].map((iso) =>
      taught(iso, { durationMinutes: 90 }),
    );
    const slots = agreedWeeklySlots([...thursdays, ...WEEKLY_TUESDAY], IST, NOW);

    expect(slots.map((slot) => `${slot.dayOfWeek} ${slot.startTime}-${slot.endTime}`)).toEqual([
      "2 16:00-17:00",
      "4 17:30-19:00",
    ]);
  });

  it("does not turn a one-off make-up lesson into a weekly class", () => {
    // Once on a Saturday morning is a favour, not a slot. Repeating it twelve
    // times is twelve classes nobody agreed to.
    const slots = agreedWeeklySlots([...WEEKLY_TUESDAY, taught("2026-03-07T04:30:00Z")], IST, NOW);
    expect(slots).toEqual([TUESDAY_SLOT]);
  });

  it("does not count cancelled or moved classes as times the family keeps", () => {
    const wednesdays = ["2026-03-04T12:30:00Z", "2026-03-11T12:30:00Z"];
    const slots = agreedWeeklySlots(
      [
        ...WEEKLY_TUESDAY,
        taught(wednesdays[0]!, { status: "cancelled" }),
        taught(wednesdays[1]!, { status: "rescheduled" }),
      ],
      IST,
      NOW,
    );
    expect(slots).toEqual([TUESDAY_SLOT]);
  });

  it("counts a class already on the calendar ahead, because a scheduled class is an agreed one", () => {
    const ahead = [taught("2026-03-17T10:30:00Z", { status: "scheduled" }), taught("2026-03-10T10:30:00Z")];
    expect(agreedWeeklySlots(ahead, IST, NOW)).toEqual([TUESDAY_SLOT]);
  });

  it("forgets an arrangement that stopped more than four weeks ago", () => {
    const january = [taught("2026-01-06T10:30:00Z"), taught("2026-01-13T10:30:00Z")];
    expect(agreedWeeklySlots(january, IST, NOW)).toEqual([]);
  });

  it("reads only the last four weeks of teaching, so a moved lesson does not double the week", () => {
    // Mondays in late January, then Thursdays since mid-February. Reading the
    // whole history would book both, and the family would be charged for one
    // lesson a week and timetabled for two.
    const history = [
      taught("2026-01-26T10:30:00Z"),
      taught("2026-02-02T10:30:00Z"),
      taught("2026-02-19T10:30:00Z"),
      taught("2026-02-26T10:30:00Z"),
      taught("2026-03-05T10:30:00Z"),
      taught("2026-03-12T10:30:00Z"),
    ];
    expect(agreedWeeklySlots(history, IST, NOW).map((slot) => slot.dayOfWeek)).toEqual([4]);
  });

  it("reads the weekday on the tutor's clock, not on UTC's", () => {
    // 20:00 UTC on a Tuesday is 01:30 on Wednesday in Delhi. The tutor's grid
    // says Wednesday, so the slot has to say Wednesday too, or a late Gulf
    // class would be booked a day early.
    const late = [taught("2026-03-03T20:00:00Z"), taught("2026-03-10T20:00:00Z")];
    expect(agreedWeeklySlots(late, IST, NOW)).toEqual([
      { dayOfWeek: 3, startTime: "01:30", endTime: "02:30", timezone: IST, durationMinutes: 60 },
    ]);
  });

  it("yields no slot for a class that runs past local midnight, which could never be placed again", () => {
    const pastMidnight = [taught("2026-03-03T18:00:00Z"), taught("2026-03-10T18:00:00Z")]; // 23:30 IST
    expect(agreedWeeklySlots(pastMidnight, IST, NOW)).toEqual([]);
  });

  it("has nothing to say about a package that was never taught", () => {
    expect(agreedWeeklySlots([], IST, NOW)).toEqual([]);
  });
});

describe("renewalSchedule — the classes the renewal creates", () => {
  const base = {
    count: 4,
    tutorId: "tut_1",
    studentId: "stu_1",
    agreed: [TUESDAY_SLOT],
    grid: GRID,
    existing: [] as SessionWindow[],
    from: NOW,
    zone: IST,
  };

  const instants = (plan: ReturnType<typeof renewalSchedule>) =>
    plan.sessions.map((session) => session.scheduledAt.toISOString());

  it("books the renewal into the agreed weekly time, and only there", () => {
    const plan = renewalSchedule(base);

    expect(instants(plan)).toEqual([
      "2026-03-17T10:30:00.000Z",
      "2026-03-24T10:30:00.000Z",
      "2026-03-31T10:30:00.000Z",
      "2026-04-07T10:30:00.000Z",
    ]);
    expect(plan.sessions.every((session) => session.durationMinutes === 60)).toBe(true);
    expect(plan.unplaced).toBe(0);
  });

  it("continues after the classes the old package still has on the calendar", () => {
    // The old package's last class is next Tuesday. The renewal starts the
    // Tuesday after, rather than double-booking the family into the same hour.
    const plan = renewalSchedule({
      ...base,
      existing: [
        { id: "old", scheduledAt: at("2026-03-17T10:30:00Z"), durationMinutes: 60, tutorId: "tut_1", studentId: "stu_1", status: "scheduled" },
      ],
    });
    expect(instants(plan)[0]).toBe("2026-03-24T10:30:00.000Z");
    expect(plan.unplaced).toBe(0);
  });

  it("steps over a week the tutor is already teaching someone else", () => {
    const plan = renewalSchedule({
      ...base,
      count: 1,
      existing: [
        { id: "other", scheduledAt: at("2026-03-17T10:00:00Z"), durationMinutes: 60, tutorId: "tut_1", studentId: "stu_9", status: "scheduled" },
      ],
    });
    expect(instants(plan)).toEqual(["2026-03-24T10:30:00.000Z"]);
  });

  it("creates nothing when nothing is agreed, and says every session is still to place", () => {
    // A first purchase has no history, so this is the honest answer for it:
    // no invented timetable, and the count of what the tutor must arrange.
    const plan = renewalSchedule({ ...base, agreed: [] });
    expect(plan.sessions).toEqual([]);
    expect(plan.unplaced).toBe(4);
  });

  it("lets the tutor's hours today overrule last month's habit", () => {
    // The tutor has since moved Tuesdays to the morning. The family's old
    // 16:00 is no longer offered, so it is not booked.
    const plan = renewalSchedule({
      ...base,
      grid: [{ dayOfWeek: 2, startTime: "09:00", endTime: "12:00", timezone: IST, isActive: true }],
    });
    expect(plan.sessions).toEqual([]);
    expect(plan.unplaced).toBe(4);
  });

  it("books nothing for a tutor with no declared hours, because unknown is not open", () => {
    expect(renewalSchedule({ ...base, grid: [] }).sessions).toEqual([]);
  });

  it("leaves a day the tutor has closed unbooked, and counts it as still to place", () => {
    const plan = renewalSchedule({
      ...base,
      exceptions: [{ id: "exc_1", date: "2026-03-24", kind: "closed", timezone: IST, note: "School trip" }],
    });
    expect(instants(plan)).not.toContain("2026-03-24T10:30:00.000Z");
    expect(plan.sessions).toHaveLength(3);
    expect(plan.unplaced).toBe(1);
  });

  it("places nothing for a package with nothing left to place", () => {
    expect(renewalSchedule({ ...base, count: 0 })).toEqual({ sessions: [], unplaced: 0 });
  });
});
