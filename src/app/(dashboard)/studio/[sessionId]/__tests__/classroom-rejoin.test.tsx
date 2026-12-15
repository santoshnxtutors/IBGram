import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConnectionQuality, ConnectionState, DisconnectReason, type Room, RoomEvent, Track } from "livekit-client";

import { RECONNECT_WINDOW_MS } from "@/lib/student/preflight";
import type { StageView } from "@/lib/studio/moderation";
import { TOKEN_TTL_SECONDS } from "@/lib/studio/tokens";

/**
 * What the classroom does when the line goes — the path that used to end in a
 * dead screen.
 *
 * Three things were true before this file existed, and none was a type error:
 *
 *   - Only `ROOM_DELETED` and `PARTICIPANT_REMOVED` were handled. Every other
 *     `Disconnected` — LiveKit giving up, the signal socket closing, a session
 *     the server had forgotten — left the full classroom on screen, connected
 *     to nothing, with buttons that still said the microphone was on.
 *   - The page's token lives five minutes and nothing ever asked for another,
 *     so a student who read the pre-flight for five minutes was refused at the
 *     handshake and told to check their internet.
 *   - `reconnectPlan` described all of this — backoff, a two-minute window, a
 *     Rejoin button, the waiting room — and had no caller.
 *
 * So these assert on what a render can see: which token `Room.connect` is
 * handed, what is on screen, and how many times the server was asked. A test
 * that only checked the plan was consulted would have passed on a dead screen.
 */

const PAGE = { url: "wss://sfu.example/main", token: "page-token" };
const FRESH = { url: "wss://sfu.example/main", token: "fresh-token" };

const t = vi.hoisted(() => ({
  /** Every `(url, token)` any room was asked to connect with, in order. */
  connects: [] as Array<[string, string]>,
  /** Every `Room` the classroom built: the class first, then any breakout. */
  rooms: [] as unknown[],
  /** How many of the next `connect()` calls fail, as a dead socket would. */
  failConnects: 0,
  rejoin: vi.fn(),
  /** What the pre-flight stub hands the room on "Go in". */
  devices: { cameraId: null, microphoneId: null, video: true } as {
    cameraId: string | null;
    microphoneId: string | null;
    video: boolean;
  },
  side: { url: "wss://sfu.example/side", token: "breakout-token" },
  /** `canDraw` as each render of the board was handed it. */
  boardCanDraw: [] as boolean[],
  /** `tab` as each render of the side panel was handed it. */
  sideTabs: [] as string[],
  /** The latest props of the panels the room reaches into, or hears from. */
  board: null as { flushRef: { current: (() => Promise<void>) | null } } | null,
  note: null as { flushRef?: { current: (() => Promise<void>) | null } } | null,
  panel: null as {
    shown: boolean;
    onState: (state: { unread: number; doubts: number; hands: number; handUp: boolean }) => void;
    handRef: { current: (() => void) | null };
  } | null,
  polls: null as { keysOn: boolean; onAsked: () => void } | null,
  preloadBoard: vi.fn(),
  leaveStudio: vi.fn(),
  endStudio: vi.fn(),
}));

/**
 * A real `Room` with its socket taken out — subclassed rather than spied on,
 * because `connect` is an instance field on LiveKit's `Room`, not a prototype
 * method. The enums, the event emitter and `remoteParticipants` stay real, so
 * a test can raise the same `Disconnected` LiveKit would.
 */
vi.mock("livekit-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-client")>();
  class TestRoom extends actual.Room {
    constructor(...args: ConstructorParameters<typeof actual.Room>) {
      super(...args);
      this.localParticipant.setName = async () => {};
      t.rooms.push(this);
    }
    connect = async (url: string, token: string) => {
      t.connects.push([url, token]);
      if (t.failConnects > 0) {
        t.failConnects -= 1;
        // As LiveKit does: a failed `connect()` raises `Disconnected` before it
        // rejects, which is what would start a second loop beside the first.
        this.emit(actual.RoomEvent.Disconnected, actual.DisconnectReason.JOIN_FAILURE);
        throw new Error("could not establish signal connection");
      }
    };
    disconnect = async () => {};
  }
  return { ...actual, Room: TestRoom };
});

vi.mock("../rejoin-actions", () => ({ rejoinStudioAction: t.rejoin }));

/**
 * `WaitingRoom` needs the app router to call `router.refresh()`, which a unit
 * test does not have. Its own behaviour is not under test here — only that
 * the classroom hands over to it, with `joinStudio`'s sentence.
 */
vi.mock("../WaitingRoom", () => ({
  WaitingRoom: ({ message }: { message: string }) => <p data-testid="waiting-room">{message}</p>,
}));

/** "Go in", having handed over whatever `t.devices` says the pre-flight found. */
vi.mock("../Preflight", () => ({
  Preflight: ({
    onEnter,
    onDevices,
  }: {
    onEnter?: () => void;
    onDevices?: (devices: typeof t.devices) => void;
  }) => (
    <button
      type="button"
      onClick={() => {
        onDevices?.(t.devices);
        onEnter?.();
      }}
    >
      go in
    </button>
  ),
}));

