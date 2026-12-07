import { describe, expect, it } from "vitest";

import {
  SLA_BREACH_MINUTES,
  SLA_DUE_MINUTES,
  canRead,
  canSend,
  isPrivilegedRead,
  participantFor,
  sendRefusal,
  slaBand,
  unansweredMinutes,
  visibleParticipants,
  type ParticipantLike,
  type Viewer,
} from "../types";

/**
 * Who can see whom, and who can post.
 *
 * Named in the Phase 7 plan, with one case called out by name: "an invisible
 * observer is absent from the participant list the student sees but present in
 * the log". That case is the reason this file exists — it is a privacy rule,
 * and the failure mode is a parent discovering that somebody was reading their
 * conversation, which is not a bug report, it is a complaint.
 *
 * Every rule is tested in BOTH directions. A test that only checks the allowed
 * path passes just as happily when the rule is `return true`.
 */

const student = (): Viewer => ({ kind: "user", userId: "u-student" });
const tutor = (): Viewer => ({ kind: "user", userId: "u-tutor" });
const stranger = (): Viewer => ({ kind: "user", userId: "u-nobody" });

function staff(capabilities: string[], userId = "u-staff"): Viewer {
  return { kind: "staff", userId, staffId: "s-1", capabilities: new Set(capabilities) };
}

const PARTICIPANTS: ParticipantLike[] = [
  { userId: "u-student", role: "student", invisible: false },
  { userId: "u-tutor", role: "tutor", invisible: false },
];

const WITH_OBSERVER: ParticipantLike[] = [
  ...PARTICIPANTS,
  { userId: "u-staff", role: "observer", invisible: true },
];

const activeThread = { kind: "tutoring", status: "active" };
const closedThread = { kind: "tutoring", status: "closed" };

describe("visibleParticipants", () => {
  it("hides an invisible observer from the student", () => {
    const seen = visibleParticipants(WITH_OBSERVER, student());

    expect(seen.map((p) => p.userId)).toEqual(["u-student", "u-tutor"]);
    expect(
      seen.some((p) => p.userId === "u-staff"),
      "the student can see the invisible observer",
    ).toBe(false);
  });

  it("hides an invisible observer from the tutor as well", () => {
    // The tutor is not the subject of the privacy rule but is equally not
    // entitled to know operations is reading. Asserting only the student side
    // would let a "show it to the tutor" shortcut through.
    expect(visibleParticipants(WITH_OBSERVER, tutor()).map((p) => p.userId)).toEqual([
      "u-student",
      "u-tutor",
    ]);
  });

  it("shows the invisible observer to staff holding convos.view", () => {
    // The other half of the plan's sentence: absent from the student's list,
    // present in the log. An observer invisible to the ops team too would be an
    // observer nobody can hold to account.
    const seen = visibleParticipants(WITH_OBSERVER, staff(["convos.view"], "u-someone-else"));

    expect(seen.map((p) => p.userId)).toEqual(["u-student", "u-tutor", "u-staff"]);
  });

  it("shows an invisible observer to themself", () => {
    // A list that hides you from you reads as a bug, and the obvious "fix" is
    // to drop the invisible flag.
    const seen = visibleParticipants(WITH_OBSERVER, { kind: "user", userId: "u-staff" });

    expect(seen.map((p) => p.userId)).toContain("u-staff");
  });

  it("drops somebody who has left, without deleting their row", () => {
    const left: ParticipantLike[] = [
      ...PARTICIPANTS,
      { userId: "u-gone", role: "staff", invisible: false, leftAt: new Date("2026-01-01") },
    ];

    expect(visibleParticipants(left, student()).map((p) => p.userId)).not.toContain("u-gone");
    // The row itself survives: a thread has to keep its history of who was in
    // it, so this is a display rule and not a delete.
    expect(left).toHaveLength(3);
  });

  it("hides a left participant from staff too", () => {
    const left: ParticipantLike[] = [
      ...PARTICIPANTS,
      { userId: "u-gone", role: "staff", invisible: false, leftAt: new Date("2026-01-01") },
    ];

    expect(
      visibleParticipants(left, staff(["convos.view"])).map((p) => p.userId),
    ).not.toContain("u-gone");
  });
});

