import { describe, expect, it } from "vitest";

import { applyHand, handQueue } from "../channel";
import {
  encodeModeration,
  fromTutor,
  mayLowerHandOf,
  mayMute,
  maySpotlight,
  nextSpotlight,
  parseModeration,
  STAGE_VIEWS,
  spotlightStage,
} from "../moderation";

/**
 * Who may do what to whom in a classroom.
 *
 * The rule the rest of this file exists for: **a student can never mute the
 * tutor.** It is tested from several directions because it is the one failure
 * that turns a lesson into something a parent complains about, and because a
 * UI bug, a forged packet and a probed server action are three different ways
 * to attempt it.
 */

const tutor = { identity: "t1", role: "tutor", canModerate: true };
const student = { identity: "s1", role: "student", canModerate: false };
/** A student whose client has lied to itself — or to us — about its claims. */
const forgedStudent = { identity: "s1", role: "student", canModerate: true };
/** Ops, watching. `decideJoin` gives staff `canModerate: false` deliberately. */
const observer = { identity: "ops1", role: "staff", canModerate: false };

describe("a student can never mute the tutor", () => {
  it("refuses a student muting the tutor", () => {
    expect(mayMute(student, { identity: "t1", role: "tutor" })).toBe(false);
  });

  it("refuses even when the student's client claims it may moderate", () => {
    // Two independent clauses: the claim is not enough, the role is checked too.
    expect(mayMute(forgedStudent, { identity: "t1", role: "tutor" })).toBe(false);
  });

  it("refuses a student muting the tutor even when the target's role is unknown", () => {
    // A browser is not told anybody's role, so the client-side call passes no
    // role. The actor-side rule still refuses every student, whatever the target.
    expect(mayMute(forgedStudent, { identity: "t1" })).toBe(false);
  });

  it("refuses a student muting another student", () => {
    expect(mayMute(forgedStudent, { identity: "s2", role: "student" })).toBe(false);
  });
});

describe("who may mute", () => {
  it("the tutor may mute a student", () => {
    expect(mayMute(tutor, { identity: "s1", role: "student" })).toBe(true);
  });

  it("the tutor may mute a target whose role the client does not know", () => {
    // The server knows it, from `StudioParticipant`, and refuses there. The
    // client renders the button rather than pretending to a role it was not told.
    expect(mayMute(tutor, { identity: "s1" })).toBe(true);
  });

  it("nobody mutes a tutor — not even another tutor in a co-taught class", () => {
    expect(mayMute({ identity: "t2", role: "tutor", canModerate: true }, { identity: "t1", role: "tutor" }))
      .toBe(false);
  });

  it("an invisible observer may not mute, because watching is not acting", () => {
    expect(mayMute(observer, { identity: "s1", role: "student" })).toBe(false);
  });

  it("muting yourself is the microphone button, not a moderation action", () => {
    expect(mayMute(tutor, { identity: "t1", role: "tutor" })).toBe(false);
  });

  it("refuses an empty target", () => {
    expect(mayMute(tutor, { identity: "" })).toBe(false);
  });
});

describe("who may spotlight", () => {
  it("the tutor may", () => {
    expect(maySpotlight(tutor)).toBe(true);
  });

  it("a student may not move the whole class's attention onto a chosen peer", () => {
    expect(maySpotlight(student)).toBe(false);
    expect(maySpotlight(forgedStudent)).toBe(false);
  });

  it("an observer may not", () => {
    expect(maySpotlight(observer)).toBe(false);
  });
});

describe("the main tile", () => {
  const peers = [
    { identity: "t1", name: "You" },
    { identity: "s1", name: "Amelia" },
  ];

  it("shows the spotlit participant", () => {
    expect(spotlightStage("s1", peers, peers[0])?.name).toBe("Amelia");
  });

  it("falls back when nobody is spotlit", () => {
    expect(spotlightStage(null, peers, peers[0])?.name).toBe("You");
  });

  it("falls back when the spotlit person has left, rather than showing an empty tile", () => {
    expect(spotlightStage("gone", peers, peers[0])?.name).toBe("You");
  });

  it("survives an empty room", () => {
    expect(spotlightStage("s1", [], null)).toBeNull();
  });

  it("pressing the same person again clears the spotlight", () => {
    expect(nextSpotlight("s1", "s1")).toBeNull();
    expect(nextSpotlight("s1", "s2")).toBe("s2");
    expect(nextSpotlight(null, "s1")).toBe("s1");
    expect(nextSpotlight("s1", null)).toBeNull();
  });
});

