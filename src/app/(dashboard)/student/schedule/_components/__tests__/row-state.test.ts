/**
 * What the Classes rows SAY (studentplan.md §S2).
 *
 * These four functions decide the sentence a parent reads about their child's
 * lesson. The failures they exist to stop are not type errors and no render
 * test would catch them:
 *
 *   - "Missed" about a class the student attended.
 *   - "Attended" about a class nobody has marked.
 *   - "Your tutor hasn't joined" about a tutor who is teaching right now.
 *   - A Join button that opens before the Studio will let anybody in.
 *
 * `now` is supplied in every case, so none of this depends on when the suite
 * runs.
 */
import { describe, expect, it } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

import { endOf, joinable, nobodyJoined, NOBODY_JOINED_AFTER_MS, statusOf } from "../row-state";

const START = Date.parse("2026-03-04T11:00:00.000Z");
const MIN = 60_000;

function klass(over: Partial<StudentClass> = {}): StudentClass {
  return {
    id: "ts_1",
    kind: "session",
    studioSessionId: "ts_1",
    subject: "Mathematics AA HL",
    tutorName: "Priya Menon",
    tutorPhotoUrl: null,
    tutorSlug: "priya-menon",
    scheduledAt: new Date(START),
    durationMinutes: 60,
    status: "scheduled",
    mode: "online",
    meetLink: null,
    startedAt: null,
    tutorJoinedAt: null,
    hasStudioRoom: true,
    attendance: null,
    topicsCovered: null,
    homework: null,
    lessonNoteId: null,
    noteWithheld: false,
    homeworkDoneAt: null,
    reviewed: false,
    sessionValue: "1500.00",
    currency: "INR",
    packageId: "pkg_1",
    cancellationFee: null,
    cancellationNote: null,
    ...over,
  };
}

describe("what the row says", () => {
  it("reads a recorded mark rather than inferring one", () => {
    const after = START + 90 * MIN;
    expect(statusOf(klass({ attendance: "present" }), after)).toBe("attended");
    // The class happened and the student was in it. Lateness is not a deduction.
    expect(statusOf(klass({ attendance: "late" }), after)).toBe("attended");
    expect(statusOf(klass({ attendance: "absent" }), after)).toBe("missed");
    expect(statusOf(klass({ attendance: "excused" }), after)).toBe("missed");
  });

  it("lets the mark beat the session's own status", () => {
    // Ops corrected a class the tutor had closed as delivered. The correction
    // is the later fact and it is the one a billing dispute turns on.
    expect(statusOf(klass({ status: "completed", attendance: "absent" }), START + 90 * MIN)).toBe(
      "missed",
    );
  });

  it("says Not confirmed — never Missed — when nobody has recorded anything", () => {
    /**
     * The one this file exists for. An hour after a class that nobody closed,
     * the honest answer is that nobody has said what happened. "Missed" is a
     * claim about a child and "Attended" is a claim about a tutor's invoice.
     */
    expect(statusOf(klass(), START + 120 * MIN)).toBe("unconfirmed");
    expect(statusOf(klass({ kind: "demo", status: "requested" }), START - 10 * MIN)).toBe(
      "unconfirmed",
    );
  });

  it("is live from ten minutes before until the end, and cancelled whatever else is true", () => {
    expect(statusOf(klass(), START - 30 * MIN)).toBe("scheduled");
    expect(statusOf(klass(), START - 10 * MIN)).toBe("live");
    expect(statusOf(klass(), START + 59 * MIN)).toBe("live");
    expect(statusOf(klass(), START + 60 * MIN)).toBe("unconfirmed");
    expect(statusOf(klass({ status: "cancelled", attendance: "present" }), START)).toBe("cancelled");
  });

  it("ends a class by its own duration, and never at zero", () => {
    expect(endOf(klass({ durationMinutes: 90 }))).toBe(START + 90 * MIN);
    // A corrupt 0 would make every class end the instant it starts, so every
    // row would read "Not confirmed" and no Join button would ever open.
    expect(endOf(klass({ durationMinutes: 0 }))).toBeGreaterThan(START);
  });
});

describe("the Join button", () => {
  it("opens at T-10m and closes at the end", () => {
    expect(joinable(klass(), START - 11 * MIN)).toBe(false);
    expect(joinable(klass(), START - 10 * MIN)).toBe(true);
    expect(joinable(klass(), START + 59 * MIN)).toBe(true);
    expect(joinable(klass(), START + 60 * MIN)).toBe(false);
  });

  it("never appears without a Studio session to join, or on a cancelled class", () => {
    // A demo with no session behind it goes to its Meet link; a Studio URL
    // built from a booking id would refuse the student on arrival.
    expect(joinable(klass({ kind: "demo", studioSessionId: null }), START)).toBe(false);
    expect(joinable(klass({ status: "cancelled" }), START)).toBe(false);
  });
});

describe("nobody has joined", () => {
  const late = START + NOBODY_JOINED_AFTER_MS;

  it("waits five minutes, and then only until the class is over", () => {
    expect(nobodyJoined(klass(), late - 1)).toBeNull();
    expect(nobodyJoined(klass(), late)).toBe("known");
    expect(nobodyJoined(klass(), START + 60 * MIN)).toBeNull();
  });

  it("stays silent once the tutor has turned up, by either signal", () => {
    expect(nobodyJoined(klass({ tutorJoinedAt: new Date(START) }), late)).toBeNull();
    // Joined, then dropped out of the room. They turned up.
    expect(nobodyJoined(klass({ startedAt: new Date(START) }), late)).toBeNull();
  });

  it("knows the difference between a fact and a guess", () => {
    // With a Studio room, `StudioParticipant.joinedAt` says whether the tutor
    // came. Without one there is nothing to read, so the state is worded as
    // the clock instead of as a claim about where the tutor is.
    expect(nobodyJoined(klass({ hasStudioRoom: true }), late)).toBe("known");
    expect(nobodyJoined(klass({ hasStudioRoom: false }), late)).toBe("unknown");
  });

  it("never fires on a class that is not going ahead", () => {
    expect(nobodyJoined(klass({ status: "cancelled" }), late)).toBeNull();
    expect(nobodyJoined(klass({ status: "completed" }), late)).toBeNull();
    // An unconfirmed demo has no agreed time, so there is no room to be empty.
    expect(nobodyJoined(klass({ kind: "demo", status: "requested" }), late)).toBeNull();
    expect(nobodyJoined(klass({ kind: "demo", status: "confirmed" }), late)).not.toBeNull();
  });
});
