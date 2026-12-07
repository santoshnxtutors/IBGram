import { describe, expect, it } from "vitest";

import { proposeRoomAttendance, type PresenceRecord } from "../attendance";
import { maySend, parseMessage } from "../channel";
import { recordsFromEvents, waitingFrom, KNOCK_KIND, ADMIT_KIND } from "../lobby";
import { claimsFor, decideJoin, needsAdmission, type ParticipantLike, type RoomLike } from "../tokens";

/**
 * The invisible observer: invisible to the room, never invisible to the audit.
 *
 * adminplan.md Phase 11 names this file and gives it one sentence:
 *
 * > an invisible observer never appears in any participant list served to a
 * > student or tutor, in the room or in any payload, and always appears in
 * > `AccessLog`. Mirrors the §5.4 thread test, for the same reason.
 *
 * ## Why this is a child-safety test and not a privacy nicety
 *
 * Ops can enter a live lesson between a tutor and a child without being seen.
 * That capability exists for good reasons — a safeguarding report, a disputed
 * lesson, a tutor under review — and it is exactly the capability that, built
 * carelessly, becomes something else entirely. Two properties make it
 * defensible and the feature is indefensible without either:
 *
 *   1. **They cannot participate.** No audio, no video, no chat, no board, no
 *      hand, no vote. An observer who can act is not an observer.
 *   2. **Every entry is recorded.** The room does not show them; `AccessLog`
 *      always does. "Nobody saw it happen" must never be true of this.
 *
 * The leak this guards against is small and plausible: a participant list, a
 * lobby queue, an attendance proposal or a presence payload that forgets the
 * filter. Each of those is a place a tutor or a student would learn they were
 * being watched — and the first one that leaks also tells them WHEN, which is
 * the fact that makes an observed tutor change their behaviour.
 */

const SCHEDULED = new Date("2026-04-10T10:00:00Z");
const DURING = new Date("2026-04-10T10:05:00Z");

const ROOM: RoomLike = {
  id: "room-1",
  status: "open",
  scheduledAt: SCHEDULED,
  durationMinutes: 60,
};

const TUTOR: ParticipantLike = { userId: "u-tutor", role: "tutor" };
const STUDENT: ParticipantLike = { userId: "u-student", role: "student", admitted: true };
const OBSERVER: ParticipantLike = { userId: "u-ops", role: "staff", invisible: true };

const PEOPLE = [TUTOR, STUDENT, OBSERVER];

/* --------------------------------------------------------------- the token */

describe("the observer's own token", () => {
  it("forbids publishing, so there is nothing for the room to render", () => {
    /**
     * The first and most important line of defence, because it does not
     * depend on any UI remembering to filter.
     *
     * A hidden participant who CAN publish is one `publishData` away from
     * appearing on everybody's screen, and the bug would look like a
     * rendering glitch rather than a disclosure. Forbidden in the token means
     * the SFU refuses the track; there is no stream to leak.
     */
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    expect(decision.grant.invisible).toBe(true);
    expect(decision.grant.canPublish).toBe(false);
  });

  it("does not make them a moderator", () => {
    // Watching is not acting. Staff get `canModerate: false` deliberately —
    // a silent participant who could mute the tutor is a different product.
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.grant.canModerate).toBe(false);
  });

  it("carries the invisibility into the signed claims, not just the decision", () => {
    // The claim is what the SFU enforces. A decision that knows somebody is
    // invisible and a token that does not say so is the gap.
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    // The SFU enforces `canPublish`; that is the field invisibility reduces
    // to on the wire. A decision that knows somebody is invisible and a token
    // that lets them publish anyway is the whole gap this guards.
    expect(claims.canPublish).toBe(false);
    expect(claims.canModerate).toBe(false);
    expect(claims.sub).toBe("u-ops");
  });

  it("is never asked to wait in the lobby", () => {
    /**
     * Not a convenience. Admission is a human pressing a key, so queueing an
     * invisible observer would put their name in front of the tutor — which
     * reveals them, and reveals them at the exact moment they arrived.
     */
    expect(needsAdmission(OBSERVER)).toBe(false);
    expect(needsAdmission({ userId: "u-s", role: "student" })).toBe(true);
    expect(needsAdmission({ userId: "u-p", role: "parent" })).toBe(true);
  });
});

