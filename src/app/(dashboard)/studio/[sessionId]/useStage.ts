"use client";

import { type RefObject, useEffect, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import { isField } from "@/lib/studio/keys";
import { MODERATION_TOPIC, type StageView, encodeModeration, fromTutor, parseModeration } from "@/lib/studio/moderation";

import { say, useRetell } from "./useRetell";

/** Somebody who pressed a key this recently is still writing. */
const TYPING_MS = 10_000;

/**
 * The class goes where the tutor goes.
 *
 * Every screen kept a tab of its own, so "look at the graph" moved nobody: the
 * tutor taught at the board while a student sat on the faces.
 *
 * A student is moved when the TUTOR moves and at no other time, so one who goes
 * to look at something else is left there until the lesson moves on. Never to
 * the faces: the tutor glancing at the class must not take the board away from
 * somebody copying it down. And never out of a sentence they are typing.
 *
 * Returns the tab the tutor is on, for the line that says so and offers the way
 * there.
 */
export function useStage({
  room,
  leads,
  view,
  show,
  stage,
}: {
  room: Room;
  /** This is the tutor: they lead, and follow nobody. */
  leads: boolean;
  view: StageView;
  show: (view: StageView) => void;
  /** The main area. Typing in the chat beside it is not interrupted by a tab changing. */
  stage: RefObject<HTMLElement | null>;
}): StageView | null {
  const [tutor, setTutor] = useState<{ room: Room; view: StageView } | null>(null);

  const here = encodeModeration({ kind: "stage", view });
  useEffect(() => {
    if (leads) say(room, MODERATION_TOPIC, here);
  }, [room, leads, here]);
  useRetell(room, (to) => {
    if (leads) say(room, MODERATION_TOPIC, here, to?.identity);
  });

  useEffect(() => {
    if (leads) return;
    let last: StageView | null = null;
    let typedAt = 0;

    const onData = (
      payload: Uint8Array,
      participant?: { attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      // The role signed into the sender's token: one student may not steer the rest.
      if (topic !== MODERATION_TOPIC || !fromTutor(participant)) return;
      let message: ReturnType<typeof parseModeration> = null;
      try {
        message = parseModeration(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        return;
      }
      if (message?.kind !== "stage") return;
      setTutor({ room, view: message.view });
      const moved = message.view !== last;
      last = message.view;
      // Not while they type, nor while a field of theirs on the stage still has the cursor: a pause is not leaving.
      const focused = document.activeElement;
      const writing = Date.now() - typedAt <= TYPING_MS || (isField(focused) && stage.current?.contains(focused));
      if (moved && message.view !== "people" && !writing) show(message.view);
    };
    const onLeft = (participant: { attributes?: Readonly<Record<string, string>> }) => {
      if (fromTutor(participant)) setTutor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (isField(event.target) && stage.current?.contains(event.target)) typedAt = Date.now();
    };

    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.ParticipantDisconnected, onLeft);
    window.addEventListener("keydown", onKey, true);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.off(RoomEvent.ParticipantDisconnected, onLeft);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [room, leads, show, stage]);

  // A breakout is another room, and the tutor of the last one is not in it.
  return tutor?.room === room ? tutor.view : null;
}
