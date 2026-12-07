import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { LobbyState } from "@/lib/studio/lobby";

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

const room = {
  on: () => room,
  off: () => room,
  localParticipant: { publishData: vi.fn(async () => {}) },
};

/** Time passing, with every answer that arrives in it landing before the next timer — as in a browser. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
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
});

describe("a student already let in", () => {
  it("rings no doorbell when the server recorded no knock", async () => {
    lobby.state.mockResolvedValue({ ...STATE, canAdmit: false });
    render(<Lobby room={room as never} roomId="room-1" role="student" canModerate={false} connected />);
    await wait(0);
    await wait(60_000);

    expect(lobby.knock).toHaveBeenCalledTimes(1);
    expect(room.localParticipant.publishData).not.toHaveBeenCalled();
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
});
