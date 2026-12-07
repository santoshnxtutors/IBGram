import { describe, expect, it } from "vitest";

import {
  ADMIT_KIND,
  KNOCK_KIND,
  describeWait,
  encodeLobbyFrame,
  isAdmitted,
  type LobbyRecord,
  mayAdmit,
  nextToAdmit,
  parseLobbyFrame,
  recordsFromEvents,
  waitedMs,
  waitingFrom,
} from "../lobby";

/**
 * The door.
 *
 * §7 T6: *"see who is waiting, admit with one key. Nobody appears in the room
 * unannounced; no student waits in silence."* Each test below names the thing
 * that breaks if it fails.
 */

const T0 = Date.UTC(2026, 0, 1, 9, 0, 0);
const MINUTE = 60_000;

function knock(userId: string, minute: number, invisible?: boolean): LobbyRecord {
  return { kind: "knock", userId, at: T0 + minute * MINUTE, ...(invisible ? { invisible } : {}) };
}

function admit(userId: string, minute: number): LobbyRecord {
  return { kind: "admit", userId, at: T0 + minute * MINUTE };
}

describe("the queue order", () => {
  it("puts the longest wait first, so a one-key admit never skips anybody", () => {
    const waiting = waitingFrom([knock("late", 5), knock("early", 1), knock("middle", 3)]);

    expect(waiting.map((w) => w.userId)).toEqual(["early", "middle", "late"]);
    expect(nextToAdmit(waiting)?.userId).toBe("early");
  });

  it("orders by time even when the records arrive out of order", () => {
    // A database read, a poll and a live frame can interleave. If the fold
    // trusted array order, the queue would reshuffle on every refresh.
    const waiting = waitingFrom([knock("b", 4), admit("a", 2), knock("a", 1)]);

    expect(waiting.map((w) => w.userId)).toEqual(["b"]);
  });

  it("has nobody to admit when nobody is waiting", () => {
    expect(nextToAdmit(waitingFrom([]))).toBeNull();
  });
});

describe("an invisible observer", () => {
  it("never appears in the queue", () => {
    /**
     * The one that must not regress. Queuing an observer asks the tutor to
     * admit somebody they are not supposed to know is there — and a pending
     * row would reveal them even if it was never clicked.
     */
    const waiting = waitingFrom([knock("student", 2), knock("ops", 1, true)]);

    expect(waiting.map((w) => w.userId)).toEqual(["student"]);
  });

  it("is still recorded as having arrived", () => {
    // Invisible to the room, never invisible to the audit (§5.4).
    const records = recordsFromEvents([
      { kind: KNOCK_KIND, actorUserId: "ops", at: new Date(T0), payload: { invisible: true } },
    ]);

    expect(records).toEqual([{ kind: "knock", userId: "ops", at: T0, invisible: true }]);
  });
});

describe("admitting", () => {
  it("takes the person out of the queue", () => {
    const waiting = waitingFrom([knock("a", 1), knock("b", 2), admit("a", 3)]);

    expect(waiting.map((w) => w.userId)).toEqual(["b"]);
  });

  it("keeps the original wait time when somebody re-knocks after a page reload", () => {
    // A student who reloads must not be sent to the back of a queue that is
    // ordered by how long they have been waiting.
    const waiting = waitingFrom([knock("a", 1), knock("b", 2), knock("a", 4)]);

    expect(waiting.map((w) => w.userId)).toEqual(["a", "b"]);
    expect(waiting[0].since).toBe(T0 + 1 * MINUTE);
  });

  it("starts a fresh wait for somebody who was admitted and came back", () => {
    const waiting = waitingFrom([knock("a", 1), admit("a", 2), knock("a", 6), knock("b", 3)]);

    expect(waiting.map((w) => w.userId)).toEqual(["b", "a"]);
    expect(waiting[1].since).toBe(T0 + 6 * MINUTE);
  });

  it("reports a person as admitted only until they knock again", () => {
    expect(isAdmitted([knock("a", 1)], "a")).toBe(false);
    expect(isAdmitted([knock("a", 1), admit("a", 2)], "a")).toBe(true);
    expect(isAdmitted([knock("a", 1), admit("a", 2), knock("a", 9)], "a")).toBe(false);
    expect(isAdmitted([knock("a", 1), admit("a", 2)], "someone-else")).toBe(false);
  });
});

