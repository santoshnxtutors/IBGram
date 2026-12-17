import { describe, expect, it } from "vitest";

import {
  GOT_IT,
  MAX_DOUBT_LENGTH,
  type SignalRow,
  applyHand,
  encodeMessage,
  foldSignals,
  fromStudent,
  handQueue,
  isGotIt,
  mayPinDoubt,
  maySend,
  parseMessage,
  replayHands,
} from "../channel";

/**
 * The data channel's wire rules.
 *
 * This is the one layer of the Studio where input arrives from another
 * person's browser rather than from our own server, so every packet is
 * hostile until proved otherwise. It is also the layer §5.7.8 leans on: with
 * no recording, the chat transcript, the hand raises and the pinned doubts
 * are the evidence that answers a dispute.
 *
 * Three properties matter more than the rest:
 *
 *   - **Identity is never taken from the payload.** The SFU knows who sent a
 *     packet; the body is a claim. Trusting the body lets one student post a
 *     line as their tutor, into the transcript that settles disputes.
 *   - **Chat words never ride the wire.** The chat is the class's thread, and
 *     a `chat` packet is only "read the thread again". A packet that brings
 *     text along is a browser trying to BE the transcript.
 *   - **An observer sends nothing.** Their token forbids it and the SFU drops
 *     it, so this is the second check — at the place a UI bug would bypass.
 */

describe("parseMessage", () => {
  it("accepts a chat ping, which needs nothing but an id", () => {
    expect(parseMessage({ kind: "chat", id: "m1" })).toMatchObject({ kind: "chat", id: "m1" });
  });

  it("drops the text a chat ping carries, so a forged packet cannot put words in the transcript", () => {
    /**
     * The receiver re-reads the thread, whose rows the server wrote under the
     * sender the server knows. If a packet's text were rendered as well, one
     * student could make a line appear on everybody's screen in a voice the
     * thread never recorded — and the screen and the record would disagree.
     */
    const parsed = parseMessage({ kind: "chat", id: "m1", text: "I never said this" });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("text");
  });

  it("accepts a well-formed doubt", () => {
    const parsed = parseMessage({ kind: "doubt.pin", id: "d1", text: "is it the chain rule?" });
    expect(parsed).toMatchObject({ kind: "doubt.pin", id: "d1", text: "is it the chain rule?" });
  });

  it("stamps the RECEIVER's clock and ignores the sender's", () => {
    /**
     * A sender's clock can be wrong by hours or deliberately set. A transcript
     * ordered by it reads as nonsense — or as a tutor answering before the
     * question was asked, which is exactly the kind of thing a dispute turns
     * on.
     */
    const before = Date.now();
    const parsed = parseMessage({ kind: "doubt.pin", id: "m1", text: "hello", at: 0 });
    expect(parsed!.at).toBeGreaterThanOrEqual(before);
  });

  it("ignores any identity claimed in the payload", () => {
    // The parsed shape has no sender field at all, so there is nothing for a
    // caller to accidentally trust.
    const parsed = parseMessage({
      kind: "chat",
      id: "m1",
      text: "trust me",
      identity: "tutor-1",
      from: "tutor-1",
      sender: "tutor-1",
    });
    expect(parsed).not.toHaveProperty("identity");
    expect(parsed).not.toHaveProperty("from");
    expect(parsed).not.toHaveProperty("sender");
  });

  it("rejects an unknown kind", () => {
    expect(parseMessage({ kind: "moderation.end", id: "m1" })).toBeNull();
    expect(parseMessage({ kind: "__proto__", id: "m1" })).toBeNull();
  });

  it("rejects a message with no id", () => {
    expect(parseMessage({ kind: "chat", text: "hi" })).toBeNull();
  });

  it("rejects a doubt with empty or whitespace-only text", () => {
    // A doubt becomes homework; an empty one is a homework line with nothing on it.
    expect(parseMessage({ kind: "doubt.pin", id: "m1", text: "   " })).toBeNull();
    expect(parseMessage({ kind: "doubt.pin", id: "m1", text: "" })).toBeNull();
  });

  it("caps a long doubt rather than dropping it", () => {
    // Dropping would lose a genuine long question; truncating keeps it and
    // protects the reliable channel the lesson's signalling shares.
    const parsed = parseMessage({ kind: "doubt.pin", id: "m1", text: "x".repeat(5_000) });
    expect(parsed?.kind === "doubt.pin" && parsed.text).toHaveLength(MAX_DOUBT_LENGTH);
  });

  it("survives junk without throwing", () => {
    for (const junk of [null, undefined, 42, "chat", [], { kind: 7 }, { kind: "chat", id: 7 }]) {
      expect(() => parseMessage(junk)).not.toThrow();
      expect(parseMessage(junk)).toBeNull();
    }
  });

  it("needs no text for a hand", () => {
    expect(parseMessage({ kind: "hand.raise", id: "h1" })).toMatchObject({ kind: "hand.raise" });
    expect(parseMessage({ kind: "hand.lower", id: "h1" })).toMatchObject({ kind: "hand.lower" });
  });

  it("round-trips what encodeMessage produces", () => {
    const doubt = encodeMessage({ kind: "doubt.pin", id: "d1", text: "lost me at step 3" });
    expect(parseMessage(JSON.parse(doubt))).toMatchObject({ kind: "doubt.pin", text: "lost me at step 3" });
    const ping = encodeMessage({ kind: "chat", id: "m1" });
    expect(parseMessage(JSON.parse(ping))).toMatchObject({ kind: "chat", id: "m1" });
  });
});

