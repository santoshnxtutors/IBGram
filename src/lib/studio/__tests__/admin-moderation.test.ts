import { describe, expect, it } from "vitest";

import {
  MODERATION_ACTIONS,
  MODERATION_AUDIT,
  MODERATION_EVENT,
  MODERATION_SHAPE,
  checkModeration,
  moderationEventPayload,
  roomNoticeFor,
} from "../admin-moderation";

/**
 * Ops reaching into a live lesson between a tutor and a child.
 *
 * Three of these four actions cannot be undone by the people they happen to: a
 * removed student is out of a lesson their family paid for, an ended class
 * cannot be reopened, and an erased board is the only record of what was
 * taught because nothing is recorded. Each is occasionally the right thing to
 * do — a stranger in a room, a safeguarding incident, a class that has gone
 * wrong — and what makes any of them survivable afterwards is the record.
 *
 * So the tests that matter here are not the happy paths. They are:
 *
 *   - a reason cannot be skipped, or whitespaced past;
 *   - permission is checked FIRST, so the refusal cannot be used to probe;
 *   - the operator's private reason never reaches the room.
 */

const OK = {
  action: "remove" as const,
  reason: "Unknown adult joined the room and would not identify themselves.",
  canModerate: true,
  targetUserId: "u-student",
  actorUserId: "u-ops",
};