describe("who may admit", () => {
  it("lets the tutor in and nobody else", () => {
    /**
     * A student who could admit is a class the tutor does not control. Staff
     * are excluded for the reason `decideJoin` excludes them from moderating:
     * an observer able to act on the room is a different power from watching.
     */
    expect(mayAdmit({ role: "tutor" })).toBe(true);
    expect(mayAdmit({ role: "student" })).toBe(false);
    expect(mayAdmit({ role: "parent" })).toBe(false);
    expect(mayAdmit({ role: "staff" })).toBe(false);
  });

  it("refuses an invisible tutor", () => {
    expect(mayAdmit({ role: "tutor", invisible: true })).toBe(false);
  });
});

describe("reading stored events", () => {
  it("takes who knocked from the column and who was admitted from the payload", () => {
    /**
     * The asymmetry that would otherwise be a bug: on an admit the actor is
     * the TUTOR. Reading the actor as the subject would mark the tutor as
     * admitted and leave the student waiting for ever.
     */
    const records = recordsFromEvents([
      { kind: KNOCK_KIND, actorUserId: "student-1", at: new Date(T0), payload: {} },
      {
        kind: ADMIT_KIND,
        actorUserId: "tutor-1",
        at: new Date(T0 + MINUTE),
        payload: { userId: "student-1" },
      },
    ]);

    expect(records).toEqual([
      { kind: "knock", userId: "student-1", at: T0, invisible: false },
      { kind: "admit", userId: "student-1", at: T0 + MINUTE },
    ]);
    expect(waitingFrom(records)).toEqual([]);
  });

  it("ignores rows it cannot make sense of instead of throwing", () => {
    const records = recordsFromEvents([
      { kind: "chat", actorUserId: "a", at: new Date(T0), payload: { text: "hi" } },
      { kind: KNOCK_KIND, actorUserId: null, at: new Date(T0) },
      { kind: ADMIT_KIND, actorUserId: "tutor-1", at: new Date(T0), payload: {} },
      { kind: ADMIT_KIND, actorUserId: "tutor-1", at: new Date(T0), payload: null },
      { kind: KNOCK_KIND, actorUserId: "a", at: Number.NaN },
      { kind: KNOCK_KIND, actorUserId: "a", at: T0 + MINUTE },
    ]);

    expect(records).toEqual([{ kind: "knock", userId: "a", at: T0 + MINUTE, invisible: false }]);
  });
});

describe("the wait, in words", () => {
  it("says 'just arrived' rather than counting seconds at somebody", () => {
    expect(describeWait(0)).toBe("just arrived");
    expect(describeWait(29_000)).toBe("just arrived");
  });

  it("rounds to whole minutes", () => {
    expect(describeWait(45_000)).toBe("waiting 1 min");
    expect(describeWait(4 * MINUTE)).toBe("waiting 4 min");
    expect(describeWait(11 * MINUTE + 20_000)).toBe("waiting 11 min");
  });

  it("never reports a negative wait when the clocks disagree", () => {
    // The record's time is the server's; `now` is the browser's. They differ.
    expect(waitedMs({ userId: "a", since: T0 }, T0 - 5 * MINUTE)).toBe(0);
    expect(describeWait(waitedMs({ userId: "a", since: T0 }, T0 - 5 * MINUTE))).toBe("just arrived");
  });
});

describe("the wire frame", () => {
  it("accepts the two hints and drops everything else", () => {
    expect(parseLobbyFrame({ kind: "knock" })).toEqual({ kind: "knock" });
    expect(parseLobbyFrame({ kind: "admit" })).toEqual({ kind: "admit" });

    for (const bad of [null, undefined, 7, "knock", [], {}, { kind: "end" }, { kind: 1 }]) {
      expect(parseLobbyFrame(bad)).toBeNull();
    }
  });

  it("carries no identity a sender could forge", () => {
    /**
     * The frame is a "re-read the record" hint. Anything else in it would be
     * a claim — and a student able to assert an admission could let their
     * friend in.
     */
    const parsed = parseLobbyFrame({ kind: "admit", userId: "victim", name: "Tutor" });

    expect(parsed).toEqual({ kind: "admit" });
    expect(encodeLobbyFrame({ kind: "admit" })).toBe('{"kind":"admit"}');
  });
});