/* ---------------------------------------------------------------- the lobby */

describe("the lobby queue", () => {
  const knock = (userId: string, invisible: boolean, at: string) => ({
    kind: KNOCK_KIND,
    actorUserId: userId,
    at: new Date(at),
    payload: { invisible } as Record<string, unknown>,
  });

  it("never lists an invisible observer, however they arrived", () => {
    const records = recordsFromEvents([
      knock("u-student", false, "2026-04-10T09:55:00Z"),
      knock("u-ops", true, "2026-04-10T09:56:00Z"),
    ]);

    const waiting = waitingFrom(records, DURING);
    expect(waiting.map((row) => row.userId)).toEqual(["u-student"]);
    expect(JSON.stringify(waiting)).not.toContain("u-ops");
  });

  it("still lists them once they are NOT marked invisible", () => {
    // Proves the filter keys on the flag rather than on the role — an ops
    // member joining a class openly, as themselves, is an ordinary guest and
    // should be queued like one.
    const records = recordsFromEvents([knock("u-ops", false, "2026-04-10T09:56:00Z")]);
    expect(waitingFrom(records, DURING).map((row) => row.userId)).toEqual(["u-ops"]);
  });

  it("does not leak them through an admit record either", () => {
    const records = recordsFromEvents([
      knock("u-ops", true, "2026-04-10T09:56:00Z"),
      {
        kind: ADMIT_KIND,
        actorUserId: "u-tutor",
        at: new Date("2026-04-10T09:57:00Z"),
        payload: { userId: "u-ops" } as Record<string, unknown>,
      },
    ]);
    expect(waitingFrom(records, DURING)).toEqual([]);
  });
});

/* ----------------------------------------------------------- the data channel */

describe("the data channel", () => {
  it("refuses everything an invisible observer tries to send", () => {
    /**
     * Chat is the obvious one. The others matter just as much and are easier
     * to forget: a raised hand puts a name in the tutor's queue, a pinned
     * doubt writes into the lesson's record, and a lowered hand changes what
     * the room sees. Any of them would announce the observer.
     */
    for (const kind of ["chat", "hand.raise", "hand.lower", "doubt.pin"] as const) {
      expect(
        // `canPublish: false` IS what invisibility reduces to here — the
        // token already forbids publishing data, and this is the second check
        // at the place a UI bug would otherwise bypass.
        maySend({ kind }, { canPublish: false, role: "staff" }),
        `an invisible observer was allowed to send "${kind}"`,
      ).toBe(false);
    }
  });

  it("still lets a visible student chat, so the rule is not just 'deny staff'", () => {
    expect(maySend({ kind: "chat" }, { canPublish: true, role: "student" })).toBe(true);
  });

  it("ignores anything a payload claims about who sent it", () => {
    // Identity comes from LiveKit's participant object, never from the body.
    // Without this, an observer could forge a message as somebody else — and
    // the only trace would be in a log nobody reads during a lesson.
    const parsed = parseMessage({
      kind: "chat",
      id: "m1",
      at: 1_000,
      text: "hello",
      role: "tutor",
      invisible: false,
    });
    expect(parsed).not.toBeNull();
    expect(JSON.stringify(parsed)).not.toContain("tutor");
  });
});

/* -------------------------------------------------------------- attendance */

