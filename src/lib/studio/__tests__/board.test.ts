import { describe, expect, it } from "vitest";

import {
  type BoardElement,
  boardSignature,
  changedSince,
  forSnapshot,
  outsideView,
  packFrames,
  reconcile,
  validateEmbeddable,
  versionsOf,
  winner,
} from "../board";

/**
 * The board's merge rule.
 *
 * This is the part of the Studio where a bug is invisible and permanent: a
 * stroke that loses a merge does not error, it simply is not there, and the
 * person who drew it watches it vanish. §5.7.3 picked a CRDT for exactly two
 * stated reasons — *"a dropped packet on a student's phone must not lose a
 * stroke, and a reconnect must merge rather than clobber"* — and these tests
 * are what hold us to those properties now that the implementation is
 * Excalidraw's own version reconciliation rather than Yjs.
 *
 * The single most important property is **convergence**: two peers that have
 * seen the same updates in a different order must end up with the same board.
 * Without it the tutor and the student are looking at different diagrams while
 * both believe they are looking at the same one, which is worse than a blank
 * board.
 */

const el = (id: string, version: number, nonce = 1, rest: Partial<BoardElement> = {}): BoardElement => ({
  id,
  version,
  versionNonce: nonce,
  ...rest,
});

describe("winner", () => {
  it("takes the higher version", () => {
    expect(winner(el("a", 1), el("a", 2)).version).toBe(2);
    expect(winner(el("a", 3), el("a", 2)).version).toBe(3);
  });

  it("breaks a tie on the nonce, and breaks it the SAME WAY for both peers", () => {
    /**
     * Two clients editing from the same base both produce version n+1, so
     * ties are ordinary rather than exotic. The nonce makes the choice
     * arbitrary — which is fine — but it must be the same arbitrary choice on
     * both sides, or the boards diverge and never reconverge.
     */
    const mine = el("a", 5, 10);
    const theirs = el("a", 5, 99);

    // The same pair, from each peer's point of view.
    expect(winner(mine, theirs)).toBe(theirs);
    expect(winner(theirs, mine)).toBe(theirs);
  });

  it("is deterministic when both sides are identical", () => {
    const a = el("a", 5, 10);
    expect(winner(a, { ...a }).versionNonce).toBe(10);
  });
});

describe("reconcile", () => {
  it("keeps both people's strokes when they draw at once", () => {
    /**
     * The reason reconciliation is per element and not per scene. A
     * whole-scene last-writer-wins is what makes a student's line disappear
     * the instant the tutor draws anything.
     */
    const local = [el("tutor-line", 1)];
    const incoming = [el("student-line", 1)];

    const merged = reconcile(local, incoming);

    expect(merged.map((element) => element.id).sort()).toEqual(["student-line", "tutor-line"]);
  });

  it("takes a remote update to an element we already have", () => {
    const merged = reconcile([el("a", 1, 1, { x: 10 })], [el("a", 2, 1, { x: 99 })]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.x).toBe(99);
  });

  it("ignores a stale remote update", () => {
    // A delayed packet must not undo a newer local edit.
    const merged = reconcile([el("a", 5, 1, { x: 10 })], [el("a", 2, 1, { x: 99 })]);
    expect(merged[0]!.x).toBe(10);
  });

  it("converges: order of arrival does not change the result", () => {
    /**
     * The property the whole file is for. Two peers receive the same three
     * updates in different orders; both must finish with the same board.
     */
    const base = [el("a", 1, 1, { x: 0 })];
    const u1 = [el("a", 2, 5, { x: 1 })];
    const u2 = [el("a", 2, 9, { x: 2 })];
    const u3 = [el("b", 1, 3)];

    const peerOne = reconcile(reconcile(reconcile(base, u1), u2), u3);
    const peerTwo = reconcile(reconcile(reconcile(base, u3), u2), u1);

    const shape = (elements: BoardElement[]) =>
      [...elements]
        .sort((p, q) => p.id.localeCompare(q.id))
        .map((element) => `${element.id}:${element.version}:${element.versionNonce}:${element.x ?? ""}`);

    expect(shape(peerOne)).toEqual(shape(peerTwo));
  });

  it("does not mutate either input", () => {
    const local = [el("a", 1, 1, { x: 1 })];
    const incoming = [el("a", 2, 1, { x: 2 })];
    reconcile(local, incoming);
    expect(local[0]!.x).toBe(1);
    expect(incoming[0]!.x).toBe(2);
  });

  it("keeps local z-order and appends genuinely new elements", () => {
    // Excalidraw's array order IS z-order. Reordering on every merge makes
    // remote strokes jump in front of local ones mid-lesson.
    const local = [el("first", 1), el("second", 1)];
    const merged = reconcile(local, [el("remote", 1), el("second", 2)]);

    expect(merged.map((element) => element.id)).toEqual(["first", "second", "remote"]);
  });

  it("carries a deletion, because an erase is an edit", () => {
    const merged = reconcile([el("a", 1)], [el("a", 2, 1, { isDeleted: true })]);
    expect(merged[0]!.isDeleted).toBe(true);
  });
});

