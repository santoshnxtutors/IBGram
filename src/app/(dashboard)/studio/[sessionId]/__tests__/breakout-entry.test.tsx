import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { BREAKOUT_TOPIC, type BreakoutView } from "@/lib/studio/breakout";

/**
 * Being MOVED into a breakout, which is the part that was never wired up.
 *
 * Two failures met in the middle here, and neither is a type error:
 *
 *   - The classroom answered `onEnterBreakout` by setting
 *     `window.location.href` to `/studio/<id>/?breakout=<url>#<token>`.
 *     Nothing read either value — `page.tsx` declares no `searchParams` and a
 *     fragment never reaches a server component at all — so the reload re-ran
 *     `joinStudio` and minted a token for the MAIN room. A tutor pressing
 *     "Visit group 2" landed back in the class they had just left.
 *   - `<Breakout>` was mounted inside `{isTutor && rail === "ops" && …}`, and
 *     `RAILS` only offers `ops` to a tutor. A student therefore never mounted
 *     the component whose effect asks for their breakout token, so the half of
 *     the feature that moves the class was unreachable by the class.
 *
 * So these tests assert on two things a render can see: which url and token
 * `Room.connect` is actually given, and whether anything navigated. A test
 * that only checked `onEnterBreakout` had fired would have passed throughout
 * the whole of the above.
 */

const MAIN = { url: "wss://sfu.example/main", token: "main-token" };
const SIDE = { url: "wss://sfu.example/side", token: "breakout-token" };

const CLOSED: BreakoutView = { open: false, groups: 0, endsAt: null, mine: null, assignments: [] };

/** An open split, `minutes` from now, with this caller placed in `mine`. */
function openView(mine: number | null, minutes = 10): BreakoutView {
  return {
    open: true,
    groups: 2,
    endsAt: new Date(Date.now() + minutes * 60_000).toISOString(),
    mine,
    assignments: [],
  };
}

const ops = vi.hoisted(() => ({
  breakoutState: vi.fn(),
  joinBreakout: vi.fn(),
  openBreakouts: vi.fn(),
  recallBreakouts: vi.fn(),
}));

/** Every `(url, token)` any room in the test was asked to connect to, in order. */
const connects = vi.hoisted(() => [] as Array<[string, string]>);

/** Every room the classroom built, in order: [0] is the class. */
const rooms = vi.hoisted(() => [] as Array<{ emit: (event: string, ...args: unknown[]) => boolean }>);

/**
 * A real `Room` with its socket taken out.
 *
 * Subclassed rather than spied: `connect` is an instance field on LiveKit's
 * `Room`, not a prototype method, so `vi.spyOn(Room.prototype, …)` has nothing
 * to replace. Everything else — the enums, `Track.Source`, the participant
 * objects the classroom reads — stays the real library.
 */
vi.mock("livekit-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-client")>();
  class TestRoom extends actual.Room {
    constructor(...args: ConstructorParameters<typeof actual.Room>) {
      super(...args);
      // Talks to a signal client that was never opened, and costs a label.
      this.localParticipant.setName = async () => {};
      rooms.push(this as never);
    }
    connect = async (url: string, token: string) => {
      connects.push([url, token]);
    };
    disconnect = async () => {};
    // The warm-up would look up the test's made-up server.
    prepareConnection = async () => {};
  }
  return { ...actual, Room: TestRoom };
});

vi.mock("../ops-actions", () => ({
  breakoutStateAction: ops.breakoutState,
  joinBreakoutAction: ops.joinBreakout,
  openBreakoutsAction: ops.openBreakouts,
  recallBreakoutsAction: ops.recallBreakouts,
}));

/**
 * Everything the classroom composes is stubbed, and `Breakout` is NOT.
 *
 * The panels each own a server action, so rendering them for real would reach
 * Prisma from a unit test. Breakout stays real because the entry path — poll,
 * notice the assignment, ask for a token, hand it up — is the thing under
 * test; stubbing it would leave only the stub's own behaviour to check.
 *
 * `Preflight` gates the connection deliberately (§T6), so the stub offers a
 * button instead of a device check: pressing it is "Go in".
 */
