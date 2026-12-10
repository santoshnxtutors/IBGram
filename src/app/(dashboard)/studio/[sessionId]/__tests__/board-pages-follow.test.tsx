import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { type BoardPage, pagesFrame } from "@/lib/studio/pages";

/**
 * The class follows the tutor's page.
 *
 * `select` used to change the page on one screen only: the tutor said "look at
 * page 3" and the student's board stayed on page 1, with nothing to say so.
 */

vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  deleteTemplateAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  saveTemplateAction: vi.fn(async () => undefined),
  syllabusSuggestionsAction: vi.fn(async () => []),
  tagPageAction: vi.fn(async () => undefined),
}));

const { BoardPages } = await import("../BoardPages");
const { addPageAction, listTemplatesAction } = await import("../pages-actions");

type Sender = { identity: string; attributes?: Record<string, string> };
type Handler = (payload: Uint8Array, participant: Sender | undefined, kind: unknown, topic?: string) => void;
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
  localParticipant: { identity: "me", publishData },
};

const TUTOR: Sender = { identity: "tutor-1", attributes: { role: "tutor" } };
const STUDENT: Sender = { identity: "student-1", attributes: { role: "student" } };

const page = (id: string, seq: number): BoardPage => ({
  id,
  version: 1,
  versionNonce: 1,
  seq,
  tag: { subject: "", reference: "" },
  elements: [],
});
const RAIL = [page("page-1", 1), page("page-2", 2), page("page-3", 3)];

async function deliver(frame: string, from: Sender, topic = "pages") {
  await act(async () => {
    for (const handler of handlers) handler(new TextEncoder().encode(frame), from, undefined, topic);
  });
}

function published() {
  return publishData.mock.calls.map(([payload, options]) => ({
    body: JSON.parse(new TextDecoder().decode(payload)) as { pages?: BoardPage[]; open?: string },
    options: options as { topic?: string; destinationIdentities?: string[] },
  }));
}

const onOpenPage = vi.fn();

beforeEach(() => {
  handlers.clear();
  publishData.mockClear();
  onOpenPage.mockClear();
});

afterEach(cleanup);

describe("a student's rail", () => {
  it("turns to the page the tutor opens", async () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit={false} canPublish elements={[]} onOpenPage={onOpenPage} />);

    await deliver(pagesFrame(RAIL, "page-3"), TUTOR);

    expect(screen.getByRole("status").textContent).toBe("Page 3 of 3");
    expect(onOpenPage).toHaveBeenLastCalledWith(expect.objectContaining({ id: "page-3" }));
  });

  it("does not turn because another student says so", async () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit={false} canPublish elements={[]} onOpenPage={onOpenPage} />);
    await deliver(pagesFrame(RAIL, "page-2"), TUTOR);

    await deliver(pagesFrame(null, "page-3"), STUDENT);

    expect(screen.getByRole("status").textContent).toBe("Page 2 of 3");
  });

  it("answers a reloading tutor's catch-up with the rail, to them only, and leads nobody", async () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit={false} canPublish elements={[]} onOpenPage={onOpenPage} />);
    await deliver(pagesFrame(RAIL, "page-2"), TUTOR);
    publishData.mockClear();

    await deliver(JSON.stringify({ catchUp: true }), TUTOR, "board");

    const [answer] = published();
    expect(answer?.options).toMatchObject({ topic: "pages", destinationIdentities: ["tutor-1"] });
    expect(answer?.body.pages?.map((p) => p.id)).toEqual(["page-1", "page-2", "page-3"]);
    expect(answer?.body.open).toBeUndefined();
  });
});

describe("the tutor's rail", () => {
  it("tells the class which page it turned to", async () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);
    await deliver(pagesFrame(RAIL, null), STUDENT);
    publishData.mockClear();

    fireEvent.click(screen.getByRole("tab", { name: "Page 2, untagged" }));

    expect(published().map(({ body, options }) => [options.topic, body.open])).toEqual([["pages", "page-2"]]);
  });

  it("brings the class to page 1 with it when it (re)loads", () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);

    expect(published().map(({ body, options }) => [options.topic, body.open, body.pages])).toEqual([
      ["pages", "page-1", undefined],
    ]);
  });

  it("drops a frame quietly when the connection has closed", async () => {
    // Found 9 Dec: a send mid-reconnect rejected with "cannot negotiate on
    // closed engine", unhandled, into the console. The catch-up resends it.
    // A plain function, not vi.fn: a spy attaches its own handler to the
    // promise it returns, so its rejection is never "unhandled".
    let sends = 0;
    const closed = {
      ...room,
      localParticipant: {
        identity: "me",
        publishData: () => {
          sends += 1;
          return Promise.reject(new Error("cannot negotiate on closed engine"));
        },
      },
    };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      render(<BoardPages room={closed as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sends).toBeGreaterThan(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("sends nothing until the room connects, then brings the class to page 1", async () => {
    // Found 9 Dec in e2e: LiveKit logs a refused send to the console itself, so a catch is not enough.
    const connected = new Set<() => void>();
    const connecting = {
      ...room,
      state: "connecting",
      on: (event: string, handler: Handler & (() => void)) => {
        if (event === RoomEvent.Connected) connected.add(handler);
        else room.on(event, handler);
      },
      off: (event: string, handler: Handler & (() => void)) => {
        connected.delete(handler);
        room.off(event, handler);
      },
    };
    render(<BoardPages room={connecting as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);
    expect(publishData).not.toHaveBeenCalled();

    connecting.state = "connected";
    await act(async () => {
      for (const handler of connected) handler();
    });
    expect(published().map(({ body }) => body.open)).toEqual(["page-1"]);
  });

  it("is announced by nobody but the tutor", () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit={false} canPublish elements={[]} onOpenPage={onOpenPage} />);

    expect(publishData).not.toHaveBeenCalled();
  });

  it("never follows anybody else's page", async () => {
    render(<BoardPages room={room as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);

    await deliver(pagesFrame(RAIL, "page-3"), TUTOR);

    expect(screen.getByRole("status").textContent).toBe("Page 1 of 3");
  });

  it("records a page inserted from a template with the template's tag, which the recap reads", async () => {
    const tag = { subject: "Maths AA HL", reference: "5.6 Integration" };
    vi.mocked(listTemplatesAction).mockResolvedValueOnce([{ id: "t-1", name: "Axis pair", tag, elements: [], savedAt: 1 }]);
    render(<BoardPages room={room as never} roomId="room-1" canEdit elements={[]} onOpenPage={onOpenPage} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.keyDown(window, { key: "1", altKey: true });

    expect(screen.getByRole("tab", { name: "Page 2, tagged Maths AA HL · 5.6 Integration" })).toBeTruthy();
    expect(vi.mocked(addPageAction)).toHaveBeenCalledWith({ roomId: "room-1", pageId: expect.any(String), seq: 2, ...tag });
  });
});