/** The tutor splitting the class, reduced to the hand-over it ends in. */
vi.mock("../Breakout", () => ({
  Breakout: ({ onEnterBreakout }: { onEnterBreakout: (entry: typeof t.side & { providerRoomId: string }) => void }) => (
    <button type="button" onClick={() => onEnterBreakout({ ...t.side, providerRoomId: "ibgram-r1-b2" })}>
      enter breakout
    </button>
  ),
}));

// The panels each own a server action, so rendering them would reach Prisma.
// `Controls` and `Refused` stay real: the bar and the refusal screen are part
// of what these tests check.
vi.mock("../actions", () => ({
  leaveStudioAction: t.leaveStudio,
  endStudioAction: t.endStudio,
  reportGradeAction: vi.fn(),
}));
vi.mock("../preflight-actions", () => ({ savePreflightAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("../Annotate", () => ({ Annotate: () => null }));
vi.mock("../AttendanceConfirm", () => ({ AttendanceConfirm: () => null }));
vi.mock("../Board", () => ({
  Board: (props: { canDraw: boolean } & NonNullable<typeof t.board>) => {
    t.boardCanDraw.push(props.canDraw);
    t.board = props;
    return null;
  },
  preloadBoard: t.preloadBoard,
}));
vi.mock("../HandQueue", () => ({
  HandQueue: () => null,
  useSpotlight: () => ({ spotlight: null, setSpotlight: () => {} }),
}));
vi.mock("../IaEeDocument", () => ({ IaEeDocument: () => null }));
vi.mock("../InRoomNote", () => ({
  InRoomNote: (props: NonNullable<typeof t.note>) => {
    t.note = props;
    return null;
  },
}));
vi.mock("../Lobby", () => ({ Lobby: () => null }));
vi.mock("../MathsBoard", () => ({ MathsBoard: () => null }));
vi.mock("../PastPaper", () => ({ PastPaper: () => null }));
vi.mock("../Polls", () => ({
  Polls: (props: NonNullable<typeof t.polls>) => {
    t.polls = props;
    return null;
  },
}));
vi.mock("../Recap", () => ({ Recap: () => null }));
vi.mock("../SidePanel", () => ({
  SidePanel: (props: { tab: string } & NonNullable<typeof t.panel>) => {
    t.sideTabs.push(props.tab);
    t.panel = props;
    return null;
  },
}));
vi.mock("../VideoTile", () => ({ VideoTile: () => null }));
vi.mock("../Whisper", () => ({ Whisper: () => null }));

import { Classroom } from "../Classroom";

let here: { href: string };

beforeEach(() => {
  vi.useFakeTimers();
  t.connects.length = 0;
  t.rooms.length = 0;
  t.failConnects = 0;
  t.boardCanDraw.length = 0;
  t.sideTabs.length = 0;
  t.devices = { cameraId: null, microphoneId: null, video: true };
  t.rejoin.mockReset();
  t.rejoin.mockResolvedValue({ ok: true, ...FRESH });
  t.preloadBoard.mockReset();
  t.leaveStudio.mockReset().mockResolvedValue(undefined);
  t.endStudio.mockReset().mockResolvedValue(true);
  // A tutor's tab is remembered across a reload.
  sessionStorage.clear();

  here = { href: "http://localhost/studio/ts_1/" };
  Object.defineProperty(window, "location", { configurable: true, value: here });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Let timers, the awaited actions and the renders they cause all land. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function element(props: { token?: string; role?: "tutor" | "student" } = {}) {
  return (
    <Classroom
      token={props.token ?? PAGE.token}
      url={PAGE.url}
      expiresIn={TOKEN_TTL_SECONDS}
      roomId="r1"
      sessionId="ts_1"
      role={props.role ?? "student"}
      canPublish
      canModerate={props.role === "tutor"}
      displayName="Aarav"
    />
  );
}

async function enter(props: Parameters<typeof element>[0] = {}) {
  const view = render(element(props));
  await act(async () => {
    view.getByText("go in").click();
  });
  await settle();
  return view;
}

/** The class `Room` — the first one built. */
const classRoom = () => t.rooms[0] as Room;

/** The line going, as LiveKit reports it once it has stopped trying. */
function drop(room: Room, reason?: DisconnectReason) {
  act(() => {
    room.emit(RoomEvent.Disconnected, reason);
  });
}

describe("who holds the pen, and the one row of panel tabs", () => {
  it("gives the student a board to watch, not one to draw on", async () => {
    const view = await enter({ role: "student" });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    expect(t.boardCanDraw.length).toBeGreaterThan(0);
    expect(t.boardCanDraw.every((canDraw) => canDraw === false)).toBe(true);
  });

  it("gives the tutor the pen", async () => {
    const view = await enter({ role: "tutor" });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    expect(t.boardCanDraw.at(-1)).toBe(true);
  });

  it("leaves the canvas its own keys: a tool key there is not a room shortcut", async () => {
    const view = await enter({ role: "tutor" });
    const canvas = document.createElement("div");
    canvas.className = "excalidraw";
    canvas.tabIndex = 0;
    view.container.append(canvas);
    const board = () => view.getByRole("tab", { name: "Board" }).getAttribute("aria-selected");
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });

    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    });
    expect(board()).toBe("true");

    // The keys the board does not use still work there: a tutor opens the notes
    // and mutes without first clicking off what they are drawing.
    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    expect(view.getByRole("tab", { name: "Teach" }).getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    });
    expect(board()).toBe("false");
  });

  it("opens the doubts from the rail itself — no second tab row inside the chat", async () => {
    const view = await enter();
    expect(t.sideTabs.at(-1)).toBe("chat");
    await act(async () => {
      view.getByRole("tab", { name: "Doubts" }).click();
    });
    expect(t.sideTabs.at(-1)).toBe("doubts");
  });
});