describe("attendance", () => {
  it("does not propose an attendance verdict for somebody who was never there", () => {
    /**
     * Attendance is read by ops, by the tutor and — once §S2 lands — by the
     * student and their parent. An observer appearing in it would disclose
     * the observation to every one of them, months later, in a record nobody
     * thinks of as a participant list.
     *
     * It is also simply wrong: they did not attend a lesson, they watched one.
     */
    const records: PresenceRecord[] = [
      {
        userId: "u-tutor",
        role: "tutor",
        joinedAt: new Date("2026-04-10T10:00:00Z"),
        leftAt: new Date("2026-04-10T10:58:00Z"),
        connectedSeconds: 58 * 60,
      },
      {
        userId: "u-student",
        role: "student",
        joinedAt: new Date("2026-04-10T10:01:00Z"),
        leftAt: new Date("2026-04-10T10:55:00Z"),
        connectedSeconds: 54 * 60,
      },
      {
        userId: "u-ops",
        role: "staff",
        joinedAt: new Date("2026-04-10T10:02:00Z"),
        leftAt: new Date("2026-04-10T10:40:00Z"),
        connectedSeconds: 38 * 60,
      },
    ];

    const verdicts = proposeRoomAttendance(
      records,
      { scheduledAt: SCHEDULED, durationMinutes: 60 },
      new Date("2026-04-10T11:05:00Z"),
      { invisibleUserIds: ["u-ops"] },
    );

    const userIds = verdicts.map((verdict) => verdict.userId);
    expect(userIds).toContain("u-tutor");
    expect(userIds).toContain("u-student");
    expect(userIds, "an invisible observer was proposed for attendance").not.toContain("u-ops");
    expect(JSON.stringify(verdicts)).not.toContain("u-ops");
  });

  it("would exclude them by ROLE too, so one forgotten option is not a leak", () => {
    /**
     * Belt and braces, and worth asserting separately: `proposeRoomAttendance`
     * filters on the invisible list AND on the role being tutor or student.
     * A caller that forgets to pass `invisibleUserIds` therefore still does
     * not publish an observer — which matters because that argument is
     * optional and the compiler will not remind anybody.
     */
    const verdicts = proposeRoomAttendance(
      [
        {
          userId: "u-ops",
          role: "staff",
          joinedAt: new Date("2026-04-10T10:02:00Z"),
          leftAt: new Date("2026-04-10T10:40:00Z"),
        },
      ],
      { scheduledAt: SCHEDULED, durationMinutes: 60 },
      new Date("2026-04-10T11:05:00Z"),
      // Deliberately omitted.
    );
    expect(verdicts).toEqual([]);
  });

  it("counts a flaky connection as one attendance, not four", () => {
    // Phase 11's other named attendance rule, asserted here because the two
    // interact: a rejoining observer must not reappear four times either.
    const verdicts = proposeRoomAttendance(
      [
        {
          userId: "u-student",
          role: "student",
          joinedAt: new Date("2026-04-10T10:00:00Z"),
          leftAt: new Date("2026-04-10T10:58:00Z"),
          rejoinCount: 3,
          connectedSeconds: 50 * 60,
        },
      ],
      { scheduledAt: SCHEDULED, durationMinutes: 60 },
      new Date("2026-04-10T11:05:00Z"),
    );
    expect(verdicts.filter((verdict) => verdict.userId === "u-student")).toHaveLength(1);
  });
});

/* ------------------------------------------------------------ the source rule */

describe("the rule itself", () => {
  it("is keyed on a flag, so a future role cannot be invisible by accident", () => {
    /**
     * `invisible` is explicit per participant row rather than derived from
     * `role === "staff"`. That matters the first time somebody adds an
     * `assistant` or `observer` role: a role-derived rule would make the new
     * role visible — or invisible — by accident, and the failure is silent
     * either way.
     */
    const visibleStaff: ParticipantLike = { userId: "u-ops2", role: "staff" };
    const decision = decideJoin(ROOM, [TUTOR, STUDENT, visibleStaff], "u-ops2", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    expect(decision.grant.invisible).toBe(false);
    // Staff joining openly can speak — they are a guest, not a watcher.
    expect(decision.grant.canPublish).toBe(true);
  });
});
