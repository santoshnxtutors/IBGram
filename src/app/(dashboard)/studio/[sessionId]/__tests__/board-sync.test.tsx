import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import type { BoardElement } from "@/lib/studio/board";

/**
 * What the board sends while somebody draws, and what it saves.
 *
 * Three costs the audit measured, none visible on screen:
 *
 *   - every pointer move published the whole stroke being drawn, about sixty
 *     frames a second to every viewer;
 *   - one element too big for a frame was never sent, never counted as sent,
 *     and so rode in every later diff — which was then too big too, and the
 *     board stopped for the rest of the lesson;
 *   - a full copy of the board was saved every thirty seconds of any activity,
 *     a scroll or a selection included.
 */

let scene: BoardElement[] = [];
/** The fake canvas's API, so a test can draw: a local edit is `updateScene`. */
let canvas: { updateScene: (scene: { elements: BoardElement[] }) => void } | null = null;

vi.mock("../BoardPages", () => ({ BoardPages: () => null }));

const snapshot = vi.fn();
const latestBoard = vi.fn(async (): Promise<unknown[]> => []);
vi.mock("../actions", () => ({
  snapshotBoardAction: (...args: unknown[]) => snapshot(...args),
  latestBoardAction: () => latestBoard(),
}));

vi.mock("@excalidraw/excalidraw", async () => {
  const { useEffect } = await import("react");
  return {
    // The same two semantics `board-erase.test.tsx` copies from the real one.
    Excalidraw: ({
      excalidrawAPI,
      onChange,
    }: {
      excalidrawAPI: (api: unknown) => void;
      onChange: (elements: readonly BoardElement[]) => void;
    }) => {
      useEffect(() => {
        canvas = {
          updateScene: ({ elements }) => {
            scene = [...elements];
            onChange(scene);
          },
        };
        excalidrawAPI({ ...canvas, getSceneElements: () => scene.filter((element) => !element.isDeleted) });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});

const { Board } = await import("../Board");

const publishData = vi.fn(async () => {});
const room = {
  on: () => room,
  off: () => room,
  state: "connected",
  localParticipant: { publishData },
};

/**
 * The elements of each board frame that left this browser, in order. Frames
 * are `{ page, elements }` since strokes carry the page they were drawn on.
 */
function sentElements(): BoardElement[][] {
  return publishData.mock.calls
    .map((call) => JSON.parse(new TextDecoder().decode((call as unknown as [Uint8Array])[0])))
    .map((body) => (Array.isArray(body) ? body : body?.elements))
    .filter((elements): elements is BoardElement[] => Array.isArray(elements));
}

/** Element ids in each board frame that left this browser, in order. */
function frames(): string[][] {
  return sentElements().map((elements) => elements.map((element) => element.id));
}

function stroke(id: string, version: number, extra: Record<string, unknown> = {}): BoardElement {
  return { id, version, versionNonce: version, type: "freedraw", ...extra };
}

/** A local edit, then `ms` of time passing. */
async function draw(elements: BoardElement[], ms = 0) {
  await act(async () => {
    canvas!.updateScene({ elements });
    if (ms) vi.advanceTimersByTime(ms);
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  scene = [];
  canvas = null;
  render(<Board room={room as never} roomId="room-1" canDraw />);
  await act(async () => {
    await Promise.resolve();
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("before the room has connected", () => {
  it("sends nothing, then asks for the board and sends what was drawn once it connects", async () => {
    // Found 9 Dec in e2e: LiveKit logs a send refused on a closed engine to the console itself.
    cleanup();
    publishData.mockClear();
    const connected = new Set<() => void>();
    const connecting = {
      ...room,
      state: "connecting",
      on: (event: string, handler: () => void) => {
        if (event === "connected") connected.add(handler);
        return connecting;
      },
      off: (_event: string, handler: () => void) => {
        connected.delete(handler);
        return connecting;
      },
    };
    render(<Board room={connecting as never} roomId="room-1" canDraw />);
    await act(async () => {
      await Promise.resolve();
    });
    await draw([stroke("early", 1)], 100);
    expect(publishData).not.toHaveBeenCalled();

    connecting.state = "connected";
    await act(async () => {
      for (const handler of connected) handler();
    });
    const bodies = publishData.mock.calls.map((call) => JSON.parse(new TextDecoder().decode((call as unknown as [Uint8Array])[0])));
    expect(bodies).toEqual([{ catchUp: true }]);

    await draw([stroke("early", 1), stroke("later", 1)], 100);
    expect(frames()).toEqual([["early", "later"]]);
  });
});

describe("while somebody draws", () => {
  it("sends at most twenty frames a second, and the last state of the stroke", async () => {
    for (let version = 1; version <= 30; version += 1) {
      await draw([stroke("line", version)], 3);
    }
    await draw([stroke("line", 31)], 100);

    // ~100 ms of drawing: the leading frame and a trailing one per 50 ms window.
    expect(frames().length).toBeLessThanOrEqual(4);
    const last = sentElements().at(-1)!;
    expect(last.at(-1)?.version).toBe(31);
  });

  it("does not let one element too big for a frame stop everything drawn after it", async () => {
    const huge = stroke("huge", 1, { points: "x".repeat(20_000) });

    await draw([huge, stroke("small-1", 1)], 100);
    expect(frames()).toEqual([["small-1"]]);
    // The drawer is told, rather than watching the class silently fall behind.
    expect(screen.getByRole("status").textContent).toMatch(/too large to send live/);

    await draw([huge, stroke("small-1", 1), stroke("small-2", 1)], 100);
    expect(frames()).toEqual([["small-1"], ["small-2"]]);
  });
});

describe("what is saved", () => {
  it("saves a changed board, and nothing for activity that changed nothing", async () => {
    await draw([stroke("line", 1)]);
    expect(snapshot).toHaveBeenCalledTimes(1);

    // Half a minute of scrolling and selecting: Excalidraw fires onChange, the
    // elements are the same versions.
    await draw([stroke("line", 1)], 31_000);
    await draw([stroke("line", 1)], 31_000);
    expect(snapshot).toHaveBeenCalledTimes(1);

    await draw([stroke("line", 2)], 31_000);
    expect(snapshot).toHaveBeenCalledTimes(2);
  });
});

describe("a tutor who reloads with nobody else holding the board", () => {
  it("gets the saved board back, sends it on, and does not save it again", async () => {
    latestBoard.mockResolvedValueOnce([stroke("kept", 3)]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(scene.map((element) => element.id)).toEqual(["kept"]);
    expect(frames()).toEqual([["kept"]]);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("leaves a board that already has strokes alone", async () => {
    latestBoard.mockResolvedValueOnce([stroke("old", 1)]);
    await draw([stroke("new", 1)]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(scene.map((element) => element.id)).toEqual(["new"]);
    latestBoard.mockReset();
    latestBoard.mockResolvedValue([]);
  });
});