/** The main tab that is open on this screen. */
const openTab = (view: ReturnType<typeof render>) =>
  [...view.getByRole("tablist", { name: "Classroom view" }).querySelectorAll('[aria-selected="true"]')].map((tab) => tab.textContent);
const press = (view: ReturnType<typeof render>, name: string | RegExp) =>
  act(async () => {
    fireEvent.click(view.getByRole("button", { name }));
  });
/** Is the chat, hands and polls panel on screen? */
const railShown = (view: ReturnType<typeof render>) => view.container.querySelector("#studio-side-panel")!.classList.contains("flex");

describe("the class goes where the tutor goes", () => {
  const said = vi.fn<(payload: Uint8Array, options?: { destinationIdentities?: string[] }) => Promise<void>>(async () => {});
  /** The tab each frame named, and who it was for. */
  const told = () =>
    said.mock.calls.map(([payload, options]) => [JSON.parse(new TextDecoder().decode(payload)).view, options?.destinationIdentities]);
  const online = (state = ConnectionState.Connected) => {
    Object.assign(classRoom(), { state });
    classRoom().localParticipant.publishData = said as never;
  };
  const tutorOn = (view: StageView | "elsewhere", role = "tutor") =>
    act(async () => {
      const payload = new TextEncoder().encode(JSON.stringify({ kind: "stage", view }));
      classRoom().emit(RoomEvent.DataReceived, payload, { identity: `${role}-1`, attributes: { role } } as never, undefined, "moderation");
    });

  beforeEach(() => {
    said.mockClear();
  });

  it("takes a student to the tutor's tab, and leaves them be when they look at something else", async () => {
    const view = await enter();
    await tutorOn("board");
    expect(openTab(view)).toEqual(["Board"]);

    await act(async () => {
      view.getByRole("tab", { name: "Graph" }).click();
    });
    // The same tab said again, as it is to everybody who arrives, moves nobody.
    await tutorOn("board");
    expect(openTab(view)).toEqual(["Graph"]);

    // But the way back is on screen, until they take it.
    expect(view.getByText(/Your tutor is on the board/)).toBeInTheDocument();
    await press(view, "Go there");
    expect(openTab(view)).toEqual(["Board"]);
    expect(view.queryByText(/Your tutor is/)).toBeNull();

    await tutorOn("paper");
    expect(openTab(view)).toEqual(["Paper"]);
  });

  it("never takes the board away because the tutor glanced at the faces", async () => {
    const view = await enter();
    await tutorOn("board");
    await tutorOn("people");
    expect(openTab(view)).toEqual(["Board"]);
    expect(view.getByText(/Your tutor is back on People/)).toBeInTheDocument();
  });

  it("is the tutor's doing only, and a tab this page has", async () => {
    const view = await enter();
    await tutorOn("board", "student");
    await tutorOn("elsewhere");
    expect(openTab(view)).toEqual(["People"]);
    expect(view.queryByText(/Your tutor is/)).toBeNull();
  });

  it("waits for somebody to finish writing in the main area, and not in the chat beside it", async () => {
    const view = await enter();
    const type = (parent: Element) => {
      const box = document.createElement("textarea");
      parent.append(box);
      fireEvent.keyDown(box, { key: "x" });
    };
    const stage = view.container.querySelector("#studio-side-panel")!.previousElementSibling!;
    type(stage);
    await tutorOn("board");
    expect(openTab(view)).toEqual(["People"]);
    expect(view.getByText(/Your tutor is on the board/)).toBeInTheDocument();

    await settle(11_000);
    type(view.container.querySelector("#studio-side-panel")!);
    await tutorOn("maths");
    expect(openTab(view)).toEqual(["Graph"]);
  });

  it("leaves somebody whose cursor is still in a field on the main area, however long they pause", async () => {
    const view = await enter();
    const box = document.createElement("textarea");
    view.container.querySelector("#studio-side-panel")!.previousElementSibling!.append(box);
    box.focus();
    fireEvent.keyDown(box, { key: "x" });
    await settle(11_000);
    await tutorOn("board");
    expect(openTab(view)).toEqual(["People"]);

    box.blur();
    await tutorOn("maths");
    expect(openTab(view)).toEqual(["Graph"]);
  });

  it("puts the shortcuts list away on Esc, and when focus leaves it", async () => {
    const view = await enter();
    const summary = view.getByTitle("Keyboard shortcuts");
    const list = summary.parentElement as HTMLDetailsElement;
    list.open = true;
    fireEvent.keyDown(summary, { key: "Escape" });
    expect(list.open).toBe(false);

    list.open = true;
    fireEvent.blur(summary, { relatedTarget: list.querySelector("div") });
    expect(list.open).toBe(true);
    fireEvent.blur(summary, { relatedTarget: document.body });
    expect(list.open).toBe(false);
  });

  it("stops saying where the tutor is once they have gone", async () => {
    const view = await enter();
    await tutorOn("board");
    await act(async () => {
      view.getByRole("tab", { name: "People" }).click();
    });
    expect(view.getByText(/Your tutor is on the board/)).toBeInTheDocument();
    act(() => {
      classRoom().emit(RoomEvent.ParticipantDisconnected, { identity: "tutor-1", attributes: { role: "tutor" } } as never);
    });
    expect(view.queryByText(/Your tutor is/)).toBeNull();
  });

  it("is said by the tutor on every change, to whoever arrives, and again when the line comes back", async () => {
    const view = await enter({ role: "tutor" });
    online();
    act(() => {
      classRoom().emit(RoomEvent.Connected);
    });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    expect(told()).toEqual([["people", undefined], ["board", undefined]]);

    said.mockClear();
    act(() => {
      classRoom().emit(RoomEvent.ParticipantActive, { identity: "student-9" } as never);
    });
    expect(told()).toEqual([["board", ["student-9"]]]);

    // The tab was changed while the line was down, and reached nobody.
    said.mockClear();
    online(ConnectionState.Reconnecting);
    await act(async () => {
      view.getByRole("tab", { name: "Graph" }).click();
    });
    expect(told()).toEqual([]);
    online();
    act(() => {
      classRoom().emit(RoomEvent.Reconnected);
    });
    expect(told()).toEqual([["maths", undefined]]);
  });

  it("is said by nobody else, and the tutor follows nobody", async () => {
    const student = await enter();
    online();
    await act(async () => {
      student.getByRole("tab", { name: "Board" }).click();
    });
    expect(said).not.toHaveBeenCalled();
    student.unmount();

    t.rooms.length = 0;
    const tutor = await enter({ role: "tutor" });
    await tutorOn("board");
    expect(openTab(tutor)).toEqual(["People"]);
  });

  it("brings a tutor who reloads back to the tab the class is on, and a student to the faces", async () => {
    const first = await enter({ role: "tutor" });
    await act(async () => {
      first.getByRole("tab", { name: "Board" }).click();
    });
    first.unmount();
    const back = await enter({ role: "tutor" });
    expect(openTab(back)).toEqual(["Board"]);
    back.unmount();
    expect(openTab(await enter())).toEqual(["People"]);
  });
});

