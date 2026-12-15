"use client";

import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

import {
  type BoardView,
  PUBLISH_EVERY_MS,
  type TutorPointer,
  type TutorView,
  VIEW_TOPIC,
  followView,
  nearEdge,
  parseViewFrame,
} from "@/lib/studio/board";
import { fromTutor } from "@/lib/studio/moderation";

import { say } from "./useRetell";

/**
 * The class sees what the tutor is looking at, and where they are pointing.
 *
 * The board has no edges, so a tutor who scrolled down to write went on
 * teaching on a part of the page no student had on screen. Their screen now
 * travels with them: every other board sits where theirs does, scaled to fit,
 * and shows their pointer. A student who scrolls or zooms for themselves is
 * left alone, with one button to come back, until the tutor turns the page.
 *
 * Nothing here is kept: it is the board's camera, not the board.
 */

/** How long the tutor's pointer stays on a student's board once it stops moving. */
const POINTER_IDLE_MS = 4_000;

/** A scroll this soon after a person's own touch, wheel or key is theirs; any other is a late frame of ours. */
const OWN_MOVE_MS = 1_000;

/** The part of Excalidraw's API this hook moves the camera with. */
export type ViewApi = {
  getAppState: () => BoardView;
  updateScene: (scene: {
    appState?: { scrollX: number; scrollY: number; zoom: { value: number } };
    collaborators?: Map<string, unknown>;
    captureUpdate?: "NEVER";
  }) => void;
};

type PointerUpdate = { pointer: { x: number; y: number; tool: "pointer" | "laser" }; button: "down" | "up" };