describe("participantFor", () => {
  it("finds a current participant", () => {
    expect(participantFor(PARTICIPANTS, student())?.role).toBe("student");
  });

  it("does not find somebody who has left", () => {
    const left: ParticipantLike[] = [
      { userId: "u-student", role: "student", invisible: false, leftAt: new Date() },
    ];

    expect(participantFor(left, student())).toBeNull();
  });

  it("does not find a non-participant", () => {
    expect(participantFor(PARTICIPANTS, stranger())).toBeNull();
  });
});

describe("canRead", () => {
  it("lets a participant read", () => {
    expect(canRead(activeThread, PARTICIPANTS, student())).toBe(true);
  });

  it("refuses a stranger", () => {
    expect(canRead(activeThread, PARTICIPANTS, stranger())).toBe(false);
  });

  it("refuses staff without convos.view", () => {
    // Being staff is not itself a grant. A console where any staff login can
    // read any family's messages is not a console with access control in it.
    expect(canRead(activeThread, PARTICIPANTS, staff(["people.view", "money.view"]))).toBe(false);
  });

  it("lets staff with convos.view read any thread", () => {
    expect(canRead(activeThread, PARTICIPANTS, staff(["convos.view"]))).toBe(true);
  });

  it("still lets a participant read a closed thread", () => {
    // Closed blocks new messages; it does not erase the history from the
    // people who were in it.
    expect(canRead(closedThread, PARTICIPANTS, student())).toBe(true);
  });
});

describe("sendRefusal", () => {
  it("lets a participant post to an active thread", () => {
    expect(sendRefusal(activeThread, PARTICIPANTS, student())).toBeNull();
    expect(canSend(activeThread, PARTICIPANTS, student())).toBe(true);
  });

  it("refuses a stranger", () => {
    expect(sendRefusal(activeThread, PARTICIPANTS, stranger())).toBe("not-a-participant");
  });

  it("refuses everybody on a closed thread, including its participants", () => {
    expect(sendRefusal(closedThread, PARTICIPANTS, student())).toBe("thread-closed");
    expect(sendRefusal(closedThread, PARTICIPANTS, tutor())).toBe("thread-closed");
  });

  it("does not let convos.send bypass a closed thread", () => {
    // Reopening is a deliberate act with an audit row, not a side effect of
    // holding a capability. If this ever returns null, a staff reply silently
    // resurrects a conversation the tutor closed on purpose.
    expect(sendRefusal(closedThread, PARTICIPANTS, staff(["convos.send", "convos.view"]))).toBe(
      "thread-closed",
    );
  });

  it("refuses an observer, even though they are a participant", () => {
    expect(sendRefusal(activeThread, WITH_OBSERVER, { kind: "user", userId: "u-staff" })).toBe(
      "observer-cannot-send",
    );
  });

  it("refuses an invisible participant whose role is not observer", () => {
    // The flag matters on its own. Posting as somebody the student cannot see
    // in the participant list is indefensible whatever the role says.
    const sneaky: ParticipantLike[] = [
      ...PARTICIPANTS,
      { userId: "u-staff", role: "staff", invisible: true },
    ];

    expect(sendRefusal(activeThread, sneaky, { kind: "user", userId: "u-staff" })).toBe(
      "observer-cannot-send",
    );
  });

  it("refuses somebody who left the thread", () => {
    const left: ParticipantLike[] = [
      { userId: "u-student", role: "student", invisible: false, leftAt: new Date() },
      { userId: "u-tutor", role: "tutor", invisible: false },
    ];

    expect(sendRefusal(activeThread, left, student())).toBe("left-thread");
  });

  it("lets staff with convos.send post into a thread they are not in", () => {
    // This is how operations joins a conversation. The join itself is visible:
    // the caller adds a non-invisible participant row and a system line.
    expect(sendRefusal(activeThread, PARTICIPANTS, staff(["convos.send"]))).toBeNull();
  });

  it("refuses a recipient replying to a broadcast", () => {
    const broadcast = { kind: "broadcast", status: "active" };
    const recipients: ParticipantLike[] = [{ userId: "u-student", role: "student", invisible: false }];

    expect(sendRefusal(broadcast, recipients, student())).toBe("broadcast-is-one-way");
  });

  it("lets staff with convos.send post into a broadcast", () => {
    const broadcast = { kind: "broadcast", status: "active" };

    expect(sendRefusal(broadcast, [], staff(["convos.send"]))).toBeNull();
  });
});