describe("full screen", () => {
  it("keeps the microphone, a hand and the chat in reach of a student, and gives the room back as it was", async () => {
    const view = await enter();
    const raise = vi.fn();
    t.panel!.handRef.current = raise;
    expect(railShown(view)).toBe(true);

    await press(view, /Full screen/);
    expect(railShown(view)).toBe(false);
    for (const label of ["Unmute", "Raise hand", "Chat", "Leave full screen"]) expect(view.getByTitle(label)).toBeInTheDocument();

    fireEvent.click(view.getByTitle("Raise hand"));
    expect(raise).toHaveBeenCalledTimes(1);
    act(() => t.panel!.onState({ unread: 0, doubts: 0, hands: 1, handUp: true }));
    // The name says it is up; a pressed state on "Lower hand" would say the opposite.
    expect(view.getByTitle("Lower hand")).not.toHaveAttribute("aria-pressed");

    await press(view, "Chat");
    expect(railShown(view)).toBe(true);
    expect(t.panel!.shown).toBe(true);
    await press(view, "Chat");
    expect(railShown(view)).toBe(false);

    fireEvent.click(view.getByTitle("Leave full screen"));
    expect(view.queryByTitle("Leave full screen")).toBeNull();
    expect(railShown(view)).toBe(true);
  });

  it("shows a tutor whose hand is up, and what was said, without leaving the board", async () => {
    const view = await enter({ role: "tutor" });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    await press(view, /Full screen/);
    act(() => t.panel!.onState({ unread: 4, doubts: 0, hands: 2, handUp: false }));

    expect(view.getByRole("button", { name: "Hands, 2 new" })).toBeInTheDocument();
    expect(view.getByRole("button", { name: "Chat, 4 new" })).toBeInTheDocument();
    // The board's own row has the way out, beside its other buttons.
    expect(view.queryByTitle("Leave full screen")).toBeNull();

    await press(view, "Hands, 2 new");
    expect(railShown(view)).toBe(true);
    expect(view.getByRole("tab", { name: /Hands/ })).toHaveAttribute("aria-selected", "true");
  });

  it("puts the student's hand on the bar, and gives the tutor none", async () => {
    const view = await enter();
    const raise = vi.fn();
    t.panel!.handRef.current = raise;
    expect(view.getByRole("button", { name: "Raise hand" })).toBeDisabled();
    act(() => {
      classRoom().emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
    });

    fireEvent.click(view.getByRole("button", { name: "Raise hand" }));
    expect(raise).toHaveBeenCalledTimes(1);
    act(() => t.panel!.onState({ unread: 0, doubts: 0, hands: 1, handUp: true }));
    expect(view.getByRole("button", { name: "Lower hand" })).not.toHaveAttribute("aria-pressed");
    view.unmount();

    const tutor = await enter({ role: "tutor" });
    expect(tutor.queryByRole("button", { name: /^(Raise|Lower) hand$/ })).toBeNull();
  });

  it("ends with Escape, where the browser has no full screen of its own", async () => {
    const view = await enter();
    await press(view, /Full screen/);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByTitle("Leave full screen")).toBeNull();
  });

  it("gives an observer no microphone and no hand", async () => {
    const view = render(
      <Classroom token="t" url={PAGE.url} expiresIn={300} roomId="r1" sessionId="ts_1" role="staff" canPublish={false} canModerate={false} displayName="Ops" />,
    );
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();
    await press(view, /Full screen/);
    expect(view.getByTitle("Chat")).toBeInTheDocument();
    for (const label of ["Unmute", "Raise hand", "Hands"]) expect(view.queryByTitle(label)).toBeNull();
  });
});

