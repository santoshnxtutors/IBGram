import { describe, expect, it } from "vitest";

import {
  UNCERTAIN_ABOVE_REJOINS,
  classDidNotHappen,
  proposeAttendance,
  proposeRoomAttendance,
  type PresenceRecord,
} from "../attendance";

/**
 * Attendance derived from presence — and the reasons it must only ever be a
 * proposal.
 *
 * Phase 8's `markAttendanceAction` writes three things in one transaction: the
 * package's `sessionsUsed`, a tutor earnings row in the ledger, and a
 * notification to the family. So a mark written from presence data would move
 * real money on an inference, and the inference is not reliable.
 *
 * §5.7 names one case explicitly: **a flaky connection that rejoins four times
 * is one attendance, not four.** That is the first test below.
 */

const SESSION = { scheduledAt: new Date("2026-04-10T10:00:00Z"), durationMinutes: 60 };
const AFTER = new Date("2026-04-10T11:00:00Z");

function record(over: Partial<PresenceRecord> = {}): PresenceRecord {
  return {
    userId: "u-student",
    role: "student",
    joinedAt: new Date("2026-04-10T10:00:00Z"),
    leftAt: new Date("2026-04-10T11:00:00Z"),
    rejoinCount: 0,
    connectedSeconds: 60 * 60,
    ...over,
  };
}

describe("a flaky connection is one attendance, not four", () => {
  it("counts four reconnects as a single person", () => {
    const proposals = proposeRoomAttendance([record({ rejoinCount: 4 })], SESSION, AFTER);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.rejoins).toBe(4);
  });

  it("refuses to pre-fill a mark when the line never held", () => {
    /**
     * Four separate drops is not a lesson with a hiccup — it is a connection
     * that never held, and the total-connected figure stops meaning
     * "attended" once the gaps outnumber the teaching. A blank for a human is
     * honest; a confident wrong mark moves money.
     */
    const proposal = proposeAttendance(record({ rejoinCount: UNCERTAIN_ABOVE_REJOINS + 1 }), SESSION, AFTER);

    expect(proposal.uncertain).toBe(true);
    expect(proposal.evidence.join(" ")).toMatch(/mark this one by hand/i);
  });

  it("is not uncertain about a clean session", () => {
    expect(proposeAttendance(record(), SESSION, AFTER).uncertain).toBe(false);
  });
});

describe("what the room proposes", () => {
  it("proposes present for somebody there the whole hour", () => {
    const proposal = proposeAttendance(record(), SESSION, AFTER);
    expect(proposal.status).toBe("present");
    expect(proposal.coveragePercent).toBe(100);
    expect(proposal.minutesLate).toBe(0);
  });

  it("proposes absent when the room never saw them", () => {
    const proposal = proposeAttendance(record({ joinedAt: null, leftAt: null }), SESSION, AFTER);

    expect(proposal.status).toBe("absent");
    expect(proposal.coveragePercent).toBe(0);
    expect(proposal.evidence[0]).toMatch(/never saw this person join/i);
    // The one proposal that is nearly always right, so it is not flagged.
    expect(proposal.uncertain).toBe(false);
  });

  it("proposes late for somebody who joined fifteen minutes in", () => {
    const proposal = proposeAttendance(
      record({
        joinedAt: new Date("2026-04-10T10:15:00Z"),
        connectedSeconds: 45 * 60,
      }),
      SESSION,
      AFTER,
    );

    expect(proposal.status).toBe("late");
    expect(proposal.minutesLate).toBe(15);
    expect(proposal.coveragePercent).toBe(75);
  });

  it("does not call somebody late for joining a minute after the hour", () => {
    // Clocks differ and pages take a moment to load. Five minutes of slack
    // keeps a punctuality signal from being a measure of page-load time.
    const proposal = proposeAttendance(
      record({ joinedAt: new Date("2026-04-10T10:01:00Z"), connectedSeconds: 59 * 60 }),
      SESSION,
      AFTER,
    );
    expect(proposal.status).toBe("present");
  });

  it("proposes partial for somebody there a third of the class", () => {
    const proposal = proposeAttendance(record({ connectedSeconds: 20 * 60 }), SESSION, AFTER);
    expect(proposal.status).toBe("partial");
    expect(proposal.coveragePercent).toBe(33);
  });

  it("proposes absent for a two-minute appearance", () => {
    // The case that matters most for money: a student who joined, dropped for
    // the lesson and reappeared at the end must not read as attendance.
    const proposal = proposeAttendance(record({ connectedSeconds: 2 * 60 }), SESSION, AFTER);
    expect(proposal.status).toBe("absent");
  });
});

