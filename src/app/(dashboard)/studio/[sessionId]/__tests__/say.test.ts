import { ConnectionState, type Room } from "livekit-client";
import { describe, expect, it, vi } from "vitest";

import { say } from "../useRetell";

const roomIn = (state: ConnectionState) => {
  const publishData = vi.fn(async () => {});
  return { room: { state, localParticipant: { publishData } } as unknown as Room, publishData };
};

describe("say", () => {
  it("speaks while connected and through a signal-only reconnect, whose data channel stays open", () => {
    for (const state of [ConnectionState.Connected, ConnectionState.SignalReconnecting]) {
      const { room, publishData } = roomIn(state);
      say(room, "t", "{}", "student-1");
      expect(publishData).toHaveBeenCalledWith(expect.anything(), {
        reliable: true,
        topic: "t",
        destinationIdentities: ["student-1"],
      });
    }
  });

  it("stays quiet while the line is down", () => {
    for (const state of [ConnectionState.Disconnected, ConnectionState.Connecting, ConnectionState.Reconnecting]) {
      const { room, publishData } = roomIn(state);
      say(room, "t", "{}");
      expect(publishData).not.toHaveBeenCalled();
    }
  });
});
