import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { type BoardElement, eraseFrame, noticeFrame } from "@/lib/studio/board";

/**
 * The board clearing when an operator clears it.
 *
 * This is the half the audit found missing, and it is missing in a way no
 * type-check or lint can see: the admin action deleted the `board.snapshot`
 * rows, the console said "cleared", the audit entry said "cleared", and the
 * strokes stayed on the screen because nothing in this component had ever
 * listened for an erase. A test asserting that the action was called would
 * have passed throughout.
 *
 * So the fake Excalidraw below copies the two semantics of the real one that
 * the fix depends on — both verified against the installed bundle, because
 * both are easy to assume backwards:
 *
 *   - `getSceneElements()` returns NON-deleted elements
 *     (`scene.getNonDeletedElements()`);
 *   - `onChange` receives ALL of them, deleted included
 *     (`componentDidUpdate` passes `scene.getElementsIncludingDeleted()`).
 *
 * The second is what carries the clear off this machine. If `onChange` were
 * handed the visible elements only, the tombstones would never reach
 * `changedSince`, nothing would be published, and a peer the server's frame
 * did not reach would keep the erased board for the rest of the lesson.
 */

const STROKES: BoardElement[] = [
  { id: "line-1", version: 3, versionNonce: 11, text: "x = -b ± √(b²-4ac)" },
  { id: "line-2", version: 1, versionNonce: 12 },
];

/** The scene the fake canvas is holding, readable by the assertions. */
let scene: BoardElement[] = [];

/**
 * The page rail is stubbed out: it reaches a `"use server"` module, and a
 * Prisma client in this test would prove nothing about the data channel.
 */
vi.mock("../BoardPages", () => ({ BoardPages: () => null }));

const snapshot = vi.fn();
vi.mock("../actions", () => ({ snapshotBoardAction: (...args: unknown[]) => snapshot(...args) }));

