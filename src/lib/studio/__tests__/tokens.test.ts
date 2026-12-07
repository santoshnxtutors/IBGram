import { describe, expect, it } from "vitest";

import {
  DOORS_OPEN_MINUTES_BEFORE,
  GRACE_MINUTES_AFTER,
  TOKEN_TTL_SECONDS,
  claimsFor,
  decideJoin,
  doorsCloseAt,
  doorsOpenAt,
  tokenIsUsable,
  type ParticipantLike,
  type RoomLike,
} from "../tokens";

/**
 * The Studio's whole security model.
 *
 * §5.7 says of this file: "if one test in Phase 11 must never be deleted, it is
 * this one". A join token is a bearer credential handed to a browser, so it
 * will end up in a URL bar, a history file, a screenshot and a forwarded
 * message. Every assertion below is about what happens when it does.
 */

const SCHEDULED = new Date("2026-04-10T10:00:00Z");

const ROOM: RoomLike = {
  id: "room-1",
  status: "open",
  scheduledAt: SCHEDULED,
  durationMinutes: 60,
};

const TUTOR: ParticipantLike = { userId: "u-tutor", role: "tutor" };
/**
 * Admitted, because that is the state a student is in for almost every test
 * in this file — they are IN the lesson. The waiting room is now enforced in
 * the token (`needsAdmission` in tokens.ts), so a student fixture without
 * `admitted` is refused before any of the time, role or room rules are
 * reached, and every assertion below would be testing the lobby by accident.
 *
 * The gate itself is covered deliberately, in "the waiting room holds the
 * door" below.
 */
const STUDENT: ParticipantLike = { userId: "u-student", role: "student", admitted: true };
const OBSERVER: ParticipantLike = { userId: "u-ops", role: "staff", invisible: true };

const PEOPLE = [TUTOR, STUDENT, OBSERVER];

/** Inside the join window: five minutes after the start. */
const DURING = new Date("2026-04-10T10:05:00Z");

describe("who gets in", () => {
  it("lets a participant in during the class", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.grant.roomId).toBe("room-1");
    expect(decision.grant.userId).toBe("u-student");
    expect(decision.grant.role).toBe("student");
  });

  it("refuses somebody who is not in the class", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-stranger", DURING);

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("not-a-participant");
  });

  it("checks identity BEFORE time, so a stranger learns nothing", () => {
    /**
     * Probing a room id must not reveal that the room exists or when it runs.
     * If time were checked first, a stranger asking at 09:00 would be told
     * "this class has not opened yet" — which confirms both. The answer is the
     * same whatever the clock says.
     */
    const early = new Date("2026-04-10T08:00:00Z");
    const late = new Date("2026-04-11T08:00:00Z");

    for (const when of [early, DURING, late]) {
      const decision = decideJoin(ROOM, PEOPLE, "u-stranger", when);
      expect(decision.ok).toBe(false);
      if (decision.ok) return;
      expect(decision.reason, `leaked timing at ${when.toISOString()}`).toBe("not-a-participant");
    }
  });

  it("lets somebody who LEFT come back — leaving is not a lockout", () => {
    /**
     * This asserted the opposite, and the opposite was a serious bug.
     *
     * `leaveStudio` sets `leftAt` on ANY exit, so refusing on it meant a tutor
     * who pressed "Leave" to refill a glass of water, or mis-tapped it on a
     * phone, could never re-enter a lesson a family had paid for. The refusal
     * even told them "you left this class", which reads as a rule rather than
     * the accident it was.
     *
     * Rejoining is the ordinary case: `joinStudio` counts rejoins rather than
     * creating a second participant row, precisely because connections drop.
     */
    const cameBack = [{ ...STUDENT, leftAt: new Date("2026-04-10T10:03:00Z") }, TUTOR];
    const decision = decideJoin(ROOM, cameBack, "u-student", DURING);

    expect(decision.ok).toBe(true);
  });

  it("refuses somebody a moderator REMOVED, so 'remove' actually removes", () => {
    // The flag that genuinely bars a rejoin. Without it, removal is a
    // suggestion: the removed person returns with the link they already hold.
    const removed = [{ ...STUDENT, removed: true }, TUTOR];
    const decision = decideJoin(ROOM, removed, "u-student", DURING);

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("left-the-room");
  });

  it("keeps the two apart: left AND removed is still a refusal", () => {
    // A removed person also has `leftAt` set, because removal ends presence.
    // The refusal must come from `removed`, not from the timestamp.
    const both = [{ ...STUDENT, leftAt: new Date("2026-04-10T10:03:00Z"), removed: true }, TUTOR];
    expect(decideJoin(ROOM, both, "u-student", DURING).ok).toBe(false);
  });

  it("refuses a role it does not recognise rather than guessing", () => {
    // A role nobody anticipated must not fall through to a default with
    // publish rights. Failing closed on an unknown role costs one refused
    // join; failing open puts an unknown party in a child's lesson.
    const odd = [{ userId: "u-x", role: "superuser" }];
    const decision = decideJoin(ROOM, odd, "u-x", DURING);

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("unknown-role");
  });
});

