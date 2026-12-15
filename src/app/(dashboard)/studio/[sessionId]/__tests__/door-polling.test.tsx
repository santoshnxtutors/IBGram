import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { LOBBY_TOPIC, type LobbyState } from "@/lib/studio/lobby";

import { Wire, person } from "./fake-class";

/**
 * How often the door asks the server.
 *
 * The tutor's panel polled every ten seconds for the whole lesson, and the
 * waiting page every five for as long as the tab stayed open — at ten thousand
 * people, hundreds of server actions a second about a door nobody was at.
 */

const lobby = vi.hoisted(() => {
  const refresh = vi.fn();
  return {
    state: vi.fn(),
    knock: vi.fn(async () => false),
    admit: vi.fn(async () => {}),
    refresh,
    // One object, as Next's own router is: a new one per render would re-run
    // every effect that depends on it.
    router: { refresh },
  };
});

vi.mock("../lobby-actions", () => ({
  lobbyStateAction: lobby.state,
  knockLobbyAction: lobby.knock,
  admitLobbyAction: lobby.admit,
}));
vi.mock("next/navigation", () => ({ useRouter: () => lobby.router }));

const report = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, message: "Reported." })));
vi.mock("@/app/(dashboard)/student/schedule/actions", () => ({ reportNobodyJoinedAction: report }));

const { Lobby } = await import("../Lobby");
const { WaitingRoom } = await import("../WaitingRoom");

const STATE: LobbyState = {
  waiting: [],
  admitted: true,
  startsAt: null,
  canAdmit: true,
  closed: false,
  expecting: false,
};

/** The class, with a tutor in it. */
let wire: Wire;
let room: ReturnType<Wire["join"]>;

/** Time passing, with every answer that arrives in it landing before the next timer — as in a browser. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  room = wire.join(person("tutor"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the tutor's queue", () => {
  const tutor = () =>
    render(<Lobby room={room as never} roomId="room-1" role="tutor" canModerate connected />);

  it("reads once and then stops when everybody expected is already in", async () => {
    lobby.state.mockResolvedValue(STATE);
    tutor();
    await wait(0);
    await wait(10 * 60_000);

    expect(lobby.state).toHaveBeenCalledTimes(1);
  });

  it("keeps watching while somebody still has to be let in", async () => {
    lobby.state.mockResolvedValue({ ...STATE, expecting: true });
    tutor();
    await wait(0);
    await wait(10_000);
    await wait(10_000);

    expect(lobby.state).toHaveBeenCalledTimes(3);
  });

  it("keeps watching through a refused read, which is a failed session check, not an empty door", async () => {
    // What `lobbyStateAction` answers when `participantOf` comes back null.
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    tutor();
    await wait(0);
    lobby.state.mockResolvedValue({ ...STATE, expecting: true });
    await wait(10_000);
    await wait(10_000);

    expect(lobby.state).toHaveBeenCalledTimes(3);
  });

  const ASHA = { userId: "asha", name: "Asha Rao", since: new Date(0).toISOString(), preflight: null } as never;

  it("says nobody is waiting to a screen reader, and shows nothing", async () => {
    lobby.state.mockResolvedValue(STATE);
    tutor();
    await wait(0);
    expect(screen.getByRole("status")).toHaveTextContent("Nobody is waiting.");
    expect(screen.getByRole("status")).toHaveClass("sr-only");
  });

  it("keeps whoever is on the list through a refused read", async () => {
    lobby.state.mockResolvedValue({ ...STATE, expecting: true, waiting: [ASHA] });
    tutor();
    await wait(0);
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    await wait(10_000);

    expect(screen.getByRole("button", { name: "Let in Asha Rao" })).toBeInTheDocument();
  });

  it("is rung by staff and the tutor's own frames, and not by somebody already let in", async () => {
    /**
     * A student in a loop of rings used up the tutor's reads for the minute,
     * and the list went blank on whoever really was outside.
     */
    lobby.state.mockResolvedValue(STATE);
    tutor();
    await wait(0);
    for (const who of [person("student"), person("parent"), person("staff")]) wire.join(who);

    for (const from of ["student-1", "parent-1"]) await wire.deliver("tutor-1", LOBBY_TOPIC, { kind: "knock" }, from);
    expect(lobby.state).toHaveBeenCalledTimes(1);
    await wire.deliver("tutor-1", LOBBY_TOPIC, { kind: "knock" }, "staff-1");
    expect(lobby.state).toHaveBeenCalledTimes(2);
  });

  it("lets somebody in, tells them, and can be pressed again when it did not get through", async () => {
    lobby.state.mockResolvedValue({ ...STATE, expecting: true, waiting: [ASHA] });
    tutor();
    await wait(0);
    const button = screen.getByRole("button", { name: "Let in Asha Rao" });

    lobby.admit.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(button);
    await wait(0);
    expect(wire.from("tutor-1", LOBBY_TOPIC)).toEqual([]);
    expect(button).toBeEnabled();

    lobby.state.mockResolvedValue(STATE);
    fireEvent.click(button);
    await wait(0);
    expect(lobby.admit).toHaveBeenLastCalledWith({ roomId: "room-1", userId: "asha" });
    expect(wire.from("tutor-1", LOBBY_TOPIC).map((frame) => frame.body)).toEqual([{ kind: "admit" }]);
    expect(screen.getByRole("status")).toHaveTextContent("Nobody is waiting.");
  });
});

