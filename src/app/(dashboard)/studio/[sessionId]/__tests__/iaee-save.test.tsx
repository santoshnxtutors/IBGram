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
  state: "connected",
  on: (event: string, listener: Listener) => {
    if (event === RoomEvent.DataReceived) listeners.add(listener);
    return room;
  },
  off: (_event: string, listener: Listener) => {
    listeners.delete(listener);
    return room;
  },
  registerTextStreamHandler: () => {},
  unregisterTextStreamHandler: () => {},
  localParticipant: { publishData: vi.fn(async () => {}), sendText: vi.fn(async () => {}) },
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
  vi.unstubAllGlobals();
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
        listener(
          new TextEncoder().encode(JSON.stringify(frame)),
          { identity: "tutor-1", attributes: { role: "tutor" } },
          undefined,
          "iaee",
        );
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

/**
 * A save that failed was forgotten: the draft counted as saved until the next
 * edit, so the last thing typed before a pause could be lost with nothing said.
 */
describe("a save that does not get through", () => {
  const FAILURES = [
    ["refuses it", () => Promise.resolve({ ok: false })],
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
  ] as const;
  const lastSaved = () =>
    (actions.save.mock.calls.at(-1) as unknown as [{ paragraphs: Array<{ text: string }> }])[0].paragraphs[0]!.text;

  async function typeAndFail(fail: () => Promise<unknown>) {
    actions.save.mockImplementationOnce(fail as never);
    const view = await open();
    fireEvent.change(screen.getByLabelText("Paragraph"), { target: { value: "The research question" } });
    expect(actions.save).toHaveBeenCalledTimes(1);
    // The answer arrives.
    await act(async () => {});
    return view;
  }

  it.each(FAILURES)("says the draft is not saved when the server %s, and tries again with nothing more typed", async (_, fail) => {
    await typeAndFail(fail);
    expect(screen.getByRole("alert").textContent).toMatch(/not saved/);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(actions.save).toHaveBeenCalledTimes(2);
    expect(lastSaved()).toBe("The research question");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(FAILURES)("is sent again when the panel closes, when the server %s", async (_, fail) => {
    const view = await typeAndFail(fail);

    view.unmount();
    expect(actions.save).toHaveBeenCalledTimes(2);
    expect(lastSaved()).toBe("The research question");
  });

  it("is sent again when the panel closes before the page has drawn that answer", async () => {
    actions.save.mockResolvedValueOnce({ ok: false });
    const view = await open();
    fireEvent.change(screen.getByLabelText("Paragraph"), { target: { value: "The research question" } });

    await act(async () => {
      // Long enough for the answer to arrive, with nothing drawn in between.
      await Promise.resolve();
      await Promise.resolve();
      view.unmount();
    });
    expect(actions.save).toHaveBeenCalledTimes(2);
    expect(lastSaved()).toBe("The research question");
  });

  it("goes on trying while it goes on failing, and says so until one is kept", async () => {
    actions.save.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: false });
    await open();
    fireEvent.change(screen.getByLabelText("Paragraph"), { target: { value: "The research question" } });

    // Still said after the second failure, and gone once the third is kept.
    for (const [calls, said] of [[2, true], [3, false]] as const) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(actions.save).toHaveBeenCalledTimes(calls);
      expect(screen.queryByRole("alert") !== null).toBe(said);
    }

    // And stops once it is kept.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(actions.save).toHaveBeenCalledTimes(3);
  });

  it("reloads the page when it is older than the server", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    sessionStorage.clear();
    await typeAndFail(() =>
      Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says nothing while saves are getting through", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Paragraph"), { target: { value: "The research question" } });
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a draft that does not open", () => {
  it("says so and opens on Try again, instead of 'Opening the draft…' for ever", async () => {
    actions.load.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("The draft did not open");
    expect(screen.queryByText("Opening the draft…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Paragraph")).toBeInTheDocument();
    expect(actions.load).toHaveBeenCalledTimes(2);
  });
});
