import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { calendarDays, istDayKey, istTime } from "../calendar";
import { dueReminders, reminderStamps, type ReminderBooking } from "../reminders";

/**
 * The reminder rule, and the day boundary.
 *
 * Both are pure, and both have exactly one failure mode that matters:
 *
 *   1. **A second run must not remind again.** A cron gets retried, gets
 *      double-fired during a deploy, and gets curled by hand. If the rule
 *      answered "due" off the clock alone, the student would be messaged once
 *      per sweep for twenty-three hours.
 *   2. **A class at 00:30 IST belongs to that morning.** Bucketing on the
 *      server's local date puts every late-evening class into tomorrow on a
 *      UTC box, which is what production is.
 *
 * Every expected value below is worked out by hand from a fixed `now`. Nothing
 * here recomputes the implementation.
 */

// Tue 11 Nov 2026, 09:00 UTC = 14:30 IST.
const NOW = new Date("2026-11-11T09:00:00.000Z");

function booking(overrides: Partial<ReminderBooking> & { id: string; scheduledAt: Date }): ReminderBooking {
  return {
    status: "confirmed",
    reminder24SentAt: null,
    reminder1SentAt: null,
    ...overrides,
  };
}

describe("dueReminders", () => {
  it("returns the 24h reminder for a class just inside the window", () => {
    // 23h 30m away: inside 24h, outside 1h.
    const rows = [booking({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];
    expect(dueReminders(rows, NOW)).toEqual([{ booking: rows[0], kind: "24h" }]);
  });

  it("returns nothing for a class further out than 24 hours", () => {
    // 24h 1m away.
    const rows = [booking({ id: "b1", scheduledAt: new Date("2026-11-12T09:01:00.000Z") })];
    expect(dueReminders(rows, NOW)).toEqual([]);
  });

  it("returns the 1h reminder, not the 24h one, inside the last hour", () => {
    // 30 minutes away, neither stamp set — both windows are technically open.
    const rows = [booking({ id: "b1", scheduledAt: new Date("2026-11-11T09:30:00.000Z") })];
    expect(dueReminders(rows, NOW)).toEqual([{ booking: rows[0], kind: "1h" }]);
  });

  it("does not fall back to the 24h reminder once the 1h one has gone", () => {
    const rows = [
      booking({
        id: "b1",
        scheduledAt: new Date("2026-11-11T09:30:00.000Z"),
        reminder1SentAt: new Date("2026-11-11T08:55:00.000Z"),
      }),
    ];
    // The 24h column is still null, and must stay that way — "your demo is
    // tomorrow" thirty minutes before the class is the bug this prevents.
    expect(dueReminders(rows, NOW)).toEqual([]);
  });

  it("is idempotent: a stamped booking is never due again", () => {
    const rows = [
      booking({
        id: "b1",
        scheduledAt: new Date("2026-11-12T08:30:00.000Z"),
        reminder24SentAt: new Date("2026-11-11T08:00:00.000Z"),
      }),
    ];
    expect(dueReminders(rows, NOW)).toEqual([]);
  });

  it("ignores a class that has already started", () => {
    const rows = [
      booking({ id: "past", scheduledAt: new Date("2026-11-11T08:59:00.000Z") }),
      booking({ id: "now", scheduledAt: NOW }),
    ];
    expect(dueReminders(rows, NOW)).toEqual([]);
  });

  it.each(["cancelled", "no_show", "rescheduled", "completed"])(
    "sends nothing for a %s class",
    (status) => {
      const rows = [booking({ id: "b1", status, scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];
      expect(dueReminders(rows, NOW)).toEqual([]);
    },
  );

  it("sends for a class still only requested, not just confirmed ones", () => {
    const rows = [
      booking({ id: "b1", status: "requested", scheduledAt: new Date("2026-11-12T08:30:00.000Z") }),
    ];
    expect(dueReminders(rows, NOW)).toHaveLength(1);
  });

  it("returns at most one reminder per booking across a mixed set", () => {
    const rows = [
      booking({ id: "soon", scheduledAt: new Date("2026-11-11T09:40:00.000Z") }),
      booking({ id: "tomorrow", scheduledAt: new Date("2026-11-12T07:00:00.000Z") }),
      booking({ id: "far", scheduledAt: new Date("2026-11-20T07:00:00.000Z") }),
      booking({ id: "done", status: "cancelled", scheduledAt: new Date("2026-11-12T07:00:00.000Z") }),
    ];
    expect(dueReminders(rows, NOW).map((entry) => [entry.booking.id, entry.kind])).toEqual([
      ["soon", "1h"],
      ["tomorrow", "24h"],
    ]);
  });
});

describe("reminderStamps", () => {
  it("closes the 24h column when the 1h reminder goes", () => {
    expect(reminderStamps("1h")).toEqual(["reminder1SentAt", "reminder24SentAt"]);
  });

  it("leaves the 1h column alone when the 24h reminder goes", () => {
    expect(reminderStamps("24h")).toEqual(["reminder24SentAt"]);
  });
});

describe("istDayKey", () => {
  it("keeps a late-evening IST class on its own IST day", () => {
    // 19:00 UTC on the 11th is 00:30 IST on the 12th.
    expect(istDayKey(new Date("2026-11-11T19:00:00.000Z"))).toBe("2026-11-12");
  });

  it("keeps an early-morning UTC timestamp on the previous IST day", () => {
    // 02:00 UTC on the 12th is 07:30 IST on the 12th.
    expect(istDayKey(new Date("2026-11-12T02:00:00.000Z"))).toBe("2026-11-12");
    // 18:00 UTC on the 11th is 23:30 IST on the 11th — still the 11th.
    expect(istDayKey(new Date("2026-11-11T18:00:00.000Z"))).toBe("2026-11-11");
  });
});

describe("istTime", () => {
  it("formats in IST, not UTC", () => {
    // 09:00 UTC is 14:30 IST.
    expect(istTime(new Date("2026-11-11T09:00:00.000Z")).replace(/\s/g, " ")).toMatch(/2:30/);
  });
});

describe("calendarDays", () => {
  it("starts on today's IST day and runs for the requested span", () => {
    const days = calendarDays([], NOW, 3);
    expect(days.map((day) => day.key)).toEqual(["2026-11-11", "2026-11-12", "2026-11-13"]);
    expect(days.map((day) => day.isToday)).toEqual([true, false, false]);
  });

  it("buckets a class by its IST day, not the UTC one", () => {
    const late = { id: "late", scheduledAt: new Date("2026-11-11T19:00:00.000Z") };
    const days = calendarDays([late], NOW, 3);
    expect(days[0]!.items).toEqual([]);
    expect(days[1]!.items).toEqual([late]);
  });

  it("sorts a day's classes by start time", () => {
    const afternoon = { id: "pm", scheduledAt: new Date("2026-11-11T11:00:00.000Z") };
    const morning = { id: "am", scheduledAt: new Date("2026-11-11T04:00:00.000Z") };
    const days = calendarDays([afternoon, morning], NOW, 1);
    expect(days[0]!.items.map((item) => item.id)).toEqual(["am", "pm"]);
  });

  it("drops classes outside the window rather than piling them on the last day", () => {
    const far = { id: "far", scheduledAt: new Date("2026-12-25T07:00:00.000Z") };
    const days = calendarDays([far], NOW, 7);
    expect(days.flatMap((day) => day.items)).toEqual([]);
  });
});
