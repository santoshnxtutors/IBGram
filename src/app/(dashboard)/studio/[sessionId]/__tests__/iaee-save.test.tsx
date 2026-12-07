import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

/**
 * When the IA / EE draft is written to the database.
 *
 * The save sat in an effect's cleanup with the draft in its dependencies, and
 * React runs a cleanup on every dependency change. So every keystroke — and
 * every edit that merely ARRIVED from the other person — wrote the whole
 * document, from both browsers, and the 20-second throttle beside it never
 * applied: up to ten full-document rows a second per room.
 */

const actions = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../iaee-actions", () => ({
  loadIaEeAction: actions.load,
  saveIaEeAction: actions.save,
  listIaEeRevisionsAction: vi.fn(async () => []),
  restoreIaEeRevisionAction: vi.fn(async () => ({ ok: false, error: "" })),
}));

const { IaEeDocument } = await import("../IaEeDocument");

type Listener = (payload: Uint8Array, participant: unknown, kind: unknown, topic?: string) => void;

const listeners = new Set<Listener>();
const room = {
  on: (event: string, listener: Listener) => {
    if (event === RoomEvent.DataReceived) listeners.add(listener);
    return room;
  },
  off: (_event: string, listener: Listener) => {
    listeners.delete(listener);
    return room;
  },
  localParticipant: { publishData: vi.fn(async () => {}) },
};

const PARAGRAPH = { id: "p1", version: 1, versionNonce: 1, text: "", criterion: null };

async function open() {
  const view = render(<IaEeDocument room={room as never} roomId="room-1" canEdit />);
  // The stored draft arrives.
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  actions.load.mockResolvedValue({ setId: "ee", title: "", paragraphs: [PARAGRAPH], checklist: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("saving the draft", () => {
  it("saves a burst of typing once at once and once more when the throttle allows — not per keystroke", async () => {
    await open();
    const box = screen.getByLabelText("Paragraph");

    for (const text of ["T", "Th", "The", "The r", "The re"]) {
      fireEvent.change(box, { target: { value: text } });
    }
    expect(actions.save).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(actions.save).toHaveBeenCalledTimes(2);
    const last = actions.save.mock.calls.at(-1) as unknown as [{ paragraphs: Array<{ text: string }> }];
    expect(last[0].paragraphs[0]!.text).toBe("The re");
  });

  it("writes nothing for an edit that only arrived from the other person", async () => {
    const view = await open();

    await act(async () => {
      const frame = { paragraphs: [{ ...PARAGRAPH, version: 4, text: "typed by the tutor" }] };
      for (const listener of listeners) {
        listener(new TextEncoder().encode(JSON.stringify(frame)), { identity: "tutor-1" }, undefined, "iaee");
      }
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>("Paragraph").value).toBe("typed by the tutor");

    view.unmount();
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("saves what is still waiting when the panel closes", async () => {
    const view = await open();
    const box = screen.getByLabelText("Paragraph");
    fireEvent.change(box, { target: { value: "first" } });
    fireEvent.change(box, { target: { value: "first and last" } });
    expect(actions.save).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(actions.save).toHaveBeenCalledTimes(2);
    const last = actions.save.mock.calls.at(-1) as unknown as [{ paragraphs: Array<{ text: string }> }];
    expect(last[0].paragraphs[0]!.text).toBe("first and last");
  });
});