describe("maySend", () => {
  it("lets a tutor and a student talk", () => {
    expect(maySend({ kind: "chat" }, { canPublish: true, role: "tutor" })).toBe(true);
    expect(maySend({ kind: "chat" }, { canPublish: true, role: "student" })).toBe(true);
  });

  it("silences an observer completely", () => {
    /**
     * A chat line is as much of an appearance in a lesson as a camera. An
     * observer who could type would turn a logged, accountable read into a
     * surprise presence in somebody's class.
     */
    for (const kind of ["chat", "hand.raise", "hand.lower", "doubt.pin"] as const) {
      expect(maySend({ kind }, { canPublish: false, role: "staff" })).toBe(false);
    }
  });

  it("lets the student pin a doubt, or the tutor on their behalf, and nobody else", () => {
    // Changed on purpose (audit item 107): the tutor used to be refused, so a
    // doubt the student said out loud instead of typing was lost. The stored
    // row carries the pinner's role, so a tutor-pinned doubt is never passed
    // off as the student's own words.
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "student" })).toBe(true);
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "tutor" })).toBe(true);
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "parent" })).toBe(false);
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "staff" })).toBe(false);
    expect(mayPinDoubt("observer")).toBe(false);
  });
});

describe("after a reload", () => {
  const row = (fields: Partial<SignalRow> & Pick<SignalRow, "kind" | "at">): SignalRow => ({
    id: `ev-${fields.at}`,
    actorUserId: "student-1",
    ...fields,
  });

  it("rebuilds the queue from the record, a tutor's 'done' included, in time order", () => {
    const { hands } = foldSignals([
      row({ kind: "hand.raise", at: 300, actorUserId: "student-2" }),
      row({ kind: "hand.raise", at: 100 }),
      row({ kind: "hand.clear", at: 200, actorUserId: "tutor-1", target: "student-1" }),
    ]);
    expect(handQueue(hands)).toEqual(["student-2"]);
  });

  it("keeps each doubt under the id it travelled with, so a live copy is not drawn twice", () => {
    const { doubts } = foldSignals([
      row({ kind: "doubt.pin", at: 100, text: "why is dx there?", clientId: "wire-1", role: "student" }),
      row({ kind: "doubt.pin", at: 200, text: "she asked about the limits", actorUserId: "tutor-1", role: "tutor" }),
      row({ kind: "doubt.pin", at: 300, text: "" }),
    ]);
    expect(doubts.map((d) => [d.id, d.identity, d.role])).toEqual([
      ["wire-1", "student-1", "student"],
      ["ev-200", "tutor-1", "tutor"],
    ]);
  });

  it("lays hands that moved while the record was read back on top, neither lost nor resurrected", () => {
    const kept = foldSignals([row({ kind: "hand.raise", at: 100 })]).hands;
    const hands = replayHands(kept, [
      { identity: "student-1", kind: "hand.lower", at: 150 },
      { identity: "student-2", kind: "hand.raise", at: 160 },
    ]);
    expect(handQueue(hands)).toEqual(["student-2"]);
  });
});

describe("hands", () => {
  const raise = (at: number) => ({ kind: "hand.raise" as const, at });
  const lower = (at: number) => ({ kind: "hand.lower" as const, at });

  it("raises and lowers", () => {
    let hands = applyHand(new Map(), "student-1", raise(100));
    expect(handQueue(hands)).toEqual(["student-1"]);
    hands = applyHand(hands, "student-1", lower(200));
    expect(handQueue(hands)).toEqual([]);
  });

  it("keeps the original raise time when somebody re-raises", () => {
    /**
     * The fairness rule. The queue is ordered by how long each person has
     * waited, so a duplicate raise — a double tap, or a reconnect replaying
     * its state — must not send them to the back.
     */
    let hands = applyHand(new Map(), "a", raise(100));
    hands = applyHand(hands, "b", raise(200));
    hands = applyHand(hands, "a", raise(300));

    expect(handQueue(hands)).toEqual(["a", "b"]);
  });

  it("orders the queue longest-waiting first", () => {
    let hands = applyHand(new Map(), "late", raise(300));
    hands = applyHand(hands, "early", raise(100));
    hands = applyHand(hands, "middle", raise(200));

    expect(handQueue(hands)).toEqual(["early", "middle", "late"]);
  });

  it("does not mutate the map it is given", () => {
    // The state is folded over a stream; mutating in place makes a React
    // render that compares by reference miss the change.
    const before = applyHand(new Map(), "a", raise(100));
    const after = applyHand(before, "b", raise(200));
    expect(before.size).toBe(1);
    expect(after.size).toBe(2);
  });

  it("ignores a lower for a hand that was never up", () => {
    expect(handQueue(applyHand(new Map(), "ghost", lower(100)))).toEqual([]);
  });
});

describe("a student's signals", () => {
  it("are a student's only by the role signed into the sender's token", () => {
    expect(fromStudent({ attributes: { role: "student" } })).toBe(true);
    const others: Parameters<typeof fromStudent>[0][] = [
      { attributes: { role: "parent" } },
      { attributes: { role: "tutor" } },
      { attributes: {} },
      {},
      null,
      undefined,
    ];
    for (const sender of others) expect(fromStudent(sender)).toBe(false);
  });

  it("say \"got it\" and nothing more, so a frame cannot carry words onto the tutor's screen", () => {
    expect(JSON.parse(GOT_IT)).toEqual({ kind: "got-it" });
    expect(isGotIt(JSON.parse(GOT_IT))).toBe(true);
    for (const raw of [null, "got-it", { kind: "got.it" }, { kind: "doubt.pin", text: "got-it" }]) {
      expect(isGotIt(raw)).toBe(false);
    }
  });

  it("send \"I'm lost\" as an ordinary doubt, which a student may pin and a parent may not", () => {
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "student" })).toBe(true);
    expect(maySend({ kind: "doubt.pin" }, { canPublish: true, role: "parent" })).toBe(false);
  });
});
