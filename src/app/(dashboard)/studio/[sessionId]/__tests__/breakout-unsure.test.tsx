import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { BREAKOUT_TOPIC, type BreakoutView } from "@/lib/studio/breakout";

/**
 * A read of the split that does not answer.
 *
 * The poll runs only while a split is open, and a refused read keeps what is
 * shown. Together those left a screen whose read was refused at the tutor's
 * ring with no way to hear of the split: a student sat in the class while their
 * group worked, and the tutor's own split never showed.
 */

const ops = vi.hoisted(() => ({
  breakoutState: vi.fn(),
  joinBreakout: vi.fn(),
  openBreakouts: vi.fn(),
  recallBreakouts: vi.fn(),
}));
vi.mock("../ops-actions", () => ({
  breakoutStateAction: ops.breakoutState,
  joinBreakoutAction: ops.joinBreakout,
  openBreakoutsAction: ops.openBreakouts,
  recallBreakoutsAction: ops.recallBreakouts,
}));

const { Breakout } = await import("../Breakout");

const POLL = 15_000;
const CLOSED: BreakoutView = { open: false, groups: 0, endsAt: null, mine: null, assignments: [] };
const openView = (mine: number | null): BreakoutView => ({
  open: true,
  groups: 2,
  endsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  mine,
  assignments: [],
});

/** A room with no socket: a listener list per event. */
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
    /** The tutor's ring. */
    ring: () =>
      act(async () => {
        const frame = [new TextEncoder().encode("{}"), { attributes: { role: "tutor" } }, undefined, BREAKOUT_TOPIC];
        for (const listener of listeners.get(RoomEvent.DataReceived) ?? []) listener(...frame);
      }),
    localParticipant: { publishData: vi.fn(async () => {}) },
  };
  return room;
}

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function mount(role: "tutor" | "student", room = quietRoom()) {
  const onEnterBreakout = vi.fn();
  const view = render(
    <Breakout
      room={room as never}
      roomId="r1"
      role={role}
      participantCount={30}
      onEnterBreakout={onEnterBreakout}
      onRecall={() => {}}
    />,
  );
  return { ...view, room, onEnterBreakout };
}

beforeEach(() => {
  vi.useFakeTimers();
  ops.breakoutState.mockResolvedValue(CLOSED);
  ops.joinBreakout.mockResolvedValue({ token: "t", url: "wss://side", providerRoomId: "b2" });
  ops.openBreakouts.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a read of the split that does not answer", () => {
  it("is asked again until one does, so a student refused at the ring still goes to their group", async () => {
    const { room, onEnterBreakout } = mount("student");
    await settle();
    expect(vi.getTimerCount()).toBe(0);

    // The tutor splits the class; under load this student's read is refused.
    ops.breakoutState.mockResolvedValue(null);
    await room.ring();
    ops.breakoutState.mockResolvedValue(openView(2));
    await settle(POLL);

    expect(onEnterBreakout).toHaveBeenCalledWith({ token: "t", url: "wss://side", providerRoomId: "b2" });
  });

  it("asks for a student's place again when the first ask comes back without one", async () => {
    const { room, onEnterBreakout } = mount("student");
    await settle();

    // A new object every read, as every answer from the server is.
    ops.breakoutState.mockImplementation(async () => openView(2));
    ops.joinBreakout.mockResolvedValueOnce(null);
    await room.ring();
    expect(ops.joinBreakout).toHaveBeenCalledTimes(1);
    expect(onEnterBreakout).not.toHaveBeenCalled();

    await settle(POLL);
    expect(ops.joinBreakout).toHaveBeenCalledTimes(2);
    expect(onEnterBreakout).toHaveBeenCalledTimes(1);

    // In, so later reads ask for nothing more.
    await settle(POLL);
    expect(ops.joinBreakout).toHaveBeenCalledTimes(2);
  });

  it("does not send a student into a group the tutor called everyone back from while the ask was on its way", async () => {
    const { room, onEnterBreakout } = mount("student");
    await settle();

    let answer: (entry: unknown) => void = () => {};
    ops.joinBreakout.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    ops.breakoutState.mockResolvedValue(openView(2));
    await room.ring();
    expect(ops.joinBreakout).toHaveBeenCalledTimes(1);

    // Bring everyone back, heard before the token arrives.
    ops.breakoutState.mockResolvedValue(CLOSED);
    await room.ring();
    await act(async () => answer({ token: "t", url: "wss://side", providerRoomId: "b2" }));
    expect(onEnterBreakout).not.toHaveBeenCalled();
  });

  it("shows the tutor their own split once a read answers, and is quiet again after a closed one", async () => {
    const screen = mount("tutor");
    await settle();

    ops.breakoutState.mockResolvedValue(null);
    fireEvent.click(screen.getByRole("button", { name: "Split into groups" }));
    await settle();
    expect(ops.openBreakouts).toHaveBeenCalledTimes(1);

    ops.breakoutState.mockResolvedValue(openView(null));
    await settle(POLL);
    expect(screen.getByRole("button", { name: /Bring everyone back/ })).toBeInTheDocument();

    // A refused read while it runs, then the split ends: nothing left polling.
    ops.breakoutState.mockResolvedValue(null);
    await settle(POLL);
    ops.breakoutState.mockResolvedValue(CLOSED);
    await settle(POLL);
    expect(screen.getByRole("button", { name: "Split into groups" })).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });
});
