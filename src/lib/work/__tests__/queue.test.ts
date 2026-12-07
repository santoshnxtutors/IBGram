import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  canUndo,
  compareWork,
  endOfDay,
  GIVE_BACK_DAYS,
  giveBackDeadline,
  isOverdue,
  isWorkType,
  onTodaysList,
  orderWork,
  outcomeLabel,
  outcomeStatus,
  owedToday,
  parsePriority,
  priorityLabel,
  startOfDay,
  undoDeadline,
  UNDO_WINDOW_MS,
  WORK_OUTCOMES,
  workSpine,
} from "../queue";

/**
 * The queue rules.
 *
 * Four of these are the difference between a day list people work from and one
 * they stop trusting:
 *
 *   1. **Overdue outranks priority.** Sorting by priority first buries every
 *      late thing under a pile of things that are merely important, so the
 *      operator never sees what has actually gone wrong.
 *   2. **Undo is bounded.** An outcome that can be reversed an hour later is
 *      not an undo; it is a silent correction of a write other people have
 *      already read, and reports counted.
 *   3. **A finished row stays on today's list.** Otherwise the row carrying
 *      the Undo control disappears at the exact moment somebody needs it.
 *   4. **A value from a form cannot reach a status.** `outcomeStatus` and
 *      `parsePriority` are the only two doors, and both are keyed by free text.
 */

/** Local time throughout: "today" is the operator's day, not UTC's. */
const NOW = new Date("2026-11-11T12:00:00");

type Item = {
  id: string;
  status: string;
  priority: number;
  dueAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
};

function item(overrides: Partial<Item> = {}): Item {
  return {
    id: "w-1",
    status: "open",
    priority: 2,
    dueAt: null,
    completedAt: null,
    createdAt: new Date("2026-11-01T09:00:00"),
    ...overrides,
  };
}

describe("the outcome vocabulary", () => {
  it("maps each outcome to the status it leaves behind", () => {
    expect(outcomeStatus("done")).toBe("done");
    expect(outcomeStatus("no-answer")).toBe("done");
    expect(outcomeStatus("rescheduled")).toBe("done");
    expect(outcomeStatus("not-needed")).toBe("cancelled");
  });

  it("refuses anything that is not an outcome", () => {
    expect(outcomeStatus("blocked")).toBeNull();
    expect(outcomeStatus("")).toBeNull();
    expect(outcomeStatus("passwordHash")).toBeNull();
  });

  it("refuses the prototype keys a plain lookup would hand back", () => {
    // MAP["__proto__"] is Object.prototype, which is truthy, and would sail
    // past `if (!status) return error` straight into a database write.
    expect(outcomeStatus("__proto__")).toBeNull();
    expect(outcomeStatus("constructor")).toBeNull();
    expect(outcomeStatus("toString")).toBeNull();
  });

  it("offers exactly the four that close an item", () => {
    expect(WORK_OUTCOMES.map((entry) => entry.value)).toEqual([
      "done",
      "no-answer",
      "rescheduled",
      "not-needed",
    ]);
  });

  it("labels an outcome for the ledger, and nothing as a dash", () => {
    expect(outcomeLabel("no-answer")).toBe("No answer");
    expect(outcomeLabel(null)).toBe("—");
    expect(outcomeLabel("something-older")).toBe("something-older");
  });

  it("recognises only the six declared kinds of work", () => {
    expect(isWorkType("call")).toBe(true);
    expect(isWorkType("handover")).toBe(true);
    expect(isWorkType("__proto__")).toBe(false);
    expect(isWorkType("meeting")).toBe(false);
  });
});