vi.mock("@excalidraw/excalidraw", async () => {
  const { useEffect } = await import("react");

  return {
    Excalidraw: ({
      excalidrawAPI,
      onChange,
    }: {
      excalidrawAPI: (api: unknown) => void;
      onChange: (elements: readonly BoardElement[]) => void;
    }) => {
      /**
       * Once, on mount, the way the real component hands its API back — and
       * with an empty dependency list on purpose. `excalidrawAPI` is an
       * arrow created inline on every render of `Board`, so depending on it
       * re-runs this effect, hands over a new object, sets state, re-renders,
       * and spins. The real Excalidraw calls the callback once.
       */
      useEffect(() => {
        excalidrawAPI({
          getSceneElements: () => scene.filter((element) => !element.isDeleted),
          updateScene: ({ elements }: { elements: readonly BoardElement[] }) => {
            scene = [...elements];
            // The real component re-renders and then calls `onChange` with
            // everything it holds. That callback is the send path.
            onChange(scene);
          },
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});

const { Board } = await import("../Board");

type Handler = (
  payload: Uint8Array,
  participant: { identity: string } | undefined,
  kind: unknown,
  topic?: string,
) => void;

const handlers = new Set<Handler>();
const publishData = vi.fn(async () => {});

const room = {
  on: (event: string, handler: Handler) => {
    if (event === RoomEvent.DataReceived) handlers.add(handler);
  },
  off: (event: string, handler: Handler) => {
    handlers.delete(handler);
  },
  state: "connected",
  localParticipant: { publishData },
};

/** Deliver a frame the way LiveKit does. No participant means "from us". */
async function deliver(frame: string, from?: { identity: string }) {
  await act(async () => {
    for (const handler of handlers) {
      handler(new TextEncoder().encode(frame), from, undefined, "board");
    }
  });
}

/**
 * The strokes that left this browser on the board topic, newest last. Frames
 * are `{ page, elements }` since strokes carry the page they were drawn on.
 */
function published(): BoardElement[][] {
  return publishData.mock.calls
    .filter((call) => (call[1] as { topic?: string })?.topic === "board")
    .map((call) => JSON.parse(new TextDecoder().decode(call[0] as Uint8Array)))
    .map((body) => (Array.isArray(body) ? body : body?.elements))
    .filter((elements) => Array.isArray(elements));
}

async function mount(canDraw = true) {
  const view = render(
    <Board room={room as never} roomId="room-1" canDraw={canDraw} />,
  );
  // Let the dynamic chunk resolve and hand back its imperative API.
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
  scene = [...STROKES];
});

afterEach(cleanup);

describe("an operator erasing the board", () => {
  it("clears the live canvas, which is what deleting the rows did not do", async () => {
    await mount();
    expect(scene.filter((element) => !element.isDeleted)).toHaveLength(2);

    await deliver(eraseFrame("The board was cleared by the IBGram team."));

    // Tombstoned, not removed: `board.ts` explains why the clear has to be an
    // edit rather than an absence.
    expect(scene.every((element) => element.isDeleted)).toBe(true);
    expect(scene.filter((element) => !element.isDeleted)).toEqual([]);
  });

  it("tells the room why, in the room's words", async () => {
    await mount();
    await deliver(eraseFrame("The board was cleared by the IBGram team."));

    expect(screen.getByRole("status").textContent).toContain(
      "The board was cleared by the IBGram team.",
    );
  });

  it("does not write the erased board back on the next snapshot", async () => {
    /**
     * The bug, as the auditor described it: the snapshot timer fires from
     * whatever this component is holding, so an uncleared board re-creates
     * the very rows the operator just deleted. The clear has to reach
     * `forSnapshot` for that to stop, and the only way to see that it does is
     * to look at what the action is handed.
     */
    await mount();
    // No clock fiddling: `lastSnapshot` starts at 0, so the first change
    // after mounting is always due a write. That is the tick this is about.
    await deliver(eraseFrame("The board was cleared by the IBGram team."));

    expect(snapshot).toHaveBeenCalledWith({ roomId: "room-1", elements: [] });
  });

  it("passes the clear on, so a peer the server missed is cleared too", async () => {
    /**
     * The server's frame only reaches browsers that are connected with the
     * board open. A phone mid-reconnect gets it from the other peer instead,
     * through the ordinary diff path — which only works because the clear is
     * an element update at a higher version rather than an empty array.
     */
    await mount();
    await deliver(eraseFrame("cleared"));

    const last = published().at(-1);
    expect(last).toHaveLength(2);
    expect(last!.every((element) => element.isDeleted)).toBe(true);
    expect(last!.map((element) => element.version)).toEqual([4, 2]);
  });

  it("ignores an erase sent by somebody in the room", async () => {
    /**
     * Every participant can publish data, so without this the student with
     * the worst afternoon of their life can wipe their tutor's working. The
     * sender is LiveKit's own record; a server frame has none.
     */
    await mount();
    await deliver(eraseFrame("The board was cleared by the IBGram team."), {
      identity: "student-1",
    });

    expect(scene.filter((element) => !element.isDeleted)).toHaveLength(2);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows a mute notice without touching the strokes", async () => {
    await mount();
    await deliver(noticeFrame("Your microphone was turned off by the IBGram team."));

    expect(screen.getByRole("status").textContent).toContain(
      "Your microphone was turned off by the IBGram team.",
    );
    expect(scene.filter((element) => !element.isDeleted)).toHaveLength(2);
  });

  it("clears an observer's board too, without making them publish", async () => {
    /**
     * A read-only observer's token forbids publishing data, so a clear that
     * only travelled by gossip would leave their screen showing a board that
     * no longer exists — and it is a board they are watching for a
     * safeguarding reason.
     */
    await mount(false);
    await deliver(eraseFrame("cleared"));

    expect(scene.filter((element) => !element.isDeleted)).toEqual([]);
    expect(published()).toEqual([]);
  });
});