describe("changedSince", () => {
  it("sends only what moved", () => {
    // Broadcasting the whole scene on every pointer move saturates the data
    // channel on a phone — the constraint §5.7.1 says this turns on.
    const current = [el("a", 5), el("b", 2), el("c", 1)];
    const seen = new Map([
      ["a", 5],
      ["b", 1],
    ]);

    expect(changedSince(current, seen).map((element) => element.id)).toEqual(["b", "c"]);
  });

  it("sends everything when nothing has been seen", () => {
    expect(changedSince([el("a", 1), el("b", 1)], new Map())).toHaveLength(2);
  });

  it("round-trips with versionsOf, so a broadcast settles", () => {
    const current = [el("a", 5), el("b", 2)];
    expect(changedSince(current, versionsOf(current))).toEqual([]);
  });
});

describe("forSnapshot", () => {
  it("drops erased elements", () => {
    /**
     * Excalidraw keeps deleted elements so undo works within a session. A
     * snapshot is the record of what the lesson produced, and carrying every
     * erased stroke makes it grow without bound over an hour of teaching.
     */
    const kept = forSnapshot([el("a", 1), el("b", 1, 1, { isDeleted: true }), el("c", 1)]);
    expect(kept.map((element) => element.id)).toEqual(["a", "c"]);
  });
});

describe("catching up a peer who arrived late", () => {
  /**
   * `Board.tsx` answers a `{ catchUp: true }` frame by republishing the whole
   * scene in `CATCH_UP_CHUNK`-sized batches, because a worked page is far
   * larger than `MAX_MESSAGE_BYTES`.
   *
   * That is only safe if `reconcile` is order-independent — the chunks are
   * separate packets and nothing guarantees their order. These tests are the
   * proof the chunking rests on; without them it is an assumption.
   */
  const scene = Array.from({ length: 95 }, (_, n) => ({
    id: `el-${n}`,
    version: n + 1,
    versionNonce: 1_000 + n,
  }));

  const chunk = <T,>(items: readonly T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
    return out;
  };

  it("lands the whole scene whatever order the chunks arrive in", () => {
    const batches = chunk(scene, 40);
    expect(batches.length).toBeGreaterThan(1);

    const forwards = batches.reduce<BoardElement[]>((acc, b) => reconcile(acc, b), []);
    const backwards = [...batches].reverse().reduce<BoardElement[]>((acc, b) => reconcile(acc, b), []);

    const ids = (list: readonly BoardElement[]) => [...list].map((e) => e.id).sort();
    expect(ids(forwards)).toEqual(ids(scene));
    expect(ids(backwards)).toEqual(ids(scene));
  });

  it("is idempotent, so a duplicated chunk changes nothing", () => {
    // Reliable delivery still permits a resend when two peers both answer the
    // same catch-up request.
    const batches = chunk(scene, 40);
    const once = batches.reduce<BoardElement[]>((acc, b) => reconcile(acc, b), []);
    const twice = [...batches, ...batches].reduce<BoardElement[]>((acc, b) => reconcile(acc, b), []);
    expect(twice).toHaveLength(once.length);
  });

  it("never overwrites newer local work with an older catch-up copy", () => {
    /**
     * The failure that would make catch-up worse than no catch-up: the student
     * has drawn, the tutor answers with a scene that predates it, and the
     * student's stroke vanishes. `winner` takes the higher version, so the
     * local edit survives.
     */
    const local = [{ id: "el-0", version: 9, versionNonce: 5, text: "mine" } as unknown as BoardElement];
    const stale = [{ id: "el-0", version: 1, versionNonce: 5 } as unknown as BoardElement];
    const merged = reconcile(local, stale);
    expect((merged[0] as unknown as { text?: string }).text).toBe("mine");
    expect(merged[0]!.version).toBe(9);
  });
});

