"use client";

import { useEffect, useRef } from "react";
import { ConnectionState, type Participant, type Room, RoomEvent } from "livekit-client";

/**
 * One small frame, to the room or to one person.
 *
 * Not while the connection is down: LiveKit logs the refusal to the console
 * itself, whatever catches it. `useRetell` is what says it once the line is back.
 * A signal-only reconnect is not down: the data channel stays open through it,
 * and a hand lowered or a chat doorbell then was lost, since neither is retold.
 */
export function say(room: Room, topic: string, body: string, to?: string, reliable = true): void {
  if (room.state !== ConnectionState.Connected && room.state !== ConnectionState.SignalReconnecting) return;
  void room.localParticipant
    .publishData(new TextEncoder().encode(body), {
      reliable,
      topic,
      ...(to ? { destinationIdentities: [to] } : {}),
    })
    .catch(() => undefined);
}

/**
 * Say again what only the data channel knows: to whoever arrives, and to the
 * room when this screen's own connection comes up.
 *
 * A frame is the only copy of a curve, a question or a spotlight. Somebody who
 * joined late or reloaded had an empty graph while the tutor taught from a full
 * one, and so did the whole class when the tutor's line dropped as they plotted.
 *
 * `tell` is handed whoever it is for, or nobody when it is for everybody.
 */
export function useRetell(room: Room, tell: (to?: Participant) => void): void {
  const latest = useRef(tell);
  useEffect(() => {
    latest.current = tell;
  });

  useEffect(() => {
    const toAll = () => latest.current();
    const toOne = (person: Participant) => latest.current(person);
    room.on(RoomEvent.Connected, toAll);
    room.on(RoomEvent.Reconnected, toAll);
    room.on(RoomEvent.ParticipantActive, toOne);
    return () => {
      room.off(RoomEvent.Connected, toAll);
      room.off(RoomEvent.Reconnected, toAll);
      room.off(RoomEvent.ParticipantActive, toOne);
    };
  }, [room]);
}