describe("what nobody has looked at yet", () => {
  it("is counted on its own tab, and on the panel's button while the panel is away", async () => {
    const view = await enter({ role: "tutor" });
    act(() => t.panel!.onState({ unread: 3, doubts: 2, hands: 1, handUp: false }));

    expect(view.getByRole("tab", { name: /^Doubts ?2 new$/ })).toBeInTheDocument();
    expect(view.getByRole("tab", { name: /^Hands ?1 new$/ })).toBeInTheDocument();
    // Not on the one being read.
    expect(view.getByRole("tab", { name: "Chat" })).toBeInTheDocument();

    await press(view, /Hide panel/);
    expect(view.getByRole("button", { name: /Show panel/ })).toHaveTextContent("6 new");
    expect(view.getByRole("tab", { name: /^Chat ?3 new$/ })).toBeInTheDocument();
  });

  it("brings a poll forward, but not out from under somebody typing", async () => {
    const view = await enter();
    const polls = () => view.getByRole("tab", { name: /Polls/ });
    const box = document.createElement("textarea");
    view.container.append(box);
    box.focus();
    act(() => t.polls!.onAsked());
    expect(polls()).toHaveAttribute("aria-selected", "false");
    expect(polls()).toHaveTextContent("1 new");

    box.blur();
    act(() => t.polls!.onAsked());
    expect(polls()).toHaveAttribute("aria-selected", "true");
    expect(polls()).not.toHaveTextContent("new");
    expect(t.polls!.keysOn).toBe(true);
  });
});

describe("a tutor's board is fetched before they ask for it", () => {
  const up = () =>
    act(() => {
      classRoom().emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
    });

  it("a moment after the call is up", async () => {
    await enter({ role: "tutor" });
    up();
    await settle(2_000);
    expect(t.preloadBoard).not.toHaveBeenCalled();
    await settle(2_000);
    expect(t.preloadBoard).toHaveBeenCalledTimes(1);
  });

  it("not on a line too weak to carry it beside their voice, and not for a student", async () => {
    t.devices = { cameraId: null, microphoneId: null, video: false };
    await enter({ role: "tutor" });
    up();
    await settle(10_000);
    cleanup();
    t.rooms.length = 0;
    t.devices = { cameraId: null, microphoneId: null, video: true };
    await enter();
    up();
    await settle(10_000);
    expect(t.preloadBoard).not.toHaveBeenCalled();
  });
});