describe("a student already let in", () => {
  it("rings no doorbell when the server recorded no knock", async () => {
    lobby.state.mockResolvedValue({ ...STATE, canAdmit: false });
    render(<Lobby room={room as never} roomId="room-1" role="student" canModerate={false} connected />);
    await wait(0);
    await wait(60_000);

    expect(lobby.knock).toHaveBeenCalledTimes(1);
    expect(wire.sent).toEqual([]);
    expect(lobby.state).toHaveBeenCalledTimes(1);
  });
});

describe("the waiting page", () => {
  it("stops asking once the class has closed, and says so", async () => {
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false, closed: true });
    render(<WaitingRoom roomId="room-1" message="You are in the waiting room." />);
    await wait(0);
    await wait(10 * 60_000);

    expect(lobby.state).toHaveBeenCalledTimes(1);
    expect(screen.getByText("This class has closed")).toBeTruthy();
  });

  it("goes in the moment it is admitted", async () => {
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    render(<WaitingRoom roomId="room-1" message="You are in the waiting room." />);
    await wait(0);
    expect(lobby.refresh).not.toHaveBeenCalled();

    lobby.state.mockResolvedValue({ ...STATE, admitted: true, canAdmit: false });
    await wait(5_000);
    expect(lobby.refresh).toHaveBeenCalledTimes(1);
  });

  it("escalates to IBGram once after five minutes, however often it is pressed", async () => {
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    render(<WaitingRoom roomId="room-1" message="Waiting." reportSessionId="session-1" />);
    await wait(0);
    expect(screen.queryByRole("button", { name: "Tell IBGram" })).toBeNull();

    await wait(5 * 60_000);
    const button = screen.getByRole("button", { name: "Tell IBGram" });
    fireEvent.click(button);
    fireEvent.click(button);
    await wait(0);

    expect(report).toHaveBeenCalledTimes(1);
    expect((report.mock.calls[0] as unknown as [FormData])[0].get("id")).toBe("session-1");
    expect(screen.getByText("Reported.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Message my tutor" })).toBeTruthy();
  });

  /** Waiting, a second at a time: the pace changes on a render, and one long `wait` has only one at its end. */
  async function sit(seconds: number) {
    for (let i = 0; i < seconds; i += 1) await wait(1_000);
  }

  it("asks every five seconds for two minutes, then every fifteen", async () => {
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    render(<WaitingRoom roomId="room-1" message="Waiting." />);
    await wait(0);
    expect(lobby.state).toHaveBeenCalledTimes(1);

    await sit(120);
    expect(lobby.state).toHaveBeenCalledTimes(1 + 24);

    await sit(60);
    expect(lobby.state).toHaveBeenCalledTimes(1 + 24 + 4);
  });

  it("asks at once when the tab is looked at again, and is quick for another two minutes", async () => {
    lobby.state.mockResolvedValue({ ...STATE, admitted: false, canAdmit: false });
    render(<WaitingRoom roomId="room-1" message="Waiting." />);
    await wait(0);
    await sit(180);
    lobby.state.mockClear();

    const visibility = vi.spyOn(document, "visibilityState", "get");
    const tabIs = async (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      fireEvent(document, new Event("visibilitychange"));
      await wait(0);
    };
    await tabIs("hidden");
    expect(lobby.state).not.toHaveBeenCalled();

    await tabIs("visible");
    expect(lobby.state).toHaveBeenCalledTimes(1);
    await sit(120);
    expect(lobby.state).toHaveBeenCalledTimes(1 + 24);
    await sit(60);
    expect(lobby.state).toHaveBeenCalledTimes(1 + 24 + 4);
    visibility.mockRestore();
  });
});