describe("the join window", () => {
  it("opens ten minutes before, matching what both dashboards promise", () => {
    expect(doorsOpenAt(ROOM).toISOString()).toBe("2026-04-10T09:50:00.000Z");
    expect(DOORS_OPEN_MINUTES_BEFORE).toBe(10);
  });

  it("refuses a join one minute before the doors open", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-student", new Date("2026-04-10T09:49:00Z"));
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("too-early");
  });

  it("allows a join exactly as the doors open", () => {
    // The boundary, asserted on the open side. An off-by-one here is a tutor
    // staring at a refusal while the clock says it is time.
    expect(decideJoin(ROOM, PEOPLE, "u-tutor", doorsOpenAt(ROOM)).ok).toBe(true);
  });

  it("gives a grace period after the end, because classes overrun", () => {
    expect(doorsCloseAt(ROOM).toISOString()).toBe("2026-04-10T11:15:00.000Z");
    expect(GRACE_MINUTES_AFTER).toBe(15);
    expect(decideJoin(ROOM, PEOPLE, "u-tutor", new Date("2026-04-10T11:10:00Z")).ok).toBe(true);
  });

  it("closes the room after the grace period, so it is not a hangout", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-student", new Date("2026-04-10T11:16:00Z"));
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("too-late");
  });

  it("refuses everybody once the tutor has ended the class", () => {
    const ended = { ...ROOM, status: "ended" };
    const decision = decideJoin(ended, PEOPLE, "u-student", DURING);

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("room-ended");
  });

  it("treats a nonsense duration as zero rather than throwing", () => {
    // A bad row must not take the room down. Zero duration still leaves the
    // grace period, so a class with a corrupt duration is joinable briefly
    // rather than not at all.
    const odd = { ...ROOM, durationMinutes: Number.NaN };
    expect(doorsCloseAt(odd).toISOString()).toBe("2026-04-10T10:15:00.000Z");
  });
});

describe("what the grant permits", () => {
  it("lets the tutor moderate", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-tutor", DURING);
    expect(decision.ok && decision.grant.canModerate).toBe(true);
    expect(decision.ok && decision.grant.canPublish).toBe(true);
  });

  it("does not let a student moderate", () => {
    // A student's token must not open a tutor's controls. The claim is signed,
    // so the far end never has to ask the browser what role it is.
    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);
    expect(decision.ok && decision.grant.canModerate).toBe(false);
    expect(decision.ok && decision.grant.canPublish).toBe(true);
  });

  it("never lets an invisible observer publish", () => {
    /**
     * The privacy rule, and it is not a UI preference. A publishing observer
     * appears in the room they are supposed to be invisible in — turning a
     * logged, accountable read into a surprise presence in somebody's lesson.
     */
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.grant.canPublish).toBe(false);
    expect(decision.grant.invisible).toBe(true);
  });

  it("never lets an invisible observer moderate", () => {
    /**
     * Watching and acting are different powers. An invisible participant who
     * could mute or remove somebody would be acting on a room that cannot see
     * them. Ops who genuinely need to intervene join visibly — a deliberate
     * act with its own audit row.
     */
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);
    expect(decision.ok && decision.grant.canModerate).toBe(false);
  });

  it("does not let visible staff moderate either", () => {
    // Moderation is the tutor's, not every staff member's. Staff reach a room
    // to observe or help; ending somebody's class is a different authority.
    const visibleStaff = [{ userId: "u-ops2", role: "staff" }];
    const decision = decideJoin(ROOM, visibleStaff, "u-ops2", DURING);
    expect(decision.ok && decision.grant.canModerate).toBe(false);
  });
});