describe("lowering somebody else's hand", () => {
  it("is a moderation act, refused to a student", () => {
    expect(mayLowerHandOf(student, { identity: "s2" })).toBe(false);
  });

  it("is allowed to the tutor", () => {
    expect(mayLowerHandOf(tutor, { identity: "s1" })).toBe(true);
  });

  it("reuses applyHand, keyed on the target rather than the sender", () => {
    // The whole difference between raising and being lowered: `channel.ts`
    // keys a raise on whoever sent it, and a clear on whoever it names.
    let hands = applyHand(new Map(), "s1", { kind: "hand.raise", at: 1_000 });
    hands = applyHand(hands, "s2", { kind: "hand.raise", at: 2_000 });
    expect(handQueue(hands)).toEqual(["s1", "s2"]);

    const cleared = applyHand(hands, "s1", { kind: "hand.lower", at: 3_000 });
    expect(handQueue(cleared)).toEqual(["s2"]);
  });

  it("keeps the queue in raise order, so re-raising does not jump the queue", () => {
    let hands = applyHand(new Map(), "s2", { kind: "hand.raise", at: 1_000 });
    hands = applyHand(hands, "s1", { kind: "hand.raise", at: 2_000 });
    hands = applyHand(hands, "s2", { kind: "hand.raise", at: 9_000 });
    expect(handQueue(hands)).toEqual(["s2", "s1"]);
  });
});

describe("whose packet it is", () => {
  it("trusts the role LiveKit carries for the sender, and nothing else", () => {
    expect(fromTutor({ attributes: { role: "tutor" } })).toBe(true);
    // A student, a sender with no signed role, and a server packet (no sender).
    expect(fromTutor({ attributes: { role: "student" } })).toBe(false);
    expect(fromTutor({ attributes: {} })).toBe(false);
    expect(fromTutor({})).toBe(false);
    expect(fromTutor(undefined)).toBe(false);
  });
});

describe("a malformed packet is dropped, never thrown", () => {
  it("rejects a non-object and an unknown kind", () => {
    for (const raw of [null, 7, "spotlight", [], {}, { kind: "moderation.mute", target: "s1" }]) {
      expect(parseModeration(raw)).toBeNull();
    }
  });

  it("never carries a mute over the data channel", () => {
    // `livekit-client` cannot mute somebody else — `setEnabled(false)` only
    // stops the track reaching the caller. A mute crossing this topic would be
    // a UI claiming a moderation action that did not happen, so the wire has
    // no such message and the server does the muting.
    expect(parseModeration({ kind: "mute", target: "s1" })).toBeNull();
  });

  it("reads a spotlight, and treats an empty target as clearing it", () => {
    expect(parseModeration({ kind: "spotlight", target: "s1" })).toEqual({ kind: "spotlight", target: "s1" });
    expect(parseModeration({ kind: "spotlight", target: "" })).toEqual({ kind: "spotlight", target: null });
    expect(parseModeration({ kind: "spotlight" })).toEqual({ kind: "spotlight", target: null });
  });

  it("requires a target to clear a hand", () => {
    expect(parseModeration({ kind: "hand.clear" })).toBeNull();
    expect(parseModeration({ kind: "hand.clear", target: "  s1  " })).toEqual({
      kind: "hand.clear",
      target: "s1",
    });
  });

  it("caps a long target rather than refusing it", () => {
    expect(parseModeration({ kind: "hand.clear", target: "x".repeat(400) })).toEqual({
      kind: "hand.clear",
      target: "x".repeat(64),
    });
  });

  it("ignores anything the body claims about the sender", () => {
    expect(
      parseModeration({ kind: "spotlight", target: "s1", role: "tutor", canModerate: true, identity: "t1" }),
    ).toEqual({ kind: "spotlight", target: "s1" });
  });

  it("round-trips through the wire", () => {
    const message = { kind: "spotlight", target: "s1" } as const;
    expect(parseModeration(JSON.parse(encodeModeration(message)))).toEqual(message);
  });

  it("reads the tab the tutor is on, and drops one this page does not have", () => {
    for (const view of STAGE_VIEWS) {
      expect(parseModeration(JSON.parse(encodeModeration({ kind: "stage", view })))).toEqual({ kind: "stage", view });
    }
    for (const view of ["payments", "", null, 1, ["board"]]) expect(parseModeration({ kind: "stage", view })).toBeNull();
    expect(parseModeration({ kind: "stage" })).toBeNull();
  });
});