export function useTutorView({
  room,
  api,
  openId,
  leads,
  onTutorPage,
}: {
  room: Room;
  api: ViewApi | null;
  /** The page on this canvas. */
  openId: MutableRefObject<string>;
  /** This is the tutor's board: it is followed and follows nobody. */
  leads: boolean;
  /** The tutor is on another page than this board, which is following them. Stable. */
  onTutorPage: (page: string) => void;
}) {
  /** This person is looking somewhere of their own. The ref is for handlers, the state for the button. */
  const [away, setAway] = useState(false);
  const awayNow = useRef(false);
  const wander = useCallback((on: boolean) => {
    awayNow.current = on;
    setAway(on);
  }, []);

  /* ------------------------------------------------------------- the tutor */

  const sent = useRef("");
  const viewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointer = useRef<TutorPointer | null>(null);

  const post = useCallback(
    (body: string, reliable: boolean, to?: string) => say(room, VIEW_TOPIC, body, to, reliable),
    [room],
  );

  /** Tell the class, or one person who has just asked, what is on this screen. */
  const sendView = useCallback(
    (to?: string) => {
      if (!api || !leads || room.state !== ConnectionState.Connected) return;
      const { scrollX, scrollY, zoom, width, height } = api.getAppState();
      // Behind another tab of the room the board has no size, and shows nothing to follow.
      if (!width || !height) return;
      const view: TutorView = {
        page: openId.current,
        x: -scrollX,
        y: -scrollY,
        width: width / zoom.value,
        height: height / zoom.value,
        zoom: zoom.value,
      };
      const body = JSON.stringify({ view });
      if (!to) {
        if (body === sent.current) return;
        sent.current = body;
      }
      post(body, true, to);
    },
    [api, leads, openId, post, room],
  );

  /** Excalidraw's `onPointerUpdate`. Lossy: the next one is 50 ms behind it. */
  const onPointerUpdate = useCallback(
    ({ pointer: at, button }: PointerUpdate) => {
      pointer.current = { page: openId.current, x: at.x, y: at.y, laser: at.tool === "laser", down: button === "down" };
      pointerTimer.current ??= setTimeout(() => {
        pointerTimer.current = undefined;
        post(JSON.stringify({ pointer: pointer.current }), false);
      }, PUBLISH_EVERY_MS);
    },
    [openId, post],
  );

  useEffect(
    () => () => {
      clearTimeout(viewTimer.current);
      clearTimeout(pointerTimer.current);
      viewTimer.current = undefined;
      pointerTimer.current = undefined;
    },
    [sendView, post],
  );

  /* --------------------------------------------------------- everybody else */

  const tutor = useRef<TutorView | null>(null);
  /** Where the tutor is writing, for a screen too small to show all of theirs. */
  const focus = useRef<{ x: number; y: number } | undefined>(undefined);
  /** Where this board was last put. Null is nowhere yet: hidden, or a page just opened. */
  const placed = useRef<BoardView | null>(null);
  const touchedAt = useRef(0);

  /** Put this board where the tutor's is. */
  const place = useCallback(() => {
    const view = tutor.current;
    if (!api || !view || awayNow.current || view.page !== openId.current) return;
    const { width, height } = api.getAppState();
    if (!width || !height) {
      placed.current = null;
      return;
    }
    const { scrollX, scrollY, zoom } = followView(view, { width, height }, focus.current);
    placed.current = { scrollX, scrollY, zoom: { value: zoom }, width, height };
    // Even when it looks to be there already: a page just turned has its own camera still to land.
    api.updateScene({ appState: { scrollX, scrollY, zoom: { value: zoom } }, captureUpdate: "NEVER" });
  }, [api, openId]);

  useEffect(() => {
    if (!api || leads) return;
    let idle: ReturnType<typeof setTimeout> | undefined;

    /** Excalidraw draws it as another person's cursor, with a fading trail behind a laser. */
    const show = (at: TutorPointer | null, name = "Tutor") =>
      api.updateScene({
        collaborators: new Map(
          at
            ? [
                [
                  "tutor",
                  {
                    username: name,
                    button: at.down ? "down" : "up",
                    pointer: { x: at.x, y: at.y, tool: at.laser ? "laser" : "pointer", laserColor: "red" },
                  },
                ],
              ]
            : [],
        ),
      });

    const onData = (
      payload: Uint8Array,
      participant: { name?: string; attributes?: Readonly<Record<string, string>> } | undefined,
      _kind: unknown,
      topic?: string,
    ) => {
      // From the role signed into the sender's token: a student may not steer the class.
      if (topic !== VIEW_TOPIC || !fromTutor(participant)) return;
      let frame: ReturnType<typeof parseViewFrame> = null;
      try {
        frame = parseViewFrame(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        return;
      }
      if (!frame) return;

      if ("view" in frame) {
        // A page the tutor turns is the class's, whoever had wandered off.
        if (tutor.current && tutor.current.page !== frame.view.page) wander(false);
        tutor.current = frame.view;
        if (frame.view.page === openId.current) place();
        else if (!awayNow.current) onTutorPage(frame.view.page);
        return;
      }

      const here = frame.pointer.page === openId.current;
      show(here ? frame.pointer : null, participant?.name || undefined);
      clearTimeout(idle);
      idle = setTimeout(() => show(null), POINTER_IDLE_MS);
      // A phone shows part of the tutor's screen, so it moves along with the
      // writing. Never for a pointer passing over: that would be seasickness.
      if (here && (frame.pointer.down || frame.pointer.laser) && nearEdge(frame.pointer, api.getAppState())) {
        focus.current = frame.pointer;
        place();
      }
    };

    const onLeft = (participant: { attributes?: Readonly<Record<string, string>> }) => {
      if (!fromTutor(participant)) return;
      tutor.current = null;
      wander(false);
      clearTimeout(idle);
      show(null);
    };

    room.on(RoomEvent.DataReceived, onData).on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => {
      clearTimeout(idle);
      room.off(RoomEvent.DataReceived, onData).off(RoomEvent.ParticipantDisconnected, onLeft);
    };
  }, [api, leads, room, openId, place, wander, onTutorPage]);

  /* -------------------------------------------------------- what Board calls */

  /** The camera or the canvas's size may have changed. */
  const onChange = useCallback(
    (state: BoardView) => {
      if (leads) {
        viewTimer.current ??= setTimeout(() => {
          viewTimer.current = undefined;
          sendView();
        }, PUBLISH_EVERY_MS);
        return;
      }
      if (awayNow.current || !tutor.current) return;
      const at = placed.current;
      if (!at || at.width !== state.width || at.height !== state.height) return place();
      const moved =
        Math.abs(at.scrollX - state.scrollX) > 1 ||
        Math.abs(at.scrollY - state.scrollY) > 1 ||
        Math.abs(at.zoom.value - state.zoom.value) > 0.001;
      if (moved && Date.now() - touchedAt.current < OWN_MOVE_MS) wander(true);
    },
    [leads, place, sendView, wander],
  );

  /** This person has touched, scrolled or typed at the canvas themselves. */
  const touched = useCallback(() => {
    touchedAt.current = Date.now();
  }, []);

  /** Another page is on the canvas now: `own` when this person turned to it. */
  const turned = useCallback(
    (own: boolean) => {
      if (leads) return;
      placed.current = null;
      focus.current = undefined;
      wander(own && tutor.current !== null && tutor.current.page !== openId.current);
      place();
    },
    [leads, openId, place, wander],
  );

  /** Back to the tutor, on whatever page they are. */
  const follow = useCallback(() => {
    wander(false);
    if (tutor.current && tutor.current.page !== openId.current) onTutorPage(tutor.current.page);
    else place();
  }, [onTutorPage, openId, place, wander]);

  /** Has the tutor's board said where it is? One from before this existed never does. */
  const heard = useCallback(() => tutor.current !== null, []);

  return { away, onChange, onPointerUpdate, sendView, touched, turned, follow, heard };
}