vi.mock("../Preflight", () => ({
  Preflight: ({ onEnter }: { onEnter?: () => void }) => (
    <button type="button" onClick={() => onEnter?.()}>
      go in
    </button>
  ),
}));
vi.mock("../actions", () => ({
  leaveStudioAction: vi.fn(),
  endStudioAction: vi.fn(),
  reportGradeAction: vi.fn(),
}));
vi.mock("../preflight-actions", () => ({ savePreflightAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("../Annotate", () => ({ Annotate: () => null }));
vi.mock("../AttendanceConfirm", () => ({ AttendanceConfirm: () => null }));
vi.mock("../Board", () => ({ Board: () => null }));
vi.mock("../Controls", () => ({ Controls: () => null }));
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
vi.mock("../SidePanel", () => ({ SidePanel: () => null }));
vi.mock("../VideoTile", () => ({ VideoTile: () => null }));
vi.mock("../Whisper", () => ({ Whisper: () => null }));

import { Breakout } from "../Breakout";
import { Classroom } from "../Classroom";

/** Where the page thinks it is, so an accidental navigation is visible. */
let here: { href: string };

beforeEach(() => {
  vi.useFakeTimers();
  connects.length = 0;
  rooms.length = 0;

  here = { href: "http://localhost/studio/ts_1/" };
  Object.defineProperty(window, "location", { configurable: true, value: here });

  ops.breakoutState.mockResolvedValue(CLOSED);
  ops.joinBreakout.mockResolvedValue({ ...SIDE, providerRoomId: "ibgram-r1-b2", endsAt: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Let the effects, the awaited actions and any timers due within `ms` all land. */
async function settle(ms = 0) {
  await act(async () => {
    if (ms) vi.advanceTimersByTime(ms);
  });
}

/** The fallback poll's interval, which only runs while a split is possible or open. */
const POLL = 15_000;

/** A packet on the breakout doorbell, from a sender whose signed role is `role`. */
async function ring(room: { emit: (event: string, ...args: unknown[]) => boolean } = rooms[0]!, role = "tutor") {
  await act(async () => {
    room.emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode("{}"),
      { identity: `${role}-1`, attributes: { role } },
      undefined,
      BREAKOUT_TOPIC,
    );
  });
}

function classroom(role: "tutor" | "student") {
  return render(
    <Classroom
      token={MAIN.token}
      url={MAIN.url}
      roomId="r1"
      sessionId="ts_1"
      role={role}
      canPublish
      canModerate={role === "tutor"}
      displayName="Aarav"
    />,
  );
}

/** Press the pre-flight stub's button — nothing connects before that. */
async function goIn(screen: ReturnType<typeof render>) {
  await act(async () => {
    screen.getByText("go in").click();
  });
}

describe("a student being moved into a breakout", () => {
  it("connects a second room to the breakout, and navigates nowhere", async () => {
    const screen = classroom("student");
    await goIn(screen);

    expect(connects).toEqual([[MAIN.url, MAIN.token]]);

    // The tutor has split the class, and this student is in group 2.
    ops.breakoutState.mockResolvedValue(openView(2));
    await ring();

    expect(connects).toEqual([
      [MAIN.url, MAIN.token],
      [SIDE.url, SIDE.token],
    ]);

    /**
     * The whole point of holding the token in state.
     *
     * A navigation would have thrown the token away (nothing reads the query
     * param, and a fragment never leaves the browser) and re-minted a MAIN
     * room token on the way back — which is the bug. It would also have put a
     * per-person join token into history, the referrer and every proxy log on
     * the way, which `page.tsx` exists to prevent.
     */
    expect(here.href).toBe("http://localhost/studio/ts_1/");
    expect(here.href).not.toContain(SIDE.token);
  });

  it("still enters when the assignment arrives a poll after the opening", async () => {
    const screen = classroom("student");
    await goIn(screen);

    // Open, but this student has no place in the split yet. They stay.
    ops.breakoutState.mockResolvedValue(openView(null));
    await ring();
    expect(ops.joinBreakout).not.toHaveBeenCalled();
    expect(connects).toHaveLength(1);

    /**
     * The opening must NOT have been latched as handled.
     *
     * `wasOpen` is a one-shot: if it had flipped on the poll that had no
     * assignment, this student would have sat in the class for the whole
     * breakout with the countdown running, and no screen would have said why.
     * An open split keeps the fallback poll running, so the next one finds it.
     */
    ops.breakoutState.mockResolvedValue(openView(2));
    await settle(POLL);

    expect(connects.at(-1)).toEqual([SIDE.url, SIDE.token]);
  });

  it("asks for one token however many times it re-renders", async () => {
    const screen = classroom("student");
    await goIn(screen);

    ops.breakoutState.mockResolvedValue(openView(2));
    await ring();
    // Three more polls and their countdown ticks, all of which re-run the
    // entry effect with fresh callback identities.
    await settle(POLL);
    await settle(POLL);
    await settle(POLL);

    expect(ops.joinBreakout).toHaveBeenCalledTimes(1);
  });
});

describe("coming back", () => {
  it("reloads the route, because the class token has expired by then", async () => {
    const screen = classroom("student");
    await goIn(screen);

    ops.breakoutState.mockResolvedValue(openView(2));
    await ring();
    expect(connects.at(-1)).toEqual([SIDE.url, SIDE.token]);

    ops.breakoutState.mockResolvedValue(CLOSED);
    await settle(POLL);

    /**
     * A navigation here, unlike on the way in.
     *
     * `TOKEN_TTL_SECONDS` is five minutes and a breakout may run for thirty,
     * so the token this page was rendered with cannot be reused to rejoin the
     * class. Only the server can mint another one.
     */
    expect(here.href).toBe("/studio/ts_1/");
  });

  it("leaves alone a student who never left the class", async () => {
    const screen = classroom("student");
    await goIn(screen);

    // Breakouts ran for the others; this student was never assigned a group.
    ops.breakoutState.mockResolvedValue(openView(null));
    await ring();
    ops.breakoutState.mockResolvedValue(CLOSED);
    await settle(POLL);

    // Reloading them would interrupt a lesson they were sitting in all along.
    expect(here.href).toBe("http://localhost/studio/ts_1/");
    expect(connects).toHaveLength(1);
  });
});

describe("what the panel shows when it is mounted for everybody", () => {
  /**
   * It now sits above the stage rather than in the tutor's Ops rail, so
   * "renders nothing" is load-bearing: anything it draws is over the lesson
   * for the whole hour.
   */
  const panel = (role: "tutor" | "student", participantCount: number) =>
    render(
      <Breakout
        room={quietRoom() as never}
        roomId="r1"
        role={role}
        participantCount={participantCount}
        onEnterBreakout={() => {}}
        onRecall={() => {}}
      />,
    );

  it("shows a student nothing at all while breakouts are closed", async () => {
    const { container } = panel("student", 4);
    await settle();
    expect(container.innerHTML).toBe("");
  });

  it("shows a tutor nothing in a class too small to split", async () => {
    const { container } = panel("tutor", 2);
    await settle();
    expect(container.innerHTML).toBe("");
  });

  it("offers the split once there are enough people", async () => {
    const { container } = panel("tutor", 3);
    await settle();
    expect(container.textContent).toContain("Split into groups");
  });

  it("gives the student in a breakout the countdown and their group", async () => {
    ops.breakoutState.mockResolvedValue(openView(2));
    const { container } = panel("student", 4);
    await settle();
    expect(container.textContent).toContain("Breakout ends in");
    expect(container.textContent).toContain("you are in group 2");
  });
});

/** A room with no socket: a listener list per event, and a publish that goes nowhere. */
function quietRoom() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const room = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
      return room;
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener);
      return room;
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
      return true;
    },
    localParticipant: { publishData: vi.fn(async () => {}) },
  };
  return room;
}

describe("how often it asks the server", () => {
  /**
   * It used to ask every five seconds, for every participant, for the whole
   * lesson — in one-to-one lessons that can never break out, which is most of
   * them. At ten thousand people that was two thousand server actions a
   * second with nobody doing anything.
   */
  const mount = (participantCount: number, room = quietRoom()) =>
    render(
      <Breakout
        room={room as never}
        roomId="r1"
        role="student"
        participantCount={participantCount}
        onEnterBreakout={() => {}}
        onRecall={() => {}}
      />,
    );

  it("reads once and then never again in a lesson too small to split", async () => {
    mount(2);
    await settle();
    await settle(10 * 60_000);

    expect(ops.breakoutState).toHaveBeenCalledTimes(1);
  });

  it("does not poll in a class big enough to split while no split is open, and runs no timer at all", async () => {
    // The tutor rings when they open one, so a closed split has nothing to poll for.
    mount(30);
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    await settle(10 * 60_000);

    expect(ops.breakoutState).toHaveBeenCalledTimes(1);
  });

  it("polls while a split is open, one request at a time", async () => {
    ops.breakoutState.mockResolvedValue(openView(2));
    mount(3);
    await settle();
    expect(ops.breakoutState).toHaveBeenCalledTimes(1);

    // A server that has stopped answering: the poll must not stack requests up.
    ops.breakoutState.mockReturnValue(new Promise(() => {}));
    await settle(POLL);
    await settle(10 * POLL);

    expect(ops.breakoutState).toHaveBeenCalledTimes(2);
  });

  it("stops the poll and the countdown once the split ends", async () => {
    ops.breakoutState.mockResolvedValue(openView(2));
    mount(3);
    await settle();

    ops.breakoutState.mockResolvedValue(CLOSED);
    await settle(POLL);
    expect(ops.breakoutState).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    await settle(10 * 60_000);

    expect(ops.breakoutState).toHaveBeenCalledTimes(2);
  });

  it("reads at once when the tutor rings, and ignores anybody else's ring", async () => {
    const room = quietRoom();
    mount(2, room);
    await settle();

    await ring(room, "student");
    expect(ops.breakoutState).toHaveBeenCalledTimes(1);

    await ring(room, "tutor");
    expect(ops.breakoutState).toHaveBeenCalledTimes(2);
  });

  it("reads once more when its line comes back, since a ring sent while it was down never arrived", async () => {
    const room = quietRoom();
    mount(3, room);
    await settle();

    ops.breakoutState.mockResolvedValue(openView(2));
    await act(async () => {
      room.emit(RoomEvent.Reconnected);
    });

    expect(ops.breakoutState).toHaveBeenCalledTimes(2);
  });

  it("keeps a student in their group through a refused read", async () => {
    /**
     * Under load the session check refuses people who are in the room. That
     * read used to come back as a closed split, which is a recall: the
     * student was sent back to the class with the breakout still running.
     */
    const onRecall = vi.fn();
    ops.breakoutState.mockResolvedValue(openView(2));
    const { container } = render(
      <Breakout
        room={quietRoom() as never}
        roomId="r1"
        role="student"
        participantCount={4}
        onEnterBreakout={() => {}}
        onRecall={onRecall}
      />,
    );
    await settle();

    ops.breakoutState.mockResolvedValue(null);
    await settle(POLL);

    expect(container.textContent).toContain("you are in group 2");
    expect(onRecall).not.toHaveBeenCalled();
  });
});

describe("a tutor's press that does not get through", () => {
  /** The tutor's panel, in a class big enough to split. */
  const tutor = () =>
    render(
      <Breakout
        room={quietRoom() as never}
        roomId="r1"
        role="tutor"
        participantCount={3}
        onEnterBreakout={() => {}}
        onRecall={() => {}}
      />,
    );

  it("leaves Split into groups to press again, instead of Opening… until a reload", async () => {
    const screen = tutor();
    await settle();

    ops.openBreakouts.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "Split into groups" }));
    await settle();

    expect(screen.getByRole("button", { name: "Split into groups" })).toBeEnabled();
  });

  it("leaves Bring everyone back to press again", async () => {
    ops.breakoutState.mockResolvedValue(openView(null));
    const screen = tutor();
    await settle();

    ops.recallBreakouts.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const back = screen.getByRole("button", { name: /Bring everyone back/ });
    fireEvent.click(back);
    await settle();

    expect(back).toBeEnabled();
  });

  it("reloads the page when it is older than the server", async () => {
    const reload = vi.fn();
    Object.assign(here, { reload });
    sessionStorage.clear();
    const screen = tutor();
    await settle();

    ops.openBreakouts.mockRejectedValueOnce(
      Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Split into groups" }));
    await settle();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
