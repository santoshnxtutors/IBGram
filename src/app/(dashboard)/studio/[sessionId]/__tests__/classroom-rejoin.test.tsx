import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConnectionQuality, ConnectionState, DisconnectReason, type Room, RoomEvent, Track } from "livekit-client";

import { RECONNECT_WINDOW_MS } from "@/lib/student/preflight";
import type { StageView } from "@/lib/studio/moderation";
import { TOKEN_TTL_SECONDS } from "@/lib/studio/tokens";

import { NOT_FETCHED } from "../board-picture";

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
  devices: { cameraId: null, microphoneId: null, video: true, micOn: false, camOn: false } as {
    cameraId: string | null;
    microphoneId: string | null;
    video: boolean;
    micOn: boolean;
    camOn: boolean;
  },
  /** Every `prepareConnection` any room was asked for. */
  warmed: [] as Array<[string, string | undefined]>,
  /** How many times the browser was asked to let the class be heard. */
  audioStarts: 0,
  /** Every switch any room was asked to flip, as [source, on]. */
  media: [] as Array<[string, boolean]>,
  /** A device that refuses to come on, by source. */
  refuse: {} as Record<string, Error>,
  /** The last props each person's tile was drawn with. */
  tiles: new Map<string, { videoTrack: unknown }>(),
  /** How many times any tile was drawn. */
  tileDraws: 0,
  /** How many times any room was asked to hang up. */
  disconnects: 0,
  /** Set, and the graph throws it the next time it is drawn. */
  crash: null as string | null,
  reportGrade: vi.fn(),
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
    nameOf: (identity: string) => string;
    onState: (state: { unread: number; doubts: number; hands: number; handUp: boolean }) => void;
    handRef: { current: (() => void) | null };
    lostRef: { current: (() => void) | null };
    onPutOnBoard?: (picture: Promise<Blob>, what: string) => void;
  } | null,
  /** The drawing layer over a share, while there is one. */
  annotate: null as { onPutOnBoard?: (picture: Promise<Blob>, what: string) => void } | null,
  /** Who the tutor has put on the stage, if anybody. */
  spotlight: null as string | null,
  /** What the tutor's board takes pictures through, once it has opened. */
  pictures: { addPicturePage: vi.fn<(picture: Blob, name: string) => Promise<void>>() },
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
  type Fake = { trackSid: string; source: Track.Source; isMuted: boolean; track: { source: Track.Source; mediaStreamTrack: { readyState: string } } };

  /**
   * Microphone, camera and screen share with no device behind them, switched
   * the way LiveKit switches them — a microphone or camera turned off stays
   * published and muted, a share is taken down — and raising the same events.
   */
  function fakeMedia(room: InstanceType<typeof actual.Room>) {
    const me = room.localParticipant;
    const flip = (source: Track.Source) => async (on: boolean) => {
      t.media.push([source, on]);
      if (on && t.refuse[source]) throw t.refuse[source];
      const held = me.getTrackPublication(source) as unknown as Fake | undefined;
      if (!held) {
        if (!on) return;
        const fresh: Fake = { trackSid: `TR_${source}`, source, isMuted: false, track: { source, mediaStreamTrack: { readyState: "live" } } };
        me.trackPublications.set(fresh.trackSid, fresh as never);
        room.emit(actual.RoomEvent.LocalTrackPublished, fresh as never, me);
      } else if (source === actual.Track.Source.ScreenShare) {
        if (on) return;
        me.trackPublications.delete(held.trackSid);
        room.emit(actual.RoomEvent.LocalTrackUnpublished, held as never, me);
      } else if (held.isMuted === on) {
        held.isMuted = !on;
        room.emit(on ? actual.RoomEvent.TrackUnmuted : actual.RoomEvent.TrackMuted, held as never, me);
      }
    };
    me.setMicrophoneEnabled = flip(actual.Track.Source.Microphone) as never;
    me.setCameraEnabled = flip(actual.Track.Source.Camera) as never;
    me.setScreenShareEnabled = flip(actual.Track.Source.ScreenShare) as never;
  }

  class TestRoom extends actual.Room {
    constructor(...args: ConstructorParameters<typeof actual.Room>) {
      super(...args);
      this.localParticipant.setName = async () => {};
      fakeMedia(this);
      t.rooms.push(this);
    }
    async prepareConnection(url: string, token?: string) {
      t.warmed.push([url, token]);
    }
    startAudio = async () => {
      t.audioStarts += 1;
    };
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
    disconnect = async () => {
      t.disconnects += 1;
    };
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
  reportGradeAction: t.reportGrade,
}));
vi.mock("../preflight-actions", () => ({ savePreflightAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("../Annotate", () => ({
  Annotate: (props: NonNullable<typeof t.annotate>) => {
    t.annotate = props;
    return null;
  },
}));
vi.mock("../AttendanceConfirm", () => ({ AttendanceConfirm: () => null }));
vi.mock("../Board", () => ({
  Board: (
    props: { canDraw: boolean; picturesRef?: { current: typeof t.pictures | null } } & NonNullable<typeof t.board>,
  ) => {
    t.boardCanDraw.push(props.canDraw);
    t.board = props;
    // As the real one: a tutor's board takes pictures once it is there.
    if (props.canDraw && props.picturesRef) props.picturesRef.current = t.pictures;
    return null;
  },
  preloadBoard: t.preloadBoard,
}));
vi.mock("../HandQueue", () => ({
  HandQueue: () => null,
  useSpotlight: () => ({ spotlight: t.spotlight, setSpotlight: () => {} }),
}));
vi.mock("../IaEeDocument", () => ({ IaEeDocument: () => null }));
vi.mock("../InRoomNote", () => ({
  InRoomNote: (props: NonNullable<typeof t.note>) => {
    t.note = props;
    return null;
  },
}));
vi.mock("../Lobby", () => ({ Lobby: () => null }));
vi.mock("../MathsBoard", () => ({
  MathsBoard: () => {
    if (t.crash) throw new Error(t.crash);
    return null;
  },
}));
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
vi.mock("../VideoTile", () => ({
  VideoTile: ({ peer, videoOnly }: { peer: { identity: string; videoTrack: unknown }; videoOnly?: boolean }) => {
    t.tiles.set(peer.identity, peer);
    t.tileDraws += 1;
    // Whose face, and whether it is the copy in the dock over the board.
    return <span data-tile={peer.identity} data-docked={videoOnly ? "" : undefined} />;
  },
}));
vi.mock("../Whisper", () => ({ Whisper: () => null }));

import { Classroom } from "../Classroom";

let here: { href: string };
/** Pinned at the middle of its range, so every jittered wait is exactly its step. */
let random: MockInstance<() => number>;

beforeEach(() => {
  vi.useFakeTimers();
  random = vi.spyOn(Math, "random").mockReturnValue(0.5);
  t.connects.length = 0;
  t.rooms.length = 0;
  t.failConnects = 0;
  t.boardCanDraw.length = 0;
  t.sideTabs.length = 0;
  t.devices = { cameraId: null, microphoneId: null, video: true, micOn: false, camOn: false };
  t.warmed.length = 0;
  t.audioStarts = 0;
  t.media.length = 0;
  t.refuse = {};
  t.tiles.clear();
  t.tileDraws = 0;
  t.disconnects = 0;
  t.crash = null;
  t.rejoin.mockReset();
  t.rejoin.mockResolvedValue({ ok: true, ...FRESH });
  t.preloadBoard.mockReset();
  t.annotate = null;
  t.spotlight = null;
  t.pictures.addPicturePage.mockReset().mockResolvedValue(undefined);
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
  random.mockRestore();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

/** Let timers, the awaited actions and the renders they cause all land. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function element(
  props: { token?: string; role?: "tutor" | "student" | "parent"; sessionId?: string; startsAt?: number; endsAt?: number } = {},
) {
  return (
    <Classroom
      token={props.token ?? PAGE.token}
      url={PAGE.url}
      expiresIn={TOKEN_TTL_SECONDS}
      roomId="r1"
      sessionId={props.sessionId ?? "ts_1"}
      role={props.role ?? "student"}
      canPublish
      canModerate={props.role === "tutor"}
      displayName="Aarav"
      startsAt={props.startsAt}
      endsAt={props.endsAt}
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

/**
 * The call up, as LiveKit announces it: the bar's buttons wait for it. Async,
 * so the read-back of the buttons that follows it lands inside `act` too.
 */
const callUp = () =>
  act(async () => {
    classRoom().emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
  });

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

  it("lists the laser: K for the tutor drawing, and Esc putting anybody else's down first", async () => {
    const student = await enter();
    expect(student.getByText("put the laser down, exit full screen")).toBeInTheDocument();
    expect(student.queryByText("laser pointer, while you draw")).toBeNull();
    student.unmount();

    t.rooms.length = 0;
    const tutor = await enter({ role: "tutor" });
    expect(tutor.getByText("laser pointer, while you draw").previousElementSibling).toHaveTextContent(/^K$/);
    expect(tutor.getByText("exit full screen")).toBeInTheDocument();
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
    for (const label of ["Unmute", "Raise hand", "Chat", "Exit full screen"]) expect(view.getByTitle(label)).toBeInTheDocument();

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

    fireEvent.click(view.getByTitle("Exit full screen"));
    expect(view.queryByTitle("Exit full screen")).toBeNull();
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
    expect(view.queryByTitle("Exit full screen")).toBeNull();

    await press(view, "Hands, 2 new");
    expect(railShown(view)).toBe(true);
    expect(view.getByRole("tab", { name: /Hands/ })).toHaveAttribute("aria-selected", "true");
  });

  it("puts the student's hand on the bar, and gives the tutor none", async () => {
    const view = await enter();
    const raise = vi.fn();
    t.panel!.handRef.current = raise;
    expect(view.getByRole("button", { name: "Raise hand" })).toBeDisabled();
    await callUp();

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
    expect(view.queryByTitle("Exit full screen")).toBeNull();
  });

  it("stays for an Escape something on the board has already answered, such as a student's laser going down", async () => {
    const view = await enter();
    await press(view, /Full screen/);
    const answered = (event: Event) => event.preventDefault();
    window.addEventListener("keydown", answered, { capture: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", answered, { capture: true });
    expect(view.getByTitle("Exit full screen")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(view.queryByTitle("Exit full screen")).toBeNull();
  });

  /** A frame on a topic, from somebody whose token says what they are. */
  const frame = (topic: string, body: unknown, from: { identity: string; name?: string; role: string }) =>
    act(async () => {
      const payload = new TextEncoder().encode(JSON.stringify(body));
      classRoom().emit(RoomEvent.DataReceived, payload, { ...from, attributes: { role: from.role } } as never, undefined, topic);
    });
  /** Not inside anything put away. jsdom loads no Tailwind, so that is read off the classes, as `railShown` does. */
  const inSight = (node: Element) => node.closest(".hidden") === null;

  it("keeps the class timer, still counting, and a student's Got it and I'm lost in sight, with no second microphone", async () => {
    const view = await enter();
    await callUp();
    await frame("timer", { left: 90_000, running: true }, { identity: "tutor-1", role: "tutor" });
    expect(view.getByRole("timer")).toHaveTextContent("Class timer: 1:30");

    await press(view, /Full screen/);
    await settle(1_000);
    // The same timer, a second on: not one started again from the top.
    expect(view.getByRole("timer")).toHaveTextContent("Class timer: 1:29");
    expect(inSight(view.getByRole("timer"))).toBe(true);
    for (const name of ["Got it", "I'm lost"]) expect(inSight(view.getByRole("button", { name }))).toBe(true);
    // The dock has the microphone and the way out; the bar does not repeat them.
    expect(view.getAllByRole("button", { name: "Unmute" })).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Leave" })).toHaveLength(1);
    expect(view.queryByRole("button", { name: "Low bandwidth" })).toBeNull();

    fireEvent.click(view.getByTitle("Exit full screen"));
    expect(view.getByRole("timer")).toHaveTextContent("Class timer: 1:29");
    expect(view.getByRole("button", { name: "Low bandwidth" })).toBeInTheDocument();
  });

  it("keeps the tutor's Timer, and the class's Got it, in sight on the board", async () => {
    const view = await enter({ role: "tutor" });
    await callUp();
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    await press(view, /Full screen/);
    expect(inSight(view.getByRole("button", { name: "Timer" }))).toBe(true);
    expect(view.queryByRole("button", { name: "End class" })).toBeNull();

    await frame("signal", { kind: "got-it" }, { identity: "student-2", name: "Asha Rao", role: "student" });
    expect(inSight(view.getByText("Asha got it"))).toBe(true);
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

  it("keeps the camera, the clock and the way out in reach, each with its word", async () => {
    const view = render(element({ startsAt: Date.now() - 10 * 60_000, endsAt: Date.now() + 50 * 60_000 }));
    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();
    await press(view, /Full screen/);

    // A word on each, not an icon to guess at over a busy board.
    for (const word of ["Unmute", "Start video", "Raise hand", "Chat", "Exit full screen", "Leave"]) {
      expect(view.getByTitle(word)).toHaveTextContent(word);
    }
    expect(view.getByText("50 min left")).toHaveAttribute("role", "timer");

    fireEvent.click(view.getByTitle("Start video"));
    await settle();
    expect(t.media).toContainEqual([Track.Source.Camera, true]);
    expect(view.getByTitle("Stop video")).toBeInTheDocument();

    fireEvent.click(view.getByTitle("Leave"));
    await settle();
    expect(t.leaveStudio).toHaveBeenCalledTimes(1);
    expect(here.href).toBe("/student/schedule/");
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

describe("the board is fetched before anybody asks for it", () => {
  it("a moment after a tutor's call is up", async () => {
    await enter({ role: "tutor" });
    await callUp();
    await settle(2_000);
    expect(t.preloadBoard).not.toHaveBeenCalled();
    await settle(2_000);
    expect(t.preloadBoard).toHaveBeenCalledTimes(1);
  });

  it("for a student, once the page is idle", async () => {
    const idle = vi.fn<(run: () => void) => number>(() => 7);
    vi.stubGlobal("requestIdleCallback", idle);
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    await enter();
    await callUp();
    expect(idle).toHaveBeenCalledTimes(1);
    expect(t.preloadBoard).not.toHaveBeenCalled();
    idle.mock.calls[0]![0]();
    expect(t.preloadBoard).toHaveBeenCalledTimes(1);
  });

  it("not on a line too weak to carry it beside the voices", async () => {
    t.devices = { ...t.devices, video: false };
    await enter({ role: "tutor" });
    await callUp();
    await settle(10_000);
    cleanup();
    t.rooms.length = 0;
    await enter();
    await callUp();
    await settle(10_000);
    expect(t.preloadBoard).not.toHaveBeenCalled();
  });
});

/** The line going as LiveKit closes it: everything this person published comes down first. */
function dropAll(room: Room) {
  act(() => {
    room.localParticipant.trackPublications.clear();
    room.emit(RoomEvent.Disconnected);
  });
}

/** A device that refuses, as the browser names it. */
const refusal = (name: string) => Object.assign(new Error("Permission denied"), { name });

/** A browser that can share a window: without one the bar offers no "Share an app". */
function canShareApps() {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia: async () => undefined } });
}

describe("what comes on as the room opens", () => {
  it("is what was chosen at the door, and the buttons say so", async () => {
    t.devices = { ...t.devices, micOn: true, camOn: true };
    const view = await enter();
    expect(t.media).toEqual([
      [Track.Source.Microphone, true],
      [Track.Source.Camera, true],
    ]);
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();
    expect(view.getByRole("button", { name: "Stop video" })).toBeInTheDocument();
  });

  it("leaves the camera off on a line the check found too weak for it", async () => {
    t.devices = { ...t.devices, micOn: true, camOn: true, video: false };
    const view = await enter();
    expect(t.media).toEqual([[Track.Source.Microphone, true]]);
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();
  });

  it("says why a refused microphone stayed off, and goes in all the same", async () => {
    t.devices = { ...t.devices, micOn: true };
    t.refuse[Track.Source.Microphone] = refusal("NotAllowedError");
    const view = await enter();
    expect(view.getByRole("alert")).toHaveTextContent(/Your browser blocked the microphone/);
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
    expect(view.getByRole("tablist", { name: "Classroom view" })).toBeInTheDocument();
  });

  it("asks the browser for the class's sound inside the press itself", async () => {
    await enter();
    expect(t.audioStarts).toBe(1);
  });
});

describe("what was on before a rejoin or a breakout", () => {
  it("is put back after a drop, not the door's choice, and the microphone says it is back", async () => {
    const view = await enter();
    await callUp();
    await press(view, "Unmute");
    await press(view, "Start video");
    t.media.length = 0;

    dropAll(classRoom());
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
    await settle();

    expect(t.connects.at(-1)).toEqual([FRESH.url, FRESH.token]);
    expect(t.media).toEqual([
      [Track.Source.Microphone, true],
      [Track.Source.Camera, true],
    ]);
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();
    expect(view.getByRole("button", { name: "Stop video" })).toBeInTheDocument();
    expect(view.getByText("Microphone back on.")).toHaveAttribute("role", "status");

    // A passing line: it goes by itself.
    await settle(6_000);
    expect(view.queryByText("Microphone back on.")).toBeNull();
  });

  it("goes into a breakout with this person", async () => {
    const view = await enter();
    await callUp();
    await press(view, "Unmute");
    t.media.length = 0;

    await act(async () => {
      view.getByText("enter breakout").click();
    });
    await settle();

    expect(t.connects.at(-1)).toEqual([t.side.url, t.side.token]);
    expect(t.media).toEqual([[Track.Source.Microphone, true]]);
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();
  });

  it("asks for a shared app again when the browser will not reopen its picker by itself", async () => {
    canShareApps();
    const view = await enter({ role: "tutor" });
    await callUp();
    await press(view, "Share an app");
    expect(view.getByRole("button", { name: "Stop sharing" })).toBeInTheDocument();
    t.refuse[Track.Source.ScreenShare] = refusal("NotAllowedError");

    dropAll(classRoom());
    await settle();

    expect(t.media.at(-1)).toEqual([Track.Source.ScreenShare, true]);
    expect(view.getByRole("button", { name: "Share an app" })).toBeInTheDocument();
    expect(view.getByText(/Press Share an app to show it again/)).toBeInTheDocument();
  });
});

describe("the buttons stay true", () => {
  const mine = (source: Track.Source) =>
    classRoom().localParticipant.getTrackPublication(source) as unknown as {
      trackSid: string;
      isMuted: boolean;
      track: { mediaStreamTrack: { readyState: string } };
    };

  it("show the tutor's mute, and say whose it was", async () => {
    t.devices = { ...t.devices, micOn: true };
    const view = await enter();
    // The SFU's mute: the microphone keeps running, and what goes out stops.
    act(() => {
      mine(Track.Source.Microphone).isMuted = true;
      classRoom().emit(RoomEvent.TrackMuted, mine(Track.Source.Microphone) as never, classRoom().localParticipant);
    });
    await settle();
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
    expect(view.getByText("Your tutor turned your microphone off.")).toBeInTheDocument();
  });

  it("do not blame the tutor for this person's own mute, or for a microphone that was unplugged", async () => {
    t.devices = { ...t.devices, micOn: true };
    const view = await enter();
    await callUp();
    await press(view, "Mute");
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();

    await press(view, "Unmute");
    act(() => {
      mine(Track.Source.Microphone).track.mediaStreamTrack.readyState = "ended";
      mine(Track.Source.Microphone).isMuted = true;
      classRoom().emit(RoomEvent.TrackMuted, mine(Track.Source.Microphone) as never, classRoom().localParticipant);
    });
    await settle();
    expect(view.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
    expect(view.queryByText(/Your tutor turned/)).toBeNull();
  });

  it("let go of a shared app the browser's own Stop sharing ended", async () => {
    canShareApps();
    const view = await enter({ role: "tutor" });
    await callUp();
    await press(view, "Share an app");
    const share = mine(Track.Source.ScreenShare);
    act(() => {
      classRoom().localParticipant.trackPublications.delete(share.trackSid);
      classRoom().emit(RoomEvent.LocalTrackUnpublished, share as never, classRoom().localParticipant);
    });
    await settle();
    expect(view.getByRole("button", { name: "Share an app" })).toBeInTheDocument();
  });
});

describe("a reload in the middle of a lesson", () => {
  /** What an earlier page of this tab left on its way in. */
  const earlier = (sessionId: string, choice: object, at = Date.now()) =>
    sessionStorage.setItem(`ibgram.studio.entered.${sessionId}`, JSON.stringify({ at, choice }));

  it("goes straight back in, with what was on, on the tab the class is on", async () => {
    earlier("ts_reload", { ...t.devices, micOn: true });
    sessionStorage.setItem("ibgram.studio.view.r1", "board");
    const view = render(element({ role: "tutor", sessionId: "ts_reload" }));
    expect(view.queryByText("go in")).toBeNull();
    expect(view.getByRole("status")).toHaveTextContent("Opening the classroom…");
    await settle();

    expect(t.connects).toEqual([[PAGE.url, PAGE.token]]);
    expect(t.media).toEqual([[Track.Source.Microphone, true]]);
    expect(view.getByRole("button", { name: "Mute" })).toBeInTheDocument();
    expect(openTab(view)).toEqual(["Board"]);
    // Nothing to warm: the room connects at once.
    expect(t.warmed).toEqual([]);
  });

  it("runs the check after all when what it kept is hours old", async () => {
    earlier("ts_stale", t.devices, Date.now() - 5 * 60 * 60_000);
    const view = render(element({ sessionId: "ts_stale" }));
    await settle();
    expect(view.getByText("go in")).toBeInTheDocument();
    expect(t.connects).toEqual([]);
  });

  it("is kept in step with the buttons, not the door's choice", async () => {
    const view = await enter();
    await callUp();
    await press(view, "Unmute");
    const kept = JSON.parse(sessionStorage.getItem("ibgram.studio.entered.ts_1") ?? "{}") as { choice?: { micOn?: boolean } };
    expect(kept.choice?.micOn).toBe(true);
  });
});

describe("sound the browser holds back", () => {
  it("is one tap away, and the tap goes once the class can be heard", async () => {
    const view = await enter();
    let playing = false;
    Object.defineProperty(classRoom(), "canPlaybackAudio", { configurable: true, get: () => playing });
    act(() => {
      classRoom().emit(RoomEvent.AudioPlaybackStatusChanged, false);
    });

    await press(view, "Tap to hear the class");
    // Once at the door, once for the tap.
    expect(t.audioStarts).toBe(2);

    playing = true;
    act(() => {
      classRoom().emit(RoomEvent.AudioPlaybackStatusChanged, true);
    });
    expect(view.queryByRole("button", { name: "Tap to hear the class" })).toBeNull();
  });
});

describe("the line, warmed while the check is read", () => {
  it("is warmed once, on the page's own token", async () => {
    const view = render(element());
    await settle();
    view.rerender(element({ token: "later-token" }));
    await settle();
    expect(t.warmed).toEqual([[PAGE.url, PAGE.token]]);

    await act(async () => {
      view.getByText("go in").click();
    });
    await settle();
    expect(t.warmed).toHaveLength(1);
  });
});

describe("a camera switched off", () => {
  it("leaves no frozen face on the tile", async () => {
    await enter();
    const picture = { source: Track.Source.Camera };
    const camera = { isMuted: false, isDesired: true, track: picture, setSubscribed: vi.fn() };
    const tutor = {
      identity: "tutor-1",
      name: "Ms Rao",
      isSpeaking: false,
      connectionQuality: "excellent",
      getTrackPublication: (source: Track.Source) => (source === Track.Source.Camera ? camera : undefined),
    };
    act(() => {
      classRoom().remoteParticipants.set("tutor-1", tutor as never);
      classRoom().emit(RoomEvent.TrackSubscribed, picture as never, camera as never, tutor as never);
    });
    expect(t.tiles.get("tutor-1")?.videoTrack).toBe(picture);

    // Switched off is muted, not removed: the track is still there, holding its last frame.
    act(() => {
      camera.isMuted = true;
      classRoom().emit(RoomEvent.TrackMuted, camera as never, tutor as never);
    });
    expect(t.tiles.get("tutor-1")?.videoTrack).toBeNull();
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

  it("forgets this tab's way in, so coming back to the class later is through the check, not straight in with the camera on", async () => {
    const entry = () => sessionStorage.getItem("ibgram.studio.entered.ts_1");
    const student = await enter();
    await callUp();
    expect(entry()).not.toBeNull();
    await press(student, "Leave");
    await settle();
    expect(here.href).toBe("/student/schedule/");
    expect(entry()).toBeNull();
    student.unmount();

    t.rooms.length = 0;
    const tutor = await enter({ role: "tutor" });
    await callUp();
    expect(entry()).not.toBeNull();
    await end(tutor);
    expect(here.href).toBe("/tutor/schedule/");
    expect(entry()).toBeNull();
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
    await callUp();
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
    t.devices = { ...t.devices, video: false };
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
    t.devices = { ...t.devices, video: false };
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

describe("a room that keeps still while people talk", () => {
  /** Somebody else in the room, as LiveKit lists them, with nothing published. */
  const seat = (identity: string, name: string) => ({
    identity,
    name,
    isSpeaking: false,
    connectionQuality: ConnectionQuality.Good,
    trackPublications: new Map(),
    getTrackPublication: () => undefined,
  });

  it("draws nothing again for a speaker update nobody can see, and only the speaker's tiles for one they can", async () => {
    const view = await enter({ role: "tutor" });
    await callUp();
    const student = seat("student-1", "Diya");
    act(() => {
      classRoom().remoteParticipants.set(student.identity, student as never);
      classRoom().emit(RoomEvent.ParticipantConnected, student as never);
    });
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    expect(t.panel!.nameOf("student-1")).toBe("Diya");
    const nameOf = t.panel!.nameOf;
    const drawn = () => ({ panel: t.sideTabs.length, board: t.boardCanDraw.length, tiles: t.tileDraws });
    const before = drawn();

    // The voices shifted, and nobody's ring did.
    act(() => {
      classRoom().emit(RoomEvent.ActiveSpeakersChanged, []);
    });
    expect(drawn()).toEqual(before);

    // Her ring lights: her tile on the stage and over the board, and nothing else.
    act(() => {
      student.isSpeaking = true;
      classRoom().emit(RoomEvent.ActiveSpeakersChanged, [student as never]);
    });
    expect(t.tiles.get("student-1")).toMatchObject({ speaking: true });
    expect(drawn()).toEqual({ ...before, tiles: before.tiles + 2 });
    expect(t.panel!.nameOf).toBe(nameOf);

    // A weak line still shows, and somebody leaving still goes from the names.
    act(() => {
      student.connectionQuality = ConnectionQuality.Poor;
      classRoom().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, student as never);
    });
    expect(t.tiles.get("student-1")).toMatchObject({ quality: ConnectionQuality.Poor });
    act(() => {
      classRoom().remoteParticipants.delete(student.identity);
      classRoom().emit(RoomEvent.ParticipantDisconnected, student as never);
    });
    expect(t.panel!.nameOf("student-1")).toBe("Someone");
  });
});

describe("a panel that breaks", () => {
  it("is put away on its own, and the room, its sound and its pictures carry on", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = await enter();
    await callUp();

    t.crash = "the graph broke";
    await act(async () => {
      view.getByRole("tab", { name: "Graph" }).click();
    });
    expect(view.getByText("This panel stopped working.")).toBeInTheDocument();
    expect(logged).toHaveBeenCalledWith(
      "[studio] a panel stopped working:",
      expect.objectContaining({ message: "the graph broke" }),
      expect.any(String),
    );

    // Still in the class: never hung up, the bar and the side rail still there,
    // and the room still hears LiveKit.
    expect(t.disconnects).toBe(0);
    expect(view.getByRole("button", { name: "Leave" })).toBeInTheDocument();
    expect(view.getByRole("tablist", { name: "Side panel" })).toBeInTheDocument();
    act(() => {
      classRoom().localParticipant.setIsSpeaking(true);
      classRoom().emit(RoomEvent.ActiveSpeakersChanged, [classRoom().localParticipant]);
    });
    expect(t.tiles.get(classRoom().localParticipant.identity)).toMatchObject({ speaking: true });

    t.crash = null;
    await press(view, "Reload panel");
    expect(view.queryByText("This panel stopped working.")).toBeNull();
    logged.mockRestore();
  });
});

describe("the line's grade, kept for afterwards", () => {
  const sent = () => t.reportGrade.mock.calls.map(([report]) => (report as { grade: string }).grade);
  const grade = async (quality: ConnectionQuality) => {
    act(() => {
      classRoom().emit(RoomEvent.ConnectionQualityChanged, quality, classRoom().localParticipant);
    });
    await settle();
  };

  it("is written at most once a minute, as the worst the line was in it", async () => {
    await enter();
    await grade(ConnectionQuality.Good);
    expect(sent()).toEqual(["good"]);

    // A line flipping every few seconds: one write for the minute, at its worst.
    for (const quality of [ConnectionQuality.Poor, ConnectionQuality.Good, ConnectionQuality.Poor, ConnectionQuality.Good]) {
      await grade(quality);
      await settle(5_000);
    }
    expect(sent()).toEqual(["good"]);
    await settle(40_000);
    expect(sent()).toEqual(["good", "poor"]);

    // It ended that minute good again, and the next one says so.
    await settle(60_000);
    expect(sent()).toEqual(["good", "poor", "good"]);

    // A steady line writes nothing more, and the next change goes at once.
    await settle(10 * 60_000);
    expect(sent()).toHaveLength(3);
    await grade(ConnectionQuality.Poor);
    expect(sent()).toEqual(["good", "poor", "good", "poor"]);
  });
});

describe("the line, in a word at the top", () => {
  const line = (quality: ConnectionQuality, participant: unknown = classRoom().localParticipant) =>
    act(() => {
      classRoom().emit(RoomEvent.ConnectionQualityChanged, quality, participant as never);
    });

  it("says how this person's own connection is, and what that means", async () => {
    const view = await enter();
    const chip = () => view.getByRole("button", { name: /^Connection:/ });
    expect(chip()).toHaveAccessibleName("Connection: Good");
    expect(chip()).toHaveAccessibleDescription(/connection is good/);

    line(ConnectionQuality.Poor);
    expect(chip()).toHaveAccessibleName("Connection: Weak");
    expect(chip()).toHaveAccessibleDescription(/connection is weak/);
    // Lost is no line at all, not a fair one: nothing reassuring while nothing arrives.
    line(ConnectionQuality.Lost);
    expect(chip()).toHaveAccessibleName("Connection: Weak");
    line(ConnectionQuality.Unknown);
    expect(chip()).toHaveAccessibleName("Connection: Fair");
    expect(chip()).toHaveAccessibleDescription(/connection is fair/);
    line(ConnectionQuality.Excellent);
    expect(chip()).toHaveAccessibleName("Connection: Good");

    // Somebody else's line is their tile's to show, not this chip's.
    line(ConnectionQuality.Poor, { identity: "student-2" });
    expect(chip()).toHaveAccessibleName("Connection: Good");

    // The switch on the bar keeps the name it has always had.
    expect(view.getByRole("button", { name: "Low bandwidth" })).toBeInTheDocument();
  });
});

describe("on a phone, the side panel is a sheet over the board", () => {
  /** A screen below `lg`, which can be widened mid-lesson as a tablet turns. */
  function phone() {
    const listeners = new Set<() => void>();
    const screen = { wide: false };
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query === "(min-width: 64rem)" && screen.wide;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    return {
      widen: () =>
        act(() => {
          screen.wide = true;
          for (const listener of listeners) listener();
        }),
    };
  }
  const chat = (view: ReturnType<typeof render>) => view.getByRole("button", { name: /^Chat/ });

  it("stays shut until asked for, with every count on its Chat button and none of them read", async () => {
    phone();
    const view = await enter();
    expect(railShown(view)).toBe(false);
    expect(t.panel!.shown).toBe(false);
    expect(view.queryByRole("button", { name: /Hide panel|Show panel/ })).toBeNull();

    act(() => t.panel!.onState({ unread: 2, doubts: 1, hands: 1, handUp: false }));
    expect(chat(view)).toHaveAccessibleName(/^Chat ?4 new$/);
    expect(chat(view)).toHaveAttribute("aria-expanded", "false");
  });

  it("takes the cursor in when opened, and gives it back on Escape or Close", async () => {
    phone();
    const view = await enter();
    act(() => t.panel!.onState({ unread: 2, doubts: 0, hands: 0, handUp: false }));
    const button = chat(view);
    button.focus();
    fireEvent.click(button);

    const sheet = view.getByRole("dialog", { name: "Side panel" });
    expect(railShown(view)).toBe(true);
    expect(t.panel!.shown).toBe(true);
    expect(document.activeElement).toBe(sheet);
    // Open, the counts are on the tabs inside it.
    expect(button).toHaveAccessibleName("Chat");
    expect(button).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(railShown(view)).toBe(false);
    expect(t.panel!.shown).toBe(false);
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    expect(document.activeElement).toBe(sheet);
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    expect(railShown(view)).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("comes up by itself for a student's poll without moving the cursor, and stays shut over a parent's board", async () => {
    phone();
    const student = await enter();
    const before = document.activeElement;
    act(() => t.polls!.onAsked());
    expect(railShown(student)).toBe(true);
    expect(student.getByRole("tab", { name: /Polls/ })).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(before);
    student.unmount();

    t.rooms.length = 0;
    const parent = await enter({ role: "parent" });
    act(() => t.polls!.onAsked());
    expect(railShown(parent)).toBe(false);
    expect(chat(parent)).toHaveAccessibleName(/^Chat ?1 new$/);
  });

  it("goes back beside the stage when the screen widens", async () => {
    const screen = phone();
    const view = await enter();
    fireEvent.click(chat(view));
    expect(view.getByRole("dialog")).toBeInTheDocument();

    screen.widen();
    expect(view.queryByRole("dialog")).toBeNull();
    expect(railShown(view)).toBe(true);
    expect(view.getByRole("button", { name: /Hide panel/ })).toBeInTheDocument();
    expect(view.queryByRole("button", { name: /^Chat/ })).toBeNull();
  });

  it("is put away when the tutor puts a chat photo on the board: the board is what they went for", async () => {
    phone();
    const view = await enter({ role: "tutor" });
    fireEvent.click(chat(view));
    expect(railShown(view)).toBe(true);

    await act(async () => {
      t.panel!.onPutOnBoard!(Promise.resolve(new Blob(["jpeg"], { type: "image/jpeg" })), "Chat photo");
    });
    expect(railShown(view)).toBe(false);
    expect(openTab(view)).toEqual(["Board"]);
  });
});

/** Somebody in the room showing an app, as LiveKit lists them. */
function sharing(identity: string, role: string) {
  const screen = { source: Track.Source.ScreenShare };
  const share = { isMuted: false, isDesired: true, track: screen, setSubscribed: vi.fn(), setVideoQuality: vi.fn() };
  const person = {
    identity,
    name: identity,
    attributes: { role },
    isSpeaking: false,
    connectionQuality: ConnectionQuality.Good,
    trackPublications: new Map(),
    getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? share : undefined),
  };
  act(() => {
    classRoom().remoteParticipants.set(identity, person as never);
    classRoom().emit(RoomEvent.TrackSubscribed, screen as never, share as never, person as never);
  });
  return {
    stop: () =>
      act(() => {
        share.isMuted = true;
        classRoom().emit(RoomEvent.TrackMuted, share as never, person as never);
      }),
  };
}

describe("an app the tutor shares", () => {
  const tutorGoes = (view: StageView) =>
    act(async () => {
      const payload = new TextEncoder().encode(JSON.stringify({ kind: "stage", view }));
      classRoom().emit(RoomEvent.DataReceived, payload, { identity: "tutor-1", attributes: { role: "tutor" } } as never, undefined, "moderation");
    });

  it("is told to a student on the board, and Watch takes them to it", async () => {
    const view = await enter();
    await tutorGoes("board");
    expect(openTab(view)).toEqual(["Board"]);
    const app = sharing("tutor-1", "tutor");

    expect(view.getByText("Your tutor is sharing an app.")).toHaveAttribute("role", "status");
    // Told, not moved: they may be copying the last line down.
    expect(openTab(view)).toEqual(["Board"]);
    await press(view, "Watch");
    expect(openTab(view)).toEqual(["People"]);
    expect(view.queryByText(/sharing an app/)).toBeNull();
    // Watching the app, they are not sent back to the board the tutor left open behind it.
    expect(view.queryByText(/Your tutor is on the board/)).toBeNull();

    app.stop();
    expect(view.getByText(/Your tutor is on the board/)).toBeInTheDocument();
  });

  it("is not said for a classmate's app, nor to the tutor", async () => {
    const student = await enter();
    await act(async () => {
      student.getByRole("tab", { name: "Board" }).click();
    });
    sharing("student-2", "student");
    expect(student.queryByText(/sharing an app/)).toBeNull();
    student.unmount();

    t.rooms.length = 0;
    const tutor = await enter({ role: "tutor" });
    await act(async () => {
      tutor.getByRole("tab", { name: "Board" }).click();
    });
    sharing("tutor-2", "tutor");
    expect(tutor.queryByText(/sharing an app/)).toBeNull();
  });
});

describe("a picture put on the board", () => {
  const jpeg = () => new Blob(["jpeg"], { type: "image/jpeg" });
  /** The tutor's "Put on the board", pressed in the chat or over a share: both hand the room the same. */
  const put = (picture: Promise<Blob>, what: string) =>
    act(async () => {
      t.panel!.onPutOnBoard!(picture, what);
    });

  it("is the tutor's alone: their chat and the share on their stage offer it, nobody else's", async () => {
    const tutor = await enter({ role: "tutor" });
    sharing("student-2", "student");
    expect(t.panel!.onPutOnBoard).toBeInstanceOf(Function);
    expect(t.annotate!.onPutOnBoard).toBe(t.panel!.onPutOnBoard);
    tutor.unmount();

    t.rooms.length = 0;
    t.annotate = null;
    await enter({ role: "student" });
    sharing("tutor-2", "tutor");
    // The share is drawn on, and nothing more.
    expect(t.annotate).not.toBeNull();
    expect(t.annotate!.onPutOnBoard).toBeUndefined();
    expect(t.panel!.onPutOnBoard).toBeUndefined();
  });

  it("is not offered over a camera the tutor put on the stage during a share: the frame would be a face", async () => {
    t.spotlight = "student-3";
    await enter({ role: "tutor" });
    const camera = { source: Track.Source.Camera };
    const publication = { isMuted: false, isDesired: true, track: camera, setSubscribed: vi.fn(), setVideoQuality: vi.fn() };
    classRoom().remoteParticipants.set("student-3", {
      identity: "student-3",
      name: "student-3",
      attributes: { role: "student" },
      isSpeaking: false,
      connectionQuality: ConnectionQuality.Good,
      trackPublications: new Map(),
      getTrackPublication: (source: Track.Source) => (source === Track.Source.Camera ? publication : undefined),
    } as never);
    sharing("student-2", "student");

    expect(t.annotate).not.toBeNull();
    expect(t.annotate!.onPutOnBoard).toBeUndefined();
    expect(t.panel!.onPutOnBoard).toBeInstanceOf(Function);
  });

  it("takes the tutor, and the class with them, to the board, where it opens on a new page named for what and when", async () => {
    vi.setSystemTime(new Date(2026, 11, 16, 10, 42));
    const view = await enter({ role: "tutor" });
    expect(openTab(view)).toEqual(["People"]);
    const picture = jpeg();

    await put(Promise.resolve(picture), "Chat photo");
    expect(openTab(view)).toEqual(["Board"]);
    expect(view.getByText("Putting the chat photo on the board…")).toHaveAttribute("role", "status");

    // The board takes pictures once it has opened, a render later.
    await settle(100);
    expect(t.pictures.addPicturePage).toHaveBeenCalledTimes(1);
    expect(t.pictures.addPicturePage).toHaveBeenCalledWith(picture, "Chat photo · 10:42");
    expect(view.queryByText(/Putting the chat photo/)).toBeNull();
  });

  it("says why when the board will not take it, and a second press while one is on its way makes no second page", async () => {
    const view = await enter({ role: "tutor" });
    t.pictures.addPicturePage.mockRejectedValue(new Error("Only JPEG, PNG or WebP pictures can go on the board."));

    await put(Promise.resolve(jpeg()), "Shared screen");
    await put(Promise.resolve(jpeg()), "Chat photo");
    await settle(100);

    expect(t.pictures.addPicturePage).toHaveBeenCalledTimes(1);
    expect(view.getByText("Only JPEG, PNG or WebP pictures can go on the board.")).toHaveAttribute("role", "status");
  });

  it("says why when the picture could not be made, and puts nothing on the board", async () => {
    const view = await enter({ role: "tutor" });

    await put(Promise.reject(new Error(NOT_FETCHED)), "Chat photo");
    await settle(100);

    expect(t.pictures.addPicturePage).not.toHaveBeenCalled();
    expect(view.getByText(NOT_FETCHED)).toBeInTheDocument();
    // The next press is not held up by the one that failed.
    await put(Promise.resolve(jpeg()), "Chat photo");
    await settle(100);
    expect(t.pictures.addPicturePage).toHaveBeenCalledTimes(1);
  });
});

describe("the faces over the board", () => {
  const seat = (identity: string, role: string) => ({
    identity,
    name: identity,
    attributes: { role },
    isSpeaking: false,
    connectionQuality: ConnectionQuality.Good,
    trackPublications: new Map(),
    getTrackPublication: () => undefined,
  });
  /** The faces in the dock, in the order shown. */
  const docked = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll("[data-docked]")].map((tile) => tile.getAttribute("data-tile"));

  it("put the tutor first for a student, and fold away into a Video pill and back", async () => {
    const view = await enter();
    act(() => {
      for (const person of [seat("student-2", "student"), seat("tutor-1", "tutor")]) {
        classRoom().remoteParticipants.set(person.identity, person as never);
        classRoom().emit(RoomEvent.ParticipantConnected, person as never);
      }
    });
    expect(docked(view)).toEqual([]);
    await act(async () => {
      view.getByRole("tab", { name: "Board" }).click();
    });
    expect(docked(view)).toHaveLength(3);
    expect(docked(view)[0]).toBe("tutor-1");

    await press(view, "Hide video");
    expect(docked(view)).toEqual([]);
    await press(view, "Video (3)");
    expect(docked(view)[0]).toBe("tutor-1");
  });
});

describe("I'm lost, from the bar", () => {
  it("is kept as a doubt by the side panel, and only a student has it", async () => {
    const view = await enter();
    await callUp();
    const lost = vi.fn();
    t.panel!.lostRef.current = lost;
    fireEvent.click(view.getByRole("button", { name: "I'm lost" }));
    expect(lost).toHaveBeenCalledTimes(1);
    expect(view.getByText("Your tutor has been told.")).toBeInTheDocument();
    view.unmount();

    t.rooms.length = 0;
    const tutor = await enter({ role: "tutor" });
    expect(tutor.queryByRole("button", { name: "I'm lost" })).toBeNull();
  });
});