describe("going out of the room", () => {
  const end = async (view: ReturnType<typeof render>) => {
    await press(view, "End class");
    await press(view, "Yes, end it");
    await settle();
  };

  it("saves the board before it ends the class, because the server refuses it afterwards", async () => {
    const order: string[] = [];
    const view = await enter({ role: "tutor" });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    let saved = () => {};
    t.board!.flushRef.current = () =>
      new Promise((resolve) => {
        saved = () => {
          order.push("saved");
          resolve();
        };
      });
    t.endStudio.mockImplementation(async () => order.push("ended") > 0);

    await end(view);
    expect(view.getByRole("button", { name: "Ending…" })).toBeDisabled();
    expect(order).toEqual([]);

    await act(async () => saved());
    await settle();
    expect(order).toEqual(["saved", "ended"]);
    expect(here.href).toBe("/tutor/schedule/");
  });

  it.each([
    ["the call fails", () => t.endStudio.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
    // Leaving on that left the class open, with the student alone in it.
    ["the server refuses it", () => t.endStudio.mockResolvedValueOnce(false)],
  ])("says so when the class could not be ended because %s, and lets them press again", async (_why, fail) => {
    fail();
    const view = await enter({ role: "tutor" });
    await end(view);

    expect(view.getByRole("alert")).toHaveTextContent(/could not be ended/);
    expect(here.href).toBe("http://localhost/studio/ts_1/");
    await press(view, "Yes, end it");
    await settle();
    expect(here.href).toBe("/tutor/schedule/");
  });

  it("sends the lesson note's last typing before the class ends, and before the tutor leaves", async () => {
    const order: string[] = [];
    t.endStudio.mockImplementation(async () => order.push("ended") > 0);
    t.leaveStudio.mockImplementation(async () => void order.push("left"));
    const sent = () =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          order.push("note sent");
          resolve();
        }, 50),
      );

    const ending = await enter({ role: "tutor" });
    await act(async () => {
      ending.getByRole("tab", { name: "Teach" }).click();
    });
    t.note!.flushRef!.current = sent;
    await end(ending);
    await settle(80);
    expect(order).toEqual(["note sent", "ended"]);
    ending.unmount();

    order.length = 0;
    const leaving = await enter({ role: "tutor" });
    await act(async () => {
      leaving.getByRole("tab", { name: "Teach" }).click();
    });
    t.note!.flushRef!.current = sent;
    await press(leaving, "Leave");
    await settle(80);
    expect(order).toEqual(["note sent", "left"]);
  });

  it("lets somebody leave when the leaving could not be noted", async () => {
    t.leaveStudio.mockRejectedValue(new TypeError("Failed to fetch"));
    const view = await enter();
    await press(view, "Leave");
    await settle();
    expect(here.href).toBe("/student/schedule/");
  });
});

describe("the token the room is entered on", () => {
  it("is the page's own while it is fresh, with no second round trip", async () => {
    await enter();
    expect(t.connects).toEqual([[PAGE.url, PAGE.token]]);
    expect(t.rejoin).not.toHaveBeenCalled();
  });

  it("is swapped when the pre-flight sat open past the token's life", async () => {
    const view = render(element());
    // Five minutes reading the pre-flight — fixing a headset, or simply early.
    await settle(TOKEN_TTL_SECONDS * 1000);
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();

    // Presenting the old one fails at the handshake with a sentence about the
    // student's internet. The expired token must never have been tried.
    expect(t.rejoin).toHaveBeenCalledTimes(1);
    expect(t.connects).toEqual([[FRESH.url, FRESH.token]]);
  });
});