describe("isPrivilegedRead", () => {
  it("is false for a user reading their own thread", () => {
    expect(isPrivilegedRead(PARTICIPANTS, student())).toBe(false);
  });

  it("is false for staff who are a visible participant", () => {
    // A staff member who joined openly is reading a thread they are in. Logging
    // that would bury the reads that matter in thousands that do not.
    const joined: ParticipantLike[] = [
      ...PARTICIPANTS,
      { userId: "u-staff", role: "staff", invisible: false },
    ];

    expect(isPrivilegedRead(joined, staff(["convos.view"]))).toBe(false);
  });

  it("is true for staff who are not in the thread at all", () => {
    expect(isPrivilegedRead(PARTICIPANTS, staff(["convos.view"]))).toBe(true);
  });

  it("is true for an invisible observer", () => {
    expect(isPrivilegedRead(WITH_OBSERVER, staff(["convos.view"]))).toBe(true);
  });
});

describe("unansweredMinutes", () => {
  const now = new Date("2026-11-12T12:00:00.000Z");

  it("counts from creation on an unanswered support thread", () => {
    const thread = {
      kind: "support",
      status: "active",
      firstStaffReplyAt: null,
      createdAt: new Date("2026-11-12T09:30:00.000Z"),
    };

    expect(unansweredMinutes(thread, now)).toBe(150);
  });

  it("is null once a staff member has replied", () => {
    const thread = {
      kind: "support",
      status: "active",
      firstStaffReplyAt: new Date("2026-11-12T10:00:00.000Z"),
      createdAt: new Date("2026-11-12T09:30:00.000Z"),
    };

    expect(unansweredMinutes(thread, now)).toBeNull();
  });

  it("is null for a closed thread", () => {
    const thread = {
      kind: "support",
      status: "closed",
      firstStaffReplyAt: null,
      createdAt: new Date("2026-11-01T09:30:00.000Z"),
    };

    expect(unansweredMinutes(thread, now)).toBeNull();
  });

  it("is null for a tutoring thread, which nobody owes a reply to", () => {
    const thread = {
      kind: "tutoring",
      status: "active",
      firstStaffReplyAt: null,
      createdAt: new Date("2026-11-01T09:30:00.000Z"),
    };

    expect(unansweredMinutes(thread, now)).toBeNull();
  });

  it("never returns a negative age for a thread created in the future", () => {
    // Clock skew between the app server and Postgres is real, and a negative
    // age would sort to the top of "unanswered longest first" and stay there.
    const thread = {
      kind: "support",
      status: "active",
      firstStaffReplyAt: null,
      createdAt: new Date("2026-11-12T12:05:00.000Z"),
    };

    expect(unansweredMinutes(thread, now)).toBe(0);
  });
});

describe("slaBand", () => {
  it("is null when there is nothing to measure", () => {
    expect(slaBand(null)).toBeNull();
  });

  it("bands at the boundaries, not just in the middle", () => {
    expect(slaBand(0)).toBe("fresh");
    expect(slaBand(SLA_DUE_MINUTES - 1)).toBe("fresh");
    expect(slaBand(SLA_DUE_MINUTES)).toBe("due");
    expect(slaBand(SLA_BREACH_MINUTES - 1)).toBe("due");
    expect(slaBand(SLA_BREACH_MINUTES)).toBe("breached");
    expect(slaBand(SLA_BREACH_MINUTES * 10)).toBe("breached");
  });

  it("keeps due strictly below breach", () => {
    // Guards against somebody "simplifying" the two thresholds into one and
    // collapsing the middle band.
    expect(SLA_DUE_MINUTES).toBeLessThan(SLA_BREACH_MINUTES);
  });
});