describe("the token itself", () => {
  it("expires in minutes, not hours", () => {
    /**
     * It will end up in a URL bar, a history file and a forwarded message.
     * Five minutes is long enough for a slow load and a retry, short enough
     * that a pasted link is already dead. Reissuing is free.
     */
    expect(TOKEN_TTL_SECONDS).toBe(300);

    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    expect(claims.exp - claims.iat).toBe(300);
  });

  it("is bound to one room, so it cannot open another", () => {
    /**
     * The difference between a key to a door and a key to the building. A
     * perfectly valid signature for room A must not admit anybody to room B.
     */
    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    expect(tokenIsUsable(claims, "room-1", DURING)).toBe(true);
    expect(tokenIsUsable(claims, "room-2", DURING), "a token opened another room").toBe(false);
  });

  it("is bound to one person", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);
    expect(decision.ok && claimsFor(decision.grant, DURING).sub).toBe("u-student");
  });

  it("cannot be replayed after it expires", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-student", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    const later = new Date(DURING.getTime() + (TOKEN_TTL_SECONDS + 1) * 1000);

    expect(tokenIsUsable(claims, "room-1", later)).toBe(false);
  });

  it("carries the role as a signed claim, not a request", () => {
    // The far end reads the role from the token rather than asking the client
    // what it is. A browser that claims to be a tutor is a browser, not a
    // tutor.
    const decision = decideJoin(ROOM, PEOPLE, "u-ops", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    expect(claims.role).toBe("staff");
    expect(claims.canPublish).toBe(false);
    expect(claims.canModerate).toBe(false);
  });
});

describe("the order the refusals are checked in", () => {
  /**
   * One of these refusals is transient and the rest are final, and that is
   * the whole reason the order matters.
   *
   * `waiting-for-admission` opens a page that knocks and waits for a door.
   * Every other refusal here is a closed door with nobody behind it. Checking
   * admission FIRST — which reads more naturally, and is how it was written
   * at first — sends a student who missed a class by four hours to a waiting
   * room for a tutor who went home. They would knock into an empty room until
   * they gave up, being told the opposite of what was true.
   *
   * These three assertions are the whole guard. They look trivial; the bug
   * they prevent is a child waiting alone in front of a wrong sentence.
   */
  const unadmitted = { ...STUDENT, admitted: false };

  it("tells a student the class ENDED rather than making them wait at it", () => {
    const decision = decideJoin(
      { ...ROOM, status: "ended" },
      [TUTOR, unadmitted],
      unadmitted.userId,
      new Date(ROOM.scheduledAt),
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("room-ended");
  });

  it("tells a student they are TOO LATE rather than making them wait", () => {
    const decision = decideJoin(
      ROOM,
      [TUTOR, unadmitted],
      unadmitted.userId,
      new Date(ROOM.scheduledAt.getTime() + 6 * 60 * 60_000),
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("too-late");
  });

  it("tells a student they are TOO EARLY rather than making them wait", () => {
    // Before the doors open there is no queue to be in; "come back at 4:20"
    // is a better answer than a spinner that cannot resolve for hours.
    const decision = decideJoin(
      ROOM,
      [TUTOR, unadmitted],
      unadmitted.userId,
      new Date(ROOM.scheduledAt.getTime() - 6 * 60 * 60_000),
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("too-early");
  });

  it("still holds the door inside the window, which is the only time it should", () => {
    const decision = decideJoin(ROOM, [TUTOR, unadmitted], unadmitted.userId, ROOM.scheduledAt);
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.reason).toBe("waiting-for-admission");
  });
});