describe("a dropped line", () => {
  it.each([
    ["LiveKit giving up", undefined],
    ["the signal socket closing", DisconnectReason.SIGNAL_CLOSE],
    ["a session the server no longer knows", DisconnectReason.STATE_MISMATCH],
  ])("is rejoined on a fresh token after %s", async (_, reason) => {
    const view = await enter();

    drop(classRoom(), reason);
    expect(view.getByText(/Getting you back into the lesson/)).toBeInTheDocument();

    // The first retry is immediate: the common drop is a tunnel, and the
    // socket is usually back at once.
    await settle();
    expect(t.rejoin).toHaveBeenCalledWith({ sessionId: "ts_1" });
    expect(t.connects.at(-1)).toEqual([FRESH.url, FRESH.token]);
    expect(view.queryByText(/Getting you back into the lesson/)).toBeNull();
  });

  it("stops the buttons claiming the microphone is still on", async () => {
    // LiveKit stops the local tracks when it closes a room for good. A bar
    // still reading "Mute" is a tutor talking into a microphone that is off.
    const view = await enter();
    act(() => {
      classRoom().emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
    });
    classRoom().localParticipant.setMicrophoneEnabled = vi.fn(async () => undefined);
    await act(async () => {
      view.getByRole("button", { name: "Unmute" }).click();
    });
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();

    t.rejoin.mockReturnValue(new Promise(() => {}));
    drop(classRoom());
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
  });

  it("backs off, and stops at two minutes with a Rejoin button instead of spinning", async () => {
    const view = await enter();
    t.rejoin.mockRejectedValue(new TypeError("Failed to fetch"));

    drop(classRoom());
    await settle(RECONNECT_WINDOW_MS - 1);

    // Still trying by itself, and on a backoff rather than a tight loop:
    // 0, 1, 3, 7, 15 seconds, then every 15 — eleven attempts in the window.
    expect(view.queryByRole("button", { name: "Rejoin" })).toBeNull();
    expect(t.rejoin).toHaveBeenCalledTimes(11);

    await settle(30_000);
    expect(view.getByRole("alert")).toHaveTextContent(/Tap Rejoin/);

    // The silent loop is over. A student watching a spinner for ten minutes
    // assumes the product is broken and goes to find the Meet link.
    const asked = t.rejoin.mock.calls.length;
    await settle(10 * 60_000);
    expect(t.rejoin).toHaveBeenCalledTimes(asked);

    // ...but the room may well still be open, so the button has to work.
    t.rejoin.mockResolvedValue({ ok: true, ...FRESH });
    await act(async () => {
      view.getByRole("button", { name: "Rejoin" }).click();
    });
    await settle();
    expect(t.connects.at(-1)).toEqual([FRESH.url, FRESH.token]);
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("keeps trying through a socket that is not back yet, one attempt at a time", async () => {
    // The token arrives but the SFU is still unreachable: a failed attempt
    // like any other. Each failure also raises `Disconnected`, and treating
    // that as a fresh drop would run two ladders at once, doubling every
    // request — so the count below is exact.
    const view = await enter();
    t.failConnects = 2;

    drop(classRoom());
    await settle(3_000);

    expect(t.connects.slice(1)).toEqual([
      [FRESH.url, FRESH.token],
      [FRESH.url, FRESH.token],
      [FRESH.url, FRESH.token],
    ]);
    expect(view.queryByText(/Getting you back into the lesson/)).toBeNull();
  });

  it("treats an outage on our side as a failed attempt, not a verdict", async () => {
    // `no-provider` says nothing about the student. Showing it as a refusal
    // would close the door on a lesson that comes back a second later.
    const view = await enter();
    t.rejoin
      .mockResolvedValueOnce({ ok: false, reason: "no-provider", message: "The classroom is not available right now." })
      .mockResolvedValueOnce({ ok: true, ...FRESH });

    drop(classRoom());
    await settle(1_000);

    expect(t.rejoin).toHaveBeenCalledTimes(2);
    expect(t.connects.at(-1)).toEqual([FRESH.url, FRESH.token]);
    expect(view.queryByText(/not available right now/)).toBeNull();
  });
});

describe("a rejoin the gate refuses", () => {
  const WAITING =
    "You are in the waiting room. Your tutor can see that you are here and will let you in — keep this page open.";

  it("goes back to the waiting room, and comes back in on the token the refresh brings", async () => {
    const view = await enter();
    t.rejoin.mockResolvedValue({ ok: false, reason: "waiting-for-admission", message: WAITING });

    drop(classRoom());
    await settle();

    // `joinStudio`'s sentence — the one this page shows on a reload.
    expect(view.getByTestId("waiting-room")).toHaveTextContent(WAITING);

    // The waiting room does the asking from here; a loop beside it would
    // knock on the server for a token it is not going to get.
    await settle(60_000);
    expect(t.rejoin).toHaveBeenCalledTimes(1);

    // The tutor lets them in. The waiting room's `router.refresh()` re-runs
    // `page.tsx`, which arrives here as a new token on the same component.
    view.rerender(element({ token: "admitted-token" }));
    await settle();

    expect(t.connects.at(-1)).toEqual([PAGE.url, "admitted-token"]);
    expect(view.queryByTestId("waiting-room")).toBeNull();
  });

  it("stops at once on a permanent refusal, with the join screen's own sentence", async () => {
    const view = await enter({ role: "tutor" });
    t.rejoin.mockResolvedValue({ ok: false, reason: "room-ended", message: "This class has ended." });

    drop(classRoom());
    await settle();

    expect(view.getByRole("heading", { name: "This class has ended" })).toBeInTheDocument();
    expect(view.getByText("This class has ended.")).toBeInTheDocument();
    // A tutor is sent back to their own timetable, not the student's. (The
    // slash is optional because `next/link` drops it outside a real build.)
    expect(view.getByRole("link", { name: "My timetable" })).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/tutor\/schedule\/?$/),
    );

    // Retrying a class that has ended is two minutes of being told nothing.
    await settle(5 * 60_000);
    expect(t.rejoin).toHaveBeenCalledTimes(1);
  });
});

describe("an end that was meant", () => {
  it.each([
    [DisconnectReason.ROOM_DELETED, "Your tutor ended the class."],
    [DisconnectReason.PARTICIPANT_REMOVED, "You were removed from this class."],
  ])("is reported as one (%s), and asks for no token", async (reason, sentence) => {
    const view = await enter();
    drop(classRoom(), reason);
    await settle(10_000);

    expect(view.getByRole("heading", { name: sentence })).toBeInTheDocument();
    expect(t.rejoin).not.toHaveBeenCalled();
  });

  it("is not retried when this person left on purpose", async () => {
    const view = await enter();
    drop(classRoom(), DisconnectReason.CLIENT_INITIATED);
    await settle(10_000);

    expect(t.rejoin).not.toHaveBeenCalled();
    expect(view.queryByText(/Getting you back into the lesson/)).toBeNull();
  });

  it("does not fight a second tab for the room", async () => {
    // Rejoining by itself would take the room back from the other screen,
    // which would take it back again, for as long as both stayed open.
    const view = await enter();
    drop(classRoom(), DisconnectReason.DUPLICATE_IDENTITY);
    await settle(10_000);

    expect(t.rejoin).not.toHaveBeenCalled();
    expect(view.getByRole("alert")).toHaveTextContent(/another tab or on another device/);
    expect(view.getByRole("button", { name: "Rejoin" })).toBeInTheDocument();
  });

  it("does not report a breakout recall as the end of the class", async () => {
    // `recallBreakoutsAction` ends every breakout room at the provider, so
    // this is how most breakouts close. "Your tutor ended the class" here
    // replaced the room with a screen that had no way back to it.
    const view = await enter();
    await act(async () => {
      view.getByText("enter breakout").click();
    });
    await settle();
    expect(t.connects.at(-1)).toEqual([t.side.url, t.side.token]);

    drop(t.rooms.at(-1) as Room, DisconnectReason.ROOM_DELETED);

    expect(here.href).toBe("/studio/ts_1/");
    expect(view.queryByText("Your tutor ended the class.")).toBeNull();
  });
});

