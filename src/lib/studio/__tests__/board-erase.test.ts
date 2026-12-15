import { describe, expect, it } from "vitest";

import {
  type BoardElement,
  MAX_NOTICE_LENGTH,
  changedSince,
  erased,
  eraseFrame,
  forSnapshot,
  mayModerate,
  noticeFrame,
  parseBoardFrame,
  reconcile,
} from "../board";

/**
 * Erasing a board from the admin console.
 *
 * The bug this file is the check for: "erase the board" deleted the
 * `board.snapshot` rows and nothing else. The strokes were still in every
 * connected browser, `Board.tsx` writes a snapshot every thirty seconds from
 * whatever it is holding, and so the next tick wrote the erased board straight
 * back into the rows the operator had just deleted. The console reported
 * success, the audit entry said the board was cleared, and the board was not
 * cleared — on anybody's screen or in the database.
 *
 * Two things had to be true to fix it, and both are asserted here:
 *
 *   1. there is a frame the SERVER can send that the clients act on, and it
 *      cannot be forged into something it is not by the browser on the other
 *      end of the channel;
 *   2. clearing is an EDIT — a tombstone per element — not an absence, so the
 *      next snapshot records an empty board and a peer holding a stale copy
 *      cannot restore it through the catch-up path.
 */

const el = (id: string, version: number, nonce = 1, rest: Partial<BoardElement> = {}): BoardElement => ({
  id,
  version,
  versionNonce: nonce,
  ...rest,
});

describe("parseBoardFrame", () => {
  it("reads a page's strokes with the page they belong to, and drops a frame naming no usable page", () => {
    expect(parseBoardFrame({ page: "page-2", elements: [el("a", 1), 7] })).toEqual({
      kind: "elements",
      page: "page-2",
      elements: [el("a", 1)],
    });
    // Filing these under whatever page is open is the bug the page id fixes.
    expect(parseBoardFrame({ elements: [el("a", 1)] })).toBeNull();
    expect(parseBoardFrame({ page: "", elements: [el("a", 1)] })).toBeNull();
    expect(parseBoardFrame({ page: "x".repeat(65), elements: [el("a", 1)] })).toBeNull();
    expect(parseBoardFrame({ page: "page-2", elements: [] })).toBeNull();
  });

  it("reads an element batch, which is also an object", () => {
    /**
     * The ordering trap that made this function worth extracting. An array IS
     * an object, so a classifier that checks `typeof raw === "object"` first
     * reads every stroke as a malformed control frame and drops the lesson's
     * drawing in silence.
     */
    const frame = parseBoardFrame([el("a", 1), el("b", 2)]);
    expect(frame).toEqual({ kind: "elements", elements: [el("a", 1), el("b", 2)] });
  });

  it("reads a catch-up request", () => {
    expect(parseBoardFrame({ catchUp: true })).toEqual({ kind: "catch-up" });
  });

  it("drops junk entries without losing the real strokes beside them", () => {
    /**
     * Every frame arrives from another browser, so an entry without an `id`
     * or a `version` must not reach `reconcile` — it would be filed under
     * `undefined` and compared against `NaN`. But failing the whole batch is
     * the more expensive mistake of the two: that is a packet of real strokes
     * vanishing from a lesson because one entry was malformed.
     */
    const frame = parseBoardFrame([el("real", 3), 7, null, { id: "", version: 1 }, { id: "no-version" }]);
    expect(frame).toEqual({ kind: "elements", elements: [el("real", 3)] });
  });

  it("drops an iframe element, which Excalidraw would run as a scripted page", () => {
    // Any participant can publish on the board topic. Excalidraw renders an
    // `iframe` element's generationData.html as a srcdoc with scripts and forms
    // allowed, so one of these is a phishing page on the other person's board.
    const iframe = {
      id: "x",
      version: 1,
      versionNonce: 1,
      type: "iframe",
      customData: { generationData: { status: "done", html: "<script></script>" } },
    };
    expect(parseBoardFrame([iframe])).toBeNull();
    expect(parseBoardFrame([el("real", 3), iframe])).toEqual({ kind: "elements", elements: [el("real", 3)] });
  });

  it("refuses anything that is not a frame", () => {
    expect(parseBoardFrame(null)).toBeNull();
    expect(parseBoardFrame("board.erase")).toBeNull();
    expect(parseBoardFrame([])).toBeNull();
    expect(parseBoardFrame({ kind: "board.snapshot" })).toBeNull();
    // `catchUp` is checked for `true`, not for truthiness: a frame carrying
    // the string "false" must not ask the room to republish its scene.
    expect(parseBoardFrame({ catchUp: "false" })).toBeNull();
  });

  it("round-trips the erase frame the server sends", () => {
    const frame = parseBoardFrame(JSON.parse(eraseFrame("The board was cleared by the IBGram team.")));
    expect(frame).toEqual({
      kind: "erase",
      notice: "The board was cleared by the IBGram team.",
    });
  });

  it("round-trips a notice, which is a different kind from an erase", () => {
    /**
     * A mute and an erase both reach the room on this channel, and they must
     * not be the same frame: a muted microphone that also wiped the board
     * would destroy the lesson's only record as a side effect of turning
     * somebody's mic off.
     */
    const frame = parseBoardFrame(JSON.parse(noticeFrame("Your microphone was turned off.")));
    expect(frame).toEqual({ kind: "notice", notice: "Your microphone was turned off." });
  });

  it("still erases when the notice is missing or empty", () => {
    // The clearing is the point; the sentence is a courtesy. An erase frame
    // that arrived without one must not be dropped as malformed.
    expect(parseBoardFrame({ kind: "board.erase" })).toEqual({ kind: "erase", notice: null });
    expect(parseBoardFrame({ kind: "board.erase", notice: "   " })).toEqual({
      kind: "erase",
      notice: null,
    });
  });

  it("drops a notice with nothing to say, rather than banner an empty box", () => {
    expect(parseBoardFrame({ kind: "board.notice", notice: "" })).toBeNull();
    expect(parseBoardFrame({ kind: "board.notice", notice: 42 })).toBeNull();
  });

  it("caps the notice, because it is rendered mid-lesson", () => {
    const frame = parseBoardFrame({ kind: "board.notice", notice: "x".repeat(5_000) });
    expect(frame).toEqual({ kind: "notice", notice: "x".repeat(MAX_NOTICE_LENGTH) });
  });

  it("ignores any claim about the sender inside the payload", () => {
    /**
     * The rule `channel.ts` states at length, restated for this channel
     * because this is the frame with teeth. Who may clear a board is decided
     * at the receiver from LiveKit's own participant record — a server frame
     * has no sender participant and a browser's always does. A `from` or
     * `by` field in the body is a claim, and if the parser carried it through
     * the receiver would have two sources of truth to choose between.
     */
    const frame = parseBoardFrame({ kind: "board.erase", notice: "hi", by: "staff-1", from: "server" });
    expect(frame).toEqual({ kind: "erase", notice: "hi" });
  });
});