describe("priority", () => {
  it("labels the three bands, and never hides an unknown one", () => {
    expect(priorityLabel(1)).toBe("Urgent");
    expect(priorityLabel(2)).toBe("Normal");
    expect(priorityLabel(3)).toBe("Low");
    expect(priorityLabel(7)).toBe("P7");
  });

  it("falls back to normal for anything a form could send", () => {
    expect(parsePriority("1")).toBe(1);
    expect(parsePriority("3")).toBe(3);
    expect(parsePriority("9")).toBe(2);
    expect(parsePriority("")).toBe(2);
    expect(parsePriority(undefined)).toBe(2);
    expect(parsePriority("__proto__")).toBe(2);
    expect(parsePriority("1; drop table")).toBe(1);
  });
});

describe("undo is bounded", () => {
  it("lasts two minutes from the moment the outcome was recorded", () => {
    expect(UNDO_WINDOW_MS).toBe(120_000);
    const completedAt = new Date("2026-11-11T12:00:00");
    expect(undoDeadline({ status: "done", completedAt })?.toISOString()).toBe(
      new Date("2026-11-11T12:02:00").toISOString(),
    );
  });

  it("is open a second before the deadline and shut a second after", () => {
    const completedAt = new Date("2026-11-11T12:00:00");
    const closed = { status: "done", completedAt };
    expect(canUndo(closed, new Date("2026-11-11T12:01:59"))).toBe(true);
    expect(canUndo(closed, new Date("2026-11-11T12:02:01"))).toBe(false);
    // Exactly on the deadline is too late. A boundary that favours the undo
    // means the window is really 120.999s, which is harder to state honestly.
    expect(canUndo(closed, new Date("2026-11-11T12:02:00"))).toBe(false);
  });

  it("offers no undo on something that was never completed", () => {
    expect(undoDeadline({ status: "open", completedAt: null })).toBeNull();
    expect(undoDeadline({ status: "done", completedAt: null })).toBeNull();
    // An open row with a stale completedAt is still open, so there is nothing
    // to take back.
    expect(canUndo({ status: "open", completedAt: new Date("2026-11-11T11:59:59") }, NOW)).toBe(false);
  });
});

describe("the give-back date", () => {
  it("is seven days out, to the millisecond", () => {
    expect(GIVE_BACK_DAYS).toBe(7);
    expect(giveBackDeadline(new Date("2026-11-11T10:00:00.000Z")).toISOString()).toBe(
      "2026-11-18T10:00:00.000Z",
    );
  });
});

describe("what is owed today", () => {
  it("counts an open item with no date, and one due by tonight", () => {
    expect(owedToday(item(), NOW)).toBe(true);
    expect(owedToday(item({ dueAt: new Date("2026-11-11T23:00:00") }), NOW)).toBe(true);
    expect(owedToday(item({ dueAt: new Date("2026-11-11T08:00:00") }), NOW)).toBe(true);
  });

  it("leaves next week's work for next week", () => {
    expect(owedToday(item({ dueAt: new Date("2026-11-18T09:00:00") }), NOW)).toBe(false);
  });

  it("does not count something already closed", () => {
    expect(owedToday(item({ status: "done" }), NOW)).toBe(false);
  });

  it("keeps today's finished work on the list, so Undo stays reachable", () => {
    const justDone = item({ status: "done", completedAt: new Date("2026-11-11T11:55:00") });
    expect(owedToday(justDone, NOW)).toBe(false);
    expect(onTodaysList(justDone, NOW)).toBe(true);
  });

  it("drops yesterday's finished work", () => {
    const yesterday = item({ status: "done", completedAt: new Date("2026-11-10T17:00:00") });
    expect(onTodaysList(yesterday, NOW)).toBe(false);
  });

  it("bounds the day at local midnight either side", () => {
    expect(startOfDay(NOW).getHours()).toBe(0);
    expect(startOfDay(NOW).getMinutes()).toBe(0);
    expect(endOfDay(NOW).getHours()).toBe(23);
    expect(endOfDay(NOW).getMinutes()).toBe(59);
  });
});

