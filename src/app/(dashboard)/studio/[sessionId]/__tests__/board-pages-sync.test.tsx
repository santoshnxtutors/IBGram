import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import type { BoardElement } from "@/lib/studio/board";
import type { BoardPage } from "@/lib/studio/pages";

/**
 * A multi-page board, seen from one screen.
 *
 * The bug: board frames named no page, so a student with page 1 open drew the
 * tutor's page-2 strokes on top of page 1. And only a drawer answered a
 * catch-up, so a tutor who reloaded got a blank board back while the
 * view-only student was still looking at all of it.
 */

let scene: BoardElement[] = [];
let canvas: { updateScene: (scene: { elements: BoardElement[] }) => void } | null = null;
/** The page rail's `onOpenPage`, so a test can turn the page the way the rail does. */
let openPage: ((page: BoardPage) => void) | null = null;
/** What this screen shows: a 360px phone at the origin, unzoomed. */
const view = { scrollX: 0, scrollY: 0, zoom: { value: 1 }, width: 360, height: 400 };
const scrollToContent = vi.fn();

vi.mock("../BoardPages", () => ({
  BoardPages: ({ onOpenPage }: { onOpenPage: (page: BoardPage) => void }) => {
    openPage = onOpenPage;
    return null;
  },
}));
vi.mock("../actions", () => ({ snapshotBoardAction: vi.fn() }));

vi.mock("@excalidraw/excalidraw", async () => {
  const { useEffect } = await import("react");
  return {
    // The real one's semantics: `getSceneElements` hides deleted elements, `onChange` gets them all.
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
        excalidrawAPI({
          ...canvas,
          getSceneElements: () => scene.filter((element) => !element.isDeleted),
          getAppState: () => view,
          scrollToContent,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});

const { Board } = await import("../Board");

type Handler = (payload: Uint8Array, participant: { identity: string } | undefined, kind: unknown, topic?: string) => void;
const handlers = new Set<Handler>();
const publishData = vi.fn<(payload: Uint8Array, options?: unknown) => Promise<void>>(async () => {});
const room = {
  on: (event: string, handler: Handler) => {
    if (event === RoomEvent.DataReceived) handlers.add(handler);
  },
  off: (_event: string, handler: Handler) => {
    handlers.delete(handler);
  },
  state: "connected",
  localParticipant: { publishData },
};

const stroke = (id: string, version = 1): BoardElement => ({ id, version, versionNonce: version });
const ids = (elements: readonly BoardElement[]) => elements.filter((e) => !e.isDeleted).map((e) => e.id);
const blank = (id: string): BoardPage => ({
  id,
  version: 1,
  versionNonce: 1,
  seq: 1,
  tag: { subject: "", reference: "" },
  elements: [],
});

async function deliver(frame: unknown, from = "tutor-1") {
  await act(async () => {
    for (const handler of handlers) {
      handler(new TextEncoder().encode(JSON.stringify(frame)), { identity: from }, undefined, "board");
    }
  });
}

async function mount({ canDraw, canPublish }: { canDraw: boolean; canPublish: boolean }) {
  render(<Board room={room as never} roomId="room-1" canDraw={canDraw} canPublish={canPublish} />);
  await act(async () => {
    await Promise.resolve();
  });
}

/** Board frames this browser sent, with who they were addressed to. */
function sent() {
  return publishData.mock.calls
    .map(([payload, options]) => ({
      body: JSON.parse(new TextDecoder().decode(payload)) as { page?: string; elements?: BoardElement[] },
      to: (options as { destinationIdentities?: string[] } | undefined)?.destinationIdentities,
    }))
    .filter(({ body }) => Array.isArray(body.elements));
}

beforeEach(() => {
  scene = [];
  canvas = null;
  openPage = null;
  handlers.clear();
  publishData.mockClear();
  scrollToContent.mockClear();
});

afterEach(cleanup);

describe("strokes land on the page they were drawn on", () => {
  it("keeps page-2 strokes off page 1, and shows them when page 2 opens", async () => {
    await mount({ canDraw: false, canPublish: true });
    await deliver({ page: "page-1", elements: [stroke("on-1")] });
    await deliver({ page: "page-2", elements: [stroke("on-2")] });

    expect(ids(scene)).toEqual(["on-1"]);

    await act(async () => openPage!(blank("page-2")));
    expect(ids(scene)).toEqual(["on-2"]);

    await act(async () => openPage!(blank("page-1")));
    expect(ids(scene)).toEqual(["on-1"]);
  });

  it("names the open page on what the tutor draws, and sends a template's strokes when its page opens", async () => {
    vi.useFakeTimers();
    try {
      await mount({ canDraw: true, canPublish: true });
      const template = { ...blank("page-2"), elements: [stroke("axis")] };
      await act(async () => openPage!(template));
      await act(async () => {
        canvas!.updateScene({ elements: [stroke("axis"), stroke("curve")] });
        vi.advanceTimersByTime(100);
      });

      const frames = sent();
      expect(frames.every(({ body }) => body.page === "page-2")).toBe(true);
      expect(frames.flatMap(({ body }) => ids(body.elements!))).toEqual(["axis", "curve"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a catch-up", () => {
  it("is answered by a view-only student, with every page, to the asker only", async () => {
    await mount({ canDraw: false, canPublish: true });
    await deliver({ page: "page-1", elements: [stroke("on-1")] });
    await deliver({ page: "page-2", elements: [stroke("on-2")] });
    publishData.mockClear();

    await deliver({ catchUp: true }, "tutor-1");

    const answers = sent();
    expect(answers.map(({ body }) => [body.page, ids(body.elements!)])).toEqual([
      ["page-1", ["on-1"]],
      ["page-2", ["on-2"]],
    ]);
    expect(answers.every(({ to }) => to?.length === 1 && to[0] === "tutor-1")).toBe(true);
  });

  it("is not answered by an observer, who may not send", async () => {
    await mount({ canDraw: false, canPublish: false });
    await deliver({ page: "page-1", elements: [stroke("on-1")] });
    publishData.mockClear();

    await deliver({ catchUp: true }, "student-1");

    expect(sent()).toEqual([]);
  });
});

describe("a seat that only watches follows the work", () => {
  const at = (id: string, x: number) => ({ ...stroke(id), x, y: 50, width: 40, height: 40 });

  it("fits the board when a stroke lands past the edge of a phone", async () => {
    await mount({ canDraw: false, canPublish: true });
    await deliver({ page: "page-1", elements: [at("far-right", 900)] });
    expect(scrollToContent).toHaveBeenCalledWith(undefined, expect.objectContaining({ fitToViewport: true }));
  });

  it("leaves the student's own pan alone for a stroke already in view", async () => {
    await mount({ canDraw: false, canPublish: true });
    await deliver({ page: "page-1", elements: [at("in-view", 100)] });
    expect(scrollToContent).not.toHaveBeenCalled();
  });

  it("never moves a drawer's view", async () => {
    await mount({ canDraw: true, canPublish: true });
    await deliver({ page: "page-1", elements: [at("far-right", 900)] });
    expect(scrollToContent).not.toHaveBeenCalled();
  });
});
