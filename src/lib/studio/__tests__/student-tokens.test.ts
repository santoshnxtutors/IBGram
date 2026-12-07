import { describe, expect, it } from "vitest";

import {
  claimsFor,
  decideJoin,
  doorsCloseAt,
  tokenIsUsable,
  type ParticipantLike,
  type RoomLike,
} from "../tokens";

/**
 * The student's side of the token rules (studentplan §S7): what a student's
 * grant can never carry, whose it is, and that a fresh token does not reopen
 * a closed door.
 */

const SCHEDULED = new Date("2026-04-10T10:00:00Z");
const ROOM: RoomLike = { id: "room-1", status: "open", scheduledAt: SCHEDULED, durationMinutes: 60 };
const TUTOR: ParticipantLike = { userId: "u-tutor", role: "tutor" };
const STUDENT_A: ParticipantLike = { userId: "u-a", role: "student", admitted: true };
const PEOPLE = [TUTOR, STUDENT_A];
const DURING = new Date("2026-04-10T10:05:00Z");

describe("a student's token", () => {
  it("never carries the tutor role or moderation", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-a", DURING);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const claims = claimsFor(decision.grant, DURING);
    expect(claims.role).toBe("student");
    expect(claims.canModerate).toBe(false);
    expect(decision.grant.canModerate).toBe(false);
  });

  it("is student A's: it names A, and student B is refused a token of their own", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-a", DURING);
    if (!decision.ok) throw new Error("A should be let in");
    expect(claimsFor(decision.grant, DURING).sub).toBe("u-a");

    const b = decideJoin(ROOM, PEOPLE, "u-b", DURING);
    expect(b).toEqual({ ok: false, reason: "not-a-participant" });
  });

  it("does not reopen the door after it closes, even while still fresh", () => {
    const close = doorsCloseAt(ROOM);
    const justBefore = new Date(close.getTime() - 60_000);
    const decision = decideJoin(ROOM, PEOPLE, "u-a", justBefore);
    if (!decision.ok) throw new Error("A should be let in before close");
    const claims = claimsFor(decision.grant, justBefore);

    const after = new Date(close.getTime() + 1_000);
    // The token itself has not expired yet…
    expect(tokenIsUsable(claims, ROOM.id, after)).toBe(true);
    // …but the join that would use it is refused.
    expect(decideJoin(ROOM, PEOPLE, "u-a", after)).toEqual({ ok: false, reason: "too-late" });
  });

  it("does not open a different room", () => {
    const decision = decideJoin(ROOM, PEOPLE, "u-a", DURING);
    if (!decision.ok) throw new Error("A should be let in");
    expect(tokenIsUsable(claimsFor(decision.grant, DURING), "room-2", DURING)).toBe(false);
  });
});