describe("mayModerate", () => {
  it("accepts a frame the server injected", () => {
    /**
     * LiveKit resolves the sender from the packet's own participant identity.
     * A frame sent through the server SDK has none, which is what makes
     * "this came from us" a fact the client can check rather than a field it
     * has to believe.
     */
    expect(mayModerate(undefined)).toBe(true);
    expect(mayModerate(null)).toBe(true);
  });

  it("refuses one sent by somebody in the room, whoever they are", () => {
    /**
     * Every participant can publish data — the token grants
     * `canPublishData` alongside `canPublish` — so this is the line standing
     * between a student and their tutor's board. The tutor is refused too:
     * clearing a board is something a tutor does with the eraser, and a
     * "cleared by the IBGram team" banner in their name would be a lie about
     * who did it.
     */
    expect(mayModerate({ identity: "student-1" })).toBe(false);
    expect(mayModerate({ identity: "tutor-1" })).toBe(false);
  });

  it("refuses somebody who sent it and left before it landed", () => {
    // With no participant left to name, only the identity stamped on the
    // packet tells them apart from the server.
    expect(mayModerate(undefined, "student-1")).toBe(false);
    expect(mayModerate(undefined, "")).toBe(true);
  });
});

describe("erased", () => {
  it("tombstones every element one version up", () => {
    const cleared = erased([el("a", 1), el("b", 7, 3)]);
    expect(cleared).toEqual([
      el("a", 2, 1, { isDeleted: true }),
      el("b", 8, 3, { isDeleted: true }),
    ]);
  });

  it("does not mutate the scene it was given", () => {
    // `Board.tsx` hands this `api.getSceneElements()`, which is Excalidraw's
    // own array. Mutating it edits the canvas behind the component's back.
    const scene = [el("a", 1)];
    erased(scene);
    expect(scene[0]!.isDeleted).toBeUndefined();
    expect(scene[0]!.version).toBe(1);
  });

  it("is idempotent, so the tombstones that come back change nothing", () => {
    /**
     * They do come back. The clear goes out through the ordinary diff path so
     * that a peer the server's frame never reached is cleared too, and both
     * ends of that exchange re-apply it. If each pass bumped the version
     * again, two peers would trade versions forever over a board nobody is
     * drawing on.
     */
    const once = erased([el("a", 1)]);
    expect(erased(once)).toEqual(once);
  });

  it("is the same answer on both peers, so the boards converge", () => {
    /**
     * The nonce is deliberately left alone, which is what makes this true: an
     * element tombstoned independently on two clients lands on the same
     * version AND the same nonce, so `winner` has nothing to break a tie on
     * and both sides keep an identical, deleted element.
     */
    const scene = [el("a", 4, 11), el("b", 2, 12)];
    const tutor = erased(scene);
    const student = erased(scene);

    expect(reconcile(tutor, student)).toEqual(tutor);
    expect(reconcile(student, tutor)).toEqual(student);
  });

  it("makes the NEXT snapshot an empty board instead of the erased one", () => {
    /**
     * The bug, stated as an assertion. `Board.tsx` posts
     * `forSnapshot(elements)` on a thirty-second timer, so whatever survives
     * this filter is what gets written back into the rows the operator just
     * deleted.
     */
    expect(forSnapshot(erased([el("a", 1), el("b", 1)]))).toEqual([]);
  });

  it("travels: the clear is a diff the ordinary send path will publish", () => {
    /**
     * `changedSince` is what decides whether anything leaves this browser. A
     * tombstone has to show up as changed, or the peer whose board the server
     * could not reach — a phone mid-reconnect, a board opened a minute later
     * — keeps the strokes for the rest of the lesson.
     */
    const scene = [el("a", 1), el("b", 1)];
    const cleared = erased(scene);
    expect(changedSince(cleared, new Map(scene.map((element) => [element.id, element.version])))).toHaveLength(2);
  });

  it("beats a stale catch-up answer, which `[]` would not", () => {
    /**
     * Why the clear is an edit rather than an absence. A peer that missed the
     * erase answers the next catch-up request with the scene it still holds;
     * an empty local array states nothing about those elements and would
     * simply take them back. The tombstone is an opinion at a higher version,
     * so it wins.
     */
    const stale = [el("a", 1, 1, { text: "the old lesson" })];
    const merged = reconcile(erased(stale), stale);

    expect(merged[0]!.isDeleted).toBe(true);
    expect(forSnapshot(merged)).toEqual([]);
  });
});