describe("permission", () => {
  it("refuses somebody without studio.moderate", () => {
    const result = checkModeration({ ...OK, canModerate: false });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("not-permitted");
  });

  it("checks permission BEFORE anything else, so the refusal is not an oracle", () => {
    /**
     * Every other refusal tells you something true about the request: that the
     * action exists, that the room is live, that the target is real. Checked
     * in any other order, somebody without the capability could vary one field
     * at a time and read the refusals back as answers.
     *
     * Here the request is wrong in four ways at once — unknown action, no
     * reason, no target, self-target — and the answer is still the one that
     * tells them nothing.
     */
    const result = checkModeration({
      action: "obliterate",
      reason: "",
      canModerate: false,
      targetUserId: "",
      actorUserId: "u-ops",
      roomStatus: "ended",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("not-permitted");
  });
});

describe("the reason", () => {
  it("cannot be omitted", () => {
    for (const reason of [undefined, null, ""]) {
      const result = checkModeration({ ...OK, reason });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.refusal).toBe("no-reason");
    }
  });

  it("cannot be whitespace", () => {
    // The commonest way a required field becomes optional in practice.
    const result = checkModeration({ ...OK, reason: "   \n\t  " });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("no-reason");
  });

  it("cannot be a single character on an irreversible action", () => {
    // "x" satisfies "a reason was given" and tells the next reader nothing.
    for (const action of ["remove", "end", "erase"] as const) {
      const result = checkModeration({ ...OK, action, reason: "x" });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.refusal).toBe("reason-too-short");
    }
  });

  it("is lenient on a mute, which is routine and reversible", () => {
    /**
     * Deliberately asymmetric. Demanding a paragraph to mute a noisy
     * microphone is how an operator learns to type "aaa" into every reason
     * box — and that habit then devalues the reason on the three actions
     * where it is the whole point.
     */
    const result = checkModeration({ ...OK, action: "mute", reason: "mic feedback" });
    expect(result.ok).toBe(true);
  });

  it("is trimmed before it is recorded", () => {
    const result = checkModeration({ ...OK, reason: "  Safeguarding concern raised by the tutor.  " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reason).toBe("Safeguarding concern raised by the tutor.");
  });
});

describe("the target", () => {
  it("is required for an action that acts on one person", () => {
    for (const action of ["mute", "remove"] as const) {
      const result = checkModeration({ ...OK, action, targetUserId: "  " });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.refusal).toBe("no-target");
    }
  });

  it("is not required for an action on the whole room", () => {
    for (const action of ["end", "erase"] as const) {
      const result = checkModeration({ ...OK, action, targetUserId: null });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      // And it is nulled rather than carried, so a stale value from a form
      // cannot be audited as though somebody was singled out.
      expect(result.targetUserId).toBeNull();
    }
  });

  it("is never the operator themselves", () => {
    /**
     * Not a joke case. An operator with two rooms open in two tabs is one
     * misclick from removing their own observer session and losing the room
     * they were watching — and a self-mute through the moderation path leaves
     * an audit entry that reads like a disciplinary action.
     */
    const result = checkModeration({ ...OK, targetUserId: "u-ops" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("self-target");
  });
});

describe("ending a class", () => {
  it("refuses a room that has already ended", () => {
    // Harmless to do twice, but a second ending makes the timeline lie about
    // when the lesson actually stopped.
    const result = checkModeration({ ...OK, action: "end", roomStatus: "ended" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("room-already-ended");
  });

  it("allows it on a live room", () => {
    expect(checkModeration({ ...OK, action: "end", roomStatus: "open" }).ok).toBe(true);
  });
});

describe("an unknown action", () => {
  it("is refused rather than guessed at", () => {
    const result = checkModeration({ ...OK, action: "kick" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal).toBe("unknown-action");
  });
});

describe("what gets written", () => {
  it("records the reason in the room's own timeline, not just the audit log", () => {
    /**
     * Both, on purpose. The audit log answers "who did this, under whose name,
     * from which IP" and lives behind a capability. The room event lives
     * beside the joins and the board snapshots, and is what makes the lesson's
     * history legible — a class that stops at 16:52 with no event looks like a
     * crash, which is exactly what the tutor will report it as.
     */
    const payload = moderationEventPayload({
      action: "end",
      reason: "Safeguarding concern raised by the tutor.",
      targetUserId: null,
      actorUserId: "u-ops",
    });
    expect(payload.reason).toBe("Safeguarding concern raised by the tutor.");
    expect(payload.by).toBe("u-ops");
    expect(payload.recoverable).toBe(false);
    expect(payload.targetUserId).toBeUndefined();
  });

  it("gives every action a distinct audit verb and event kind", () => {
    // Two actions sharing a kind makes the trail unreadable at the one moment
    // somebody needs to read it.
    const verbs = MODERATION_ACTIONS.map((action) => MODERATION_AUDIT[action]);
    const kinds = MODERATION_ACTIONS.map((action) => MODERATION_EVENT[action]);
    expect(new Set(verbs).size).toBe(MODERATION_ACTIONS.length);
    expect(new Set(kinds).size).toBe(MODERATION_ACTIONS.length);
  });
});

describe("what the room is told", () => {
  it("never shows the operator's reason to the people in the lesson", () => {
    /**
     * The reason is written for the audit trail. It may name a safeguarding
     * concern, a third party, or a suspicion that is not yet a fact — none of
     * which belongs on a thirteen-year-old's screen, and all of which would
     * be defamatory if it were wrong.
     */
    const reason = "Tutor suspected of sharing a personal number with the student.";
    for (const action of MODERATION_ACTIONS) {
      expect(roomNoticeFor(action)).not.toContain(reason);
      expect(roomNoticeFor(action).toLowerCase()).not.toContain("suspect");
    }
  });

  it("still says who did it and what happens next", () => {
    // Silence is worse than a short sentence: a lesson that stops with no
    // explanation is the version a parent phones about.
    for (const action of MODERATION_ACTIONS) {
      expect(roomNoticeFor(action)).toMatch(/IBGram/);
    }
    expect(roomNoticeFor("end")).toMatch(/nothing you have paid for is lost/i);
    expect(roomNoticeFor("mute")).toMatch(/turn it back on/i);
  });
});

describe("the shapes", () => {
  it("marks only muting as recoverable", () => {
    expect(MODERATION_SHAPE.mute.recoverable).toBe(true);
    for (const action of ["remove", "end", "erase"] as const) {
      expect(MODERATION_SHAPE[action].recoverable).toBe(false);
    }
  });

  it("states a consequence for each, in words an operator can act on", () => {
    for (const action of MODERATION_ACTIONS) {
      // Short consequences are the ones nobody reads, and this is the text
      // shown directly above the box where they sign their name to it.
      expect(MODERATION_SHAPE[action].consequence.length).toBeGreaterThan(30);
    }
  });
});