describe("ordering", () => {
  const overdueOld = item({ id: "a", dueAt: new Date("2026-11-11T09:00:00"), priority: 3 });
  const overdueRecent = item({ id: "b", dueAt: new Date("2026-11-11T11:00:00"), priority: 1 });
  const laterToday = item({ id: "c", dueAt: new Date("2026-11-11T17:00:00"), priority: 1 });
  const undatedUrgent = item({ id: "d", priority: 1, createdAt: new Date("2026-11-04T09:00:00") });
  const undatedLow = item({ id: "e", priority: 3, createdAt: new Date("2026-11-05T09:00:00") });
  const doneEarlier = item({ id: "f", status: "done", completedAt: new Date("2026-11-11T11:30:00") });
  const doneLater = item({ id: "g", status: "done", completedAt: new Date("2026-11-11T11:45:00") });

  it("puts overdue first, most overdue at the top", () => {
    const order = orderWork(
      [laterToday, doneEarlier, undatedLow, overdueRecent, doneLater, undatedUrgent, overdueOld],
      NOW,
    );
    expect(order.map((entry) => entry.id)).toEqual(["a", "b", "c", "d", "e", "g", "f"]);
  });

  it("does not let an urgent flag jump the queue over something already late", () => {
    // `b` is priority 1 and `a` is priority 3, and `a` still comes first
    // because it has been late for three hours. This is the whole ordering
    // decision: priority is a tiebreak inside a band, never the band.
    expect(compareWork(overdueOld, overdueRecent, NOW)).toBeLessThan(0);
  });

  it("breaks a tie by priority, then by age, then stably by id", () => {
    expect(compareWork(undatedUrgent, undatedLow, NOW)).toBeLessThan(0);

    const sameMoment = new Date("2026-11-02T09:00:00");
    const first = item({ id: "aaa", createdAt: sameMoment });
    const second = item({ id: "bbb", createdAt: sameMoment });
    expect(compareWork(first, second, NOW)).toBeLessThan(0);
    expect(compareWork(second, first, NOW)).toBeGreaterThan(0);
  });

  it("sinks finished work below everything open, newest first", () => {
    expect(compareWork(doneLater, laterToday, NOW)).toBeGreaterThan(0);
    expect(compareWork(doneLater, doneEarlier, NOW)).toBeLessThan(0);
  });

  it("leaves the caller's array alone", () => {
    const input = [laterToday, overdueOld];
    orderWork(input, NOW);
    expect(input.map((entry) => entry.id)).toEqual(["c", "a"]);
  });
});

describe("the spine", () => {
  it("is red for late, and stays red even when help has been asked", () => {
    expect(isOverdue({ status: "open", dueAt: new Date("2026-11-11T11:00:00") }, NOW)).toBe(true);
    expect(workSpine({ status: "open", dueAt: new Date("2026-11-11T11:00:00") }, NOW)).toBe("danger");
    expect(
      workSpine({ status: "open", dueAt: new Date("2026-11-11T11:00:00"), needsHelp: true }, NOW),
    ).toBe("danger");
  });

  it("warns inside the hour and on a raised hand", () => {
    expect(workSpine({ status: "open", dueAt: new Date("2026-11-11T12:30:00") }, NOW)).toBe("attention");
    expect(workSpine({ status: "open", dueAt: null, needsHelp: true }, NOW)).toBe("attention");
  });

  it("is quiet for work that is simply scheduled, and grey once finished", () => {
    expect(workSpine({ status: "open", dueAt: new Date("2026-11-11T17:00:00") }, NOW)).toBe("idle");
    expect(workSpine({ status: "open", dueAt: null }, NOW)).toBe("idle");
    expect(workSpine({ status: "done", dueAt: new Date("2026-11-11T09:00:00") }, NOW)).toBe("done");
    // A closed row is never late: an overdue stamp on finished work is how a
    // list ends up permanently red.
    expect(isOverdue({ status: "done", dueAt: new Date("2026-11-11T09:00:00") }, NOW)).toBe(false);
  });
});