describe("measured time beats a span", () => {
  it("uses connected seconds, not join-to-leave, when both exist", () => {
    /**
     * The forty-minute dropout. Join at 10:00, leave at 11:00, connected for
     * four minutes. A span-based reading calls that a full hour of
     * attendance — consumes a package session and pays the tutor — when the
     * student saw almost none of it.
     */
    const proposal = proposeAttendance(record({ connectedSeconds: 4 * 60 }), SESSION, AFTER);

    expect(proposal.coveragePercent).toBe(7);
    expect(proposal.status).toBe("absent");
  });

  it("says so, and flags uncertainty, when connected time was not measured", () => {
    // Falling back to the span is the wrong number for a fragmented session,
    // so a gap plus no measurement is a blank rather than a guess.
    const proposal = proposeAttendance(
      record({ connectedSeconds: null, rejoinCount: 1 }),
      SESSION,
      AFTER,
    );

    expect(proposal.uncertain).toBe(true);
    expect(proposal.evidence.join(" ")).toMatch(/not recorded|not measured/i);
  });

  it("still reads a clean unmeasured session without flagging it", () => {
    // No reconnects and no measurement: the span is trustworthy, because
    // there were no gaps for it to hide.
    const proposal = proposeAttendance(record({ connectedSeconds: null, rejoinCount: 0 }), SESSION, AFTER);
    expect(proposal.uncertain).toBe(false);
    expect(proposal.status).toBe("present");
  });

  it("measures an unfinished session against now, not forever", () => {
    // The room ended while somebody was still in it. Without `now` the span
    // would be computed against null and read as zero.
    const halfway = new Date("2026-04-10T10:30:00Z");
    const proposal = proposeAttendance(
      record({ leftAt: null, connectedSeconds: null }),
      SESSION,
      halfway,
    );

    expect(proposal.coveragePercent).toBe(50);
    expect(proposal.evidence.join(" ")).toMatch(/never left/i);
  });
});

describe("who appears in the record", () => {
  it("never proposes a mark for an invisible observer", () => {
    /**
     * An ops member watching a lesson is not an attendee. Proposing a mark for
     * them would put a staff member into a family's attendance record — and
     * into the evidence a billing dispute turns on.
     */
    const people = [
      record(),
      record({ userId: "u-tutor", role: "tutor" }),
      record({ userId: "u-ops", role: "staff" }),
    ];

    const proposals = proposeRoomAttendance(people, SESSION, AFTER, { invisibleUserIds: ["u-ops"] });

    expect(proposals.map((p) => p.userId).sort()).toEqual(["u-student", "u-tutor"]);
    expect(JSON.stringify(proposals)).not.toContain("u-ops");
  });

  it("drops visible staff too, because they are not attendees either", () => {
    const proposals = proposeRoomAttendance(
      [record(), record({ userId: "u-ops2", role: "staff" })],
      SESSION,
      AFTER,
    );
    expect(proposals.map((p) => p.userId)).toEqual(["u-student"]);
  });
});

describe("did the class happen at all", () => {
  it("says no when the room saw nobody", () => {
    const nobody = [record({ joinedAt: null }), record({ userId: "u-tutor", role: "tutor", joinedAt: null })];
    expect(classDidNotHappen(nobody)).toBe(true);
  });

  it("says yes if even one person showed up", () => {
    /**
     * Deliberately conservative. The cost of telling a family their real
     * lesson never happened is an argument; the cost of the opposite is a
     * follow-up. So one join is enough to say it happened.
     */
    const someone = [record({ joinedAt: null }), record({ userId: "u-tutor", role: "tutor" })];
    expect(classDidNotHappen(someone)).toBe(false);
  });
});
