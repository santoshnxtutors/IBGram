import { describe, expect, it } from "vitest";

import {
  type BoardElement,
  boardSignature,
  changedSince,
  compact,
  followView,
  forSnapshot,
  nearEdge,
  outsideView,
  parseBoardFrame,
  parseViewFrame,
  publishDelay,
  reconcile,
  scrollbar,
  strokesFrame,
  validateEmbeddable,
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
   * Somebody who arrives late gets the scene in pieces: the answer to their
   * catch-up as a stream, the stroke being drawn meanwhile as a packet, the
   * saved copy from the server. Nothing guarantees which lands first, so
   * `reconcile` has to give the same board whatever the order.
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

describe("the order things sit on the board", () => {
  const at = (id: string, index: string, version = 1) => el(id, version, 1, { index });
  const ids = (list: readonly BoardElement[]) => list.map((element) => element.id);

  it("follows the place each element carries, not the order it arrived in", () => {
    // A label typed inside a box sits just above the box. Appended instead,
    // Excalidraw re-numbered it, counted that as an edit, and the tutor's next
    // change to it was lost on a coin toss.
    expect(ids(reconcile([at("box", "a1"), at("arrow", "a3")], [at("label", "a2")]))).toEqual(["box", "label", "arrow"]);
  });

  it("moves what was sent to the back", () => {
    expect(ids(reconcile([at("a", "a1"), at("b", "a2")], [at("b", "Zz", 2)]))).toEqual(["b", "a"]);
  });

  it("is the same on both screens when two things claim one place", () => {
    const one = [at("x", "a1")];
    const two = [at("y", "a1")];
    expect(ids(reconcile(one, two))).toEqual(ids(reconcile(two, one)));
  });
});

describe("what is sent for a stroke", () => {
  it("keeps two decimals, which is more than anybody can see", () => {
    const sent = compact(
      el("a", 3, 7, { type: "freedraw", points: [[0, 0], [1.23456, 2.98765], [3.1, 4]], pressures: [0.123456, 0.5, 1] }),
    );
    expect(sent).toMatchObject({ id: "a", version: 3, versionNonce: 7, type: "freedraw" });
    expect(sent.points).toEqual([[0, 0], [1.23, 2.99], [3.1, 4]]);
    expect(sent.pressures).toEqual([0.12, 0.5, 1]);
  });

  it("leaves a dot alone: it is two points a ten-thousandth of a pixel apart", () => {
    const dot = el("dot", 1, 1, { type: "freedraw", points: [[0, 0], [0.0001, 0.0001]] });
    expect(compact(dot)).toBe(dot);
  });

  it("sends an erased stroke as which one and which edit, and nothing it looked like", () => {
    expect(compact(el("a", 4, 9, { isDeleted: true, points: Array(500).fill([1, 2]), text: "wrong" }))).toEqual({
      id: "a",
      version: 4,
      versionNonce: 9,
      isDeleted: true,
    });
  });

  it("erases the copy held here, and adds nothing for a stroke that was never here", () => {
    const gone = compact(el("a", 2, 1, { isDeleted: true }));
    const [kept] = reconcile([el("a", 1, 1, { type: "freedraw", points: [[0, 0]] })], [gone]);
    // Still an element Excalidraw can hold: it keeps its type and its points.
    expect(kept).toMatchObject({ id: "a", version: 2, isDeleted: true, type: "freedraw", points: [[0, 0]] });
    expect(reconcile([], [gone])).toEqual([]);
  });

  it("names the page, so page 2 is never drawn over page 1", () => {
    const frame = JSON.parse(strokesFrame([el("a", 1, 1, { points: [[0, 0], [1.005, 2.22222], [3, 3]] })], "page-2"));
    expect(frame.page).toBe("page-2");
    expect(frame.elements[0].points[1][1]).toBe(2.22);
    expect(parseBoardFrame(frame)).toMatchObject({ kind: "elements", page: "page-2", elements: [{ id: "a" }] });
  });

  it("slows down as the stroke grows, and never past a second", () => {
    expect(publishDelay(500)).toBe(50);
    expect(publishDelay(20_000)).toBe(500);
    expect(publishDelay(5_000_000)).toBe(1_000);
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

describe("seeing what the tutor sees", () => {
  // The tutor: a 1200 x 800 board at zoom 1, scrolled 1000 down the page.
  const view = { page: "page-1", x: 0, y: 1000, width: 1200, height: 800, zoom: 1 };
  /** What a screen set to `at` shows of the board. */
  const shown = (at: { scrollX: number; scrollY: number; zoom: number }, screen: { width: number; height: number }) => ({
    left: -at.scrollX,
    top: -at.scrollY,
    right: -at.scrollX + screen.width / at.zoom,
    bottom: -at.scrollY + screen.height / at.zoom,
  });

  it("shows all of it on a laptop, whatever the shape of the window", () => {
    for (const screen of [{ width: 1200, height: 800 }, { width: 900, height: 700 }, { width: 2400, height: 900 }]) {
      const box = shown(followView(view, screen), screen);
      expect(box.left).toBeLessThanOrEqual(0.001);
      expect(box.top).toBeLessThanOrEqual(1000.001);
      expect(box.right).toBeGreaterThanOrEqual(1199.999);
      expect(box.bottom).toBeGreaterThanOrEqual(1799.999);
      // Centred: as much to spare on one side as on the other.
      expect(-box.left).toBeCloseTo(box.right - 1200);
      expect(1000 - box.top).toBeCloseTo(box.bottom - 1800);
    }
  });

  it("stays readable on a phone, and follows the pointer inside the tutor's view", () => {
    const phone = { width: 336, height: 340 };
    const corner = followView(view, phone);
    expect(corner.zoom).toBe(0.5);
    expect(shown(corner, phone)).toMatchObject({ left: 0, top: 1000 });

    const box = shown(followView(view, phone, { x: 700, y: 1400 }), phone);
    expect((box.left + box.right) / 2).toBeCloseTo(700);
    expect((box.top + box.bottom) / 2).toBeCloseTo(1400);

    // A pointer in the far corner: the phone stops at the edge of the tutor's view.
    expect(shown(followView(view, phone, { x: 1200, y: 1800 }), phone)).toMatchObject({ right: 1200, bottom: 1800 });
  });

  it("stays inside Excalidraw's own zoom limits", () => {
    expect(followView({ ...view, width: 1e6, height: 1e6, zoom: 0.01 }, { width: 336, height: 340 }).zoom).toBe(0.1);
    expect(followView({ ...view, width: 1, height: 1, zoom: 1 }, { width: 1200, height: 800 }).zoom).toBe(30);
  });

  it("knows when the writing is about to leave the screen", () => {
    const screen = { scrollX: 0, scrollY: -1000, zoom: { value: 0.5 }, width: 336, height: 340 };
    expect(nearEdge({ x: 336, y: 1340 }, screen)).toBe(false);
    expect(nearEdge({ x: 660, y: 1340 }, screen)).toBe(true);
    expect(nearEdge({ x: 336, y: 1010 }, screen)).toBe(true);
    expect(nearEdge({ x: 5000, y: 1340 }, screen)).toBe(true);
  });

  it("reads a view and a pointer, and drops anything that would blank a canvas", () => {
    expect(parseViewFrame({ view })).toEqual({ view });
    expect(parseViewFrame({ pointer: { page: "page-1", x: 1, y: 2, laser: true } })).toEqual({
      pointer: { page: "page-1", x: 1, y: 2, laser: true, down: false },
    });
    for (const bad of [
      null,
      "view",
      [],
      {},
      { view: null },
      { view: { ...view, zoom: 0 } },
      { view: { ...view, width: -1 } },
      { view: { ...view, height: "800" } },
      { view: { ...view, x: null } },
      { view: { ...view, page: "" } },
      { view: { ...view, page: "p".repeat(65) } },
      { pointer: { page: "page-1", x: "1", y: 2 } },
      { pointer: { x: 1, y: 2 } },
    ]) {
      expect(parseViewFrame(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the scrollbar", () => {
  const screen = { scrollX: 0, scrollY: 0, zoom: { value: 1 }, width: 1000, height: 600 };
  const box = (y: number, height: number, rest: Record<string, unknown> = {}) => el("b", 1, 1, { x: 0, y, width: 10, height, ...rest });

  it("always has one more screenful to go", () => {
    expect(scrollbar([], screen, "y")).toEqual({ at: 0, size: 0.5, span: 1200 });
    const down = scrollbar([], { ...screen, scrollY: -6000 }, "y");
    expect(down.at + down.size).toBeLessThan(1);
    expect(down.at).toBeGreaterThan(0.8);
  });

  it("covers everything drawn, above the top included, and not what was erased", () => {
    expect(scrollbar([box(2000, 400)], screen, "y").span).toBe(3000);
    expect(scrollbar([box(-900, 100)], screen, "y")).toEqual({ at: 900 / 2100, size: 600 / 2100, span: 2100 });
    expect(scrollbar([box(9000, 100, { isDeleted: true })], screen, "y").span).toBe(1200);
  });

  it("counts in board distance when zoomed, across as well as down", () => {
    expect(scrollbar([], { ...screen, zoom: { value: 0.5 } }, "y").span).toBe(2400);
    expect(scrollbar([], { ...screen, scrollX: 500 }, "x")).toEqual({ at: 0, size: 0.4, span: 2500 });
  });
});