describe("packing a diff into frames", () => {
  it("splits a big diff across frames that each fit, and drops nothing that fits", () => {
    const strokes = Array.from({ length: 30 }, (_, i) => el(`s-${i}`, 1, 1, { points: "x".repeat(900) }));
    const { frames, oversized } = packFrames(strokes, 14_000);

    expect(oversized).toEqual([]);
    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) expect(new TextEncoder().encode(frame).byteLength).toBeLessThanOrEqual(14_000);
    expect(frames.flatMap((frame) => (JSON.parse(frame) as BoardElement[]).map((e) => e.id))).toEqual(
      strokes.map((s) => s.id),
    );
  });

  it("sets aside only the element too big for any frame", () => {
    const huge = el("huge", 1, 1, { points: "é".repeat(8_000) });
    const { frames, oversized } = packFrames([el("a", 1), huge, el("b", 1)], 14_000);

    expect(oversized.map((e) => e.id)).toEqual(["huge"]);
    expect(frames.map((frame) => (JSON.parse(frame) as BoardElement[]).map((e) => e.id))).toEqual([["a", "b"]]);
  });

  it("names the page on every frame when given one, and still keeps each frame under the limit", () => {
    // Without the page, a viewer on page 1 drew page 2's strokes over it.
    const strokes = Array.from({ length: 30 }, (_, i) => el(`s-${i}`, 1, 1, { points: "x".repeat(900) }));
    const { frames } = packFrames(strokes, 14_000, "page-2");

    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) {
      expect(new TextEncoder().encode(frame).byteLength).toBeLessThanOrEqual(14_000);
      expect(JSON.parse(frame).page).toBe("page-2");
    }
    expect(frames.flatMap((frame) => (JSON.parse(frame).elements as BoardElement[]).map((e) => e.id))).toEqual(
      strokes.map((s) => s.id),
    );
  });
});

describe("the board's signature", () => {
  it("changes with any edit, a delete included, and with nothing else", () => {
    const board = [el("a", 1), el("b", 3)];
    expect(boardSignature(board)).toBe(boardSignature([el("a", 1, 9), el("b", 3, 9)]));
    expect(boardSignature(board)).not.toBe(boardSignature([el("a", 1), el("b", 4)]));
    expect(boardSignature(board)).not.toBe(boardSignature([el("a", 1), el("b", 4, 1, { isDeleted: true })]));
    expect(boardSignature([])).toBe("");
  });
});

describe("what a board may embed", () => {
  it("allows the teaching tools, over https only", () => {
    for (const link of [
      "https://www.youtube.com/watch?v=abc",
      "https://youtu.be/abc",
      "https://player.vimeo.com/video/1",
      "https://www.figma.com/file/x",
      "https://docs.google.com/presentation/d/x/edit",
      "https://docs.google.com/spreadsheets/d/x",
      "https://www.desmos.com/calculator/abc",
      "https://www.geogebra.org/calculator/abc",
    ]) {
      expect(validateEmbeddable(link), link).toBe(true);
    }
  });

  it("refuses Excalidraw's other defaults, look-alike hosts and plain http", () => {
    for (const link of [
      "https://x.com/someone/status/1",
      "https://www.reddit.com/r/x",
      "https://giphy.com/x",
      "https://youtube.com.evil.example/watch",
      "https://evil.example/?u=https://www.youtube.com",
      "http://www.youtube.com/watch?v=abc",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(validateEmbeddable(link), link).toBe(false);
    }
  });
});

describe("outsideView", () => {
  // A 360px phone at zoom 1, scrolled to the origin: scene x 0..336, y 0..340.
  const phone = { scrollX: 0, scrollY: 0, zoom: { value: 1 }, width: 336, height: 340 };
  const stroke = (x: number, y: number, extra: Record<string, unknown> = {}): BoardElement => ({
    id: `s${x}`, version: 1, versionNonce: 1, x, y, width: 160, height: 80, ...extra,
  });

  it("flags the tutor's mid-board stroke a phone cannot see, and not one it can", () => {
    expect(outsideView([stroke(346, 128)], phone)).toBe(true);
    expect(outsideView([stroke(20, 20)], phone)).toBe(false);
  });

  it("reads the points of a line drawn leftwards, past its own x", () => {
    expect(outsideView([stroke(100, 20, { width: 0, height: 0, points: [[0, 0], [-150, 10]] })], phone)).toBe(true);
  });

  it("ignores erased strokes, and follows the screen's scroll and zoom", () => {
    expect(outsideView([stroke(346, 128, { isDeleted: true })], phone)).toBe(false);
    expect(outsideView([stroke(346, 128)], { ...phone, zoom: { value: 0.5 } })).toBe(false);
    expect(outsideView([stroke(20, 20)], { ...phone, scrollX: -200 })).toBe(true);
  });
});