describe("low-bandwidth mode", () => {
  /** A remote participant with a published camera, as LiveKit would list them. */
  function remoteWithCamera(identity: string) {
    const camera = {
      isDesired: true,
      track: undefined,
      setSubscribed: vi.fn((on: boolean) => {
        camera.isDesired = on;
      }),
    };
    // Their voice, which no rung of the ladder may take (degradation.ts).
    const microphone = { isDesired: true, track: undefined, setSubscribed: vi.fn() };
    const participant = {
      identity,
      name: identity,
      isSpeaking: false,
      connectionQuality: "excellent",
      getTrackPublication: (source: Track.Source) =>
        source === Track.Source.Camera ? camera : source === Track.Source.Microphone ? microphone : undefined,
    };
    return { participant, camera, microphone };
  }

  it("withholds camera video when the pre-flight chose it, and says so", async () => {
    t.devices = { cameraId: null, microphoneId: null, video: false };
    const tutor = remoteWithCamera("tutor-1");
    const view = render(element());
    classRoom().remoteParticipants.set("tutor-1", tutor.participant as never);
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();

    // Unsubscribed, so the SFU stops sending it. The pre-flight said "no
    // camera video"; announcing that and downloading it anyway was the bug.
    expect(tutor.camera.setSubscribed).toHaveBeenCalledWith(false);
    // Video goes; the tutor's voice does not.
    expect(tutor.microphone.setSubscribed).not.toHaveBeenCalled();
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "true");
    expect(view.queryByRole("button", { name: "Start video" })).toBeNull();
    expect(view.getByText(/no camera video either way/)).toBeInTheDocument();

    // A camera switched on mid-lesson arrives auto-subscribed, and is caught.
    const student = remoteWithCamera("student-2");
    act(() => {
      classRoom().remoteParticipants.set("student-2", student.participant as never);
      classRoom().emit(RoomEvent.TrackPublished, student.camera as never, student.participant as never);
    });
    expect(student.camera.setSubscribed).toHaveBeenCalledWith(false);
  });

  it("switches video back on when asked, without switching the camera on", async () => {
    t.devices = { cameraId: null, microphoneId: null, video: false };
    const tutor = remoteWithCamera("tutor-1");
    const view = render(element());
    classRoom().remoteParticipants.set("tutor-1", tutor.participant as never);
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();
    const camera = vi.fn(async () => undefined);
    classRoom().localParticipant.setCameraEnabled = camera as never;

    await act(async () => {
      view.getByRole("button", { name: "Low bandwidth" }).click();
    });

    expect(tutor.camera.setSubscribed).toHaveBeenLastCalledWith(true);
    expect(view.getByRole("button", { name: "Start video" })).toBeInTheDocument();
    // Arriving dark is a promise of its own: leaving the mode offers the
    // camera, it does not open it.
    expect(camera).not.toHaveBeenCalled();
  });

  it("leaves a good line in full mode, with the switch there for later", async () => {
    const tutor = remoteWithCamera("tutor-1");
    const view = render(element());
    classRoom().remoteParticipants.set("tutor-1", tutor.participant as never);
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();

    expect(tutor.camera.setSubscribed).not.toHaveBeenCalled();
    expect(view.getByRole("button", { name: "Start video" })).toBeInTheDocument();
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "false");
  });

  it("switches itself on after fifteen seconds of a poor line, says why, and ignores a blip", async () => {
    const view = await enter();
    const local = classRoom().localParticipant;
    const quality = (grade: ConnectionQuality) =>
      act(() => {
        classRoom().emit(RoomEvent.ConnectionQualityChanged, grade, local);
      });

    // A blip: poor, then back before the timer runs out.
    quality(ConnectionQuality.Poor);
    await settle(10_000);
    quality(ConnectionQuality.Good);
    await settle(10_000);
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "false");

    quality(ConnectionQuality.Poor);
    await settle(15_000);
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "true");
    expect(view.getByText(/because your connection dropped/)).toBeInTheDocument();

    // Recovering does not switch it off; the person does.
    quality(ConnectionQuality.Excellent);
    await settle(60_000);
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      view.getByRole("button", { name: "Turn video back on" }).click();
    });
    expect(view.getByRole("button", { name: "Low bandwidth" })).toHaveAttribute("aria-pressed", "false");
  });
});
