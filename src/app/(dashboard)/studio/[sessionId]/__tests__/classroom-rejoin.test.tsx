import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { ConnectionQuality, ConnectionState, DisconnectReason, type Room, RoomEvent, Track } from "livekit-client";

import { RECONNECT_WINDOW_MS } from "@/lib/student/preflight";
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
  leaveStudioAction: vi.fn(),
  endStudioAction: vi.fn(),
  reportGradeAction: vi.fn(),
}));
vi.mock("../preflight-actions", () => ({ savePreflightAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("../Annotate", () => ({ Annotate: () => null }));
vi.mock("../AttendanceConfirm", () => ({ AttendanceConfirm: () => null }));
vi.mock("../Board", () => ({
  Board: (props: { canDraw: boolean }) => {
    t.boardCanDraw.push(props.canDraw);
    return null;
  },
}));
vi.mock("../HandQueue", () => ({
  HandQueue: () => null,
  useSpotlight: () => ({ spotlight: null, setSpotlight: () => {} }),
}));
vi.mock("../IaEeDocument", () => ({ IaEeDocument: () => null }));
vi.mock("../InRoomNote", () => ({ InRoomNote: () => null }));
vi.mock("../Lobby", () => ({ Lobby: () => null }));
vi.mock("../MathsBoard", () => ({ MathsBoard: () => null }));
vi.mock("../PastPaper", () => ({ PastPaper: () => null }));
vi.mock("../Polls", () => ({ Polls: () => null }));
vi.mock("../Recap", () => ({ Recap: () => null }));
vi.mock("../SidePanel", () => ({
  SidePanel: (props: { tab: string }) => {
    t.sideTabs.push(props.tab);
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

  it("opens the doubts from the rail itself — no second tab row inside the chat", async () => {
    const view = await enter();
    expect(t.sideTabs.at(-1)).toBe("chat");
    await act(async () => {
      view.getByRole("tab", { name: "Doubts" }).click();
    });
    expect(t.sideTabs.at(-1)).toBe("doubts");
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
