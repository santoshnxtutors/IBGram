"use client";

import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

import {
  type BoardPointer,
  type BoardView,
  PUBLISH_EVERY_MS,
  type TutorView,
  VIEW_TOPIC,
  followView,
  nearEdge,
  parseViewFrame,
  pointerFrame,
} from "@/lib/studio/board";
import { fromTutor } from "@/lib/studio/moderation";

import { say } from "./useRetell";

/**
 * The class sees what the tutor is looking at.
 *
 * The board has no edges, so a tutor who scrolled down to write went on
 * teaching on a part of the page no student had on screen. Their screen now
 * travels with them: every other board sits where theirs does, scaled to fit.
 * A student who scrolls or zooms for themselves is left alone, with one button
 * to come back, until the tutor turns the page. Pointers are `LaserLayer`'s.
 *
 * Nothing here is kept: it is the board's camera, not the board.
 */

/** A scroll this soon after a person's own touch, wheel or key is theirs; any other is a late frame of ours. */
const OWN_MOVE_MS = 1_000;

/** How long the tutor's camera stays still before the class is told, reliably, where it stopped. */
const SETTLE_MS = 300;

/** How long a student's board takes to glide to where the tutor's is. */
const GLIDE_MS = 150;

/** The part of Excalidraw's API this hook moves the camera with. */
export type ViewApi = {
  getAppState: () => BoardView;
  updateScene: (scene: {
    appState?: { scrollX: number; scrollY: number; zoom: { value: number } };
    captureUpdate?: "NEVER";
  }) => void;
};

type PointerUpdate = { pointer: { x: number; y: number; tool: "pointer" | "laser" }; button: "down" | "up" };

type Camera = { scrollX: number; scrollY: number; zoom: number };
const cameraOf = ({ scrollX, scrollY, zoom }: BoardView): Camera => ({ scrollX, scrollY, zoom: zoom.value });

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

  /** The view last sent to the class on either channel, its page, and the last sent reliably, if none has gone lossy since. */
  const sent = useRef({ body: "", page: "", settled: "" });
  /** This tab, and how many views it has sent: a late frame is older than one already shown. */
  const order = useRef({ tab: "", seq: 0 });
  const viewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointer = useRef<Omit<BoardPointer, "pts"> | null>(null);
  /** Every point since the last pointer frame went. */
  const points = useRef<[number, number][]>([]);

  const post = useCallback(
    (body: string, reliable: boolean, to?: string) => say(room, VIEW_TOPIC, body, to, reliable),
    [room],
  );

  /**
   * Tell the class, or one person who has just asked, what is on this screen.
   *
   * `moving` is a frame of a scroll or zoom still going on. It goes lossy: a
   * lost one is overtaken by the next, where on the reliable channel a bad
   * line queued them ahead of the strokes. A page turn never goes lossy, since
   * a student who missed it would stay on the old page, and nor does an answer
   * or a re-tell. Returns whether a lossy frame went, which wants a settled one.
   */
  const sendView = useCallback(
    (to?: string, moving = false): boolean => {
      if (!api || !leads || room.state !== ConnectionState.Connected) return false;
      const { scrollX, scrollY, zoom, width, height } = api.getAppState();
      // Behind another tab of the room the board has no size, and shows nothing to follow.
      if (!width || !height) return false;
      const view: TutorView = {
        page: openId.current,
        x: -scrollX,
        y: -scrollY,
        width: width / zoom.value,
        height: height / zoom.value,
        zoom: zoom.value,
      };
      const body = JSON.stringify(view);
      const lossy = moving && !to && view.page === sent.current.page;
      if (!to) {
        if (body === (lossy ? sent.current.body : sent.current.settled)) return false;
        // After a lossy frame the settled one always goes, even back where the last one was: the frame
        // that came back there may be the one lost.
        sent.current = { body, page: view.page, settled: lossy ? "" : body };
      }
      order.current.tab ||= Math.random().toString(36).slice(2, 10);
      order.current.seq += 1;
      post(JSON.stringify({ view: { ...view, ...order.current } }), !lossy, to);
      return lossy;
    },
    [api, leads, openId, post, room],
  );

  /** Excalidraw's `onPointerUpdate`. Lossy, one frame each 50 ms at most, with every point since the last. */
  const onPointerUpdate = useCallback(
    ({ pointer: at, button }: PointerUpdate) => {
      pointer.current = { page: openId.current, x: at.x, y: at.y, laser: at.tool === "laser", down: button === "down" };
      points.current.push([at.x, at.y]);
      pointerTimer.current ??= setTimeout(() => {
        pointerTimer.current = undefined;
        post(pointerFrame(pointer.current!, points.current.splice(0)), false);
      }, PUBLISH_EVERY_MS);
    },
    [openId, post],
  );

  useEffect(
    () => () => {
      clearTimeout(viewTimer.current);
      clearTimeout(settleTimer.current);
      clearTimeout(pointerTimer.current);
      viewTimer.current = undefined;
      settleTimer.current = undefined;
      pointerTimer.current = undefined;
    },
    [sendView, post],
  );

  /* --------------------------------------------------------- everybody else */

  const tutor = useRef<TutorView | null>(null);
  /** The tutor's tab and the count of the last view taken from it. */
  const heardFrom = useRef({ tab: "", seq: 0 });
  /** Where the tutor is writing, for a screen too small to show all of theirs. */
  const focus = useRef<{ x: number; y: number } | undefined>(undefined);
  /** Where this board was last put, by a jump or by a step of a glide. Null is nowhere yet: hidden, or a page just opened. */
  const placed = useRef<BoardView | null>(null);
  const touchedAt = useRef(0);
  /** The glide under way, and the animation frame that moves it on. */
  const glide = useRef<{ from: Camera; to: Camera; at: number } | null>(null);
  const frame = useRef(0);

  /** Move the camera, and remember it as ours, so `onChange` does not take it for this person's own scroll. */
  const put = useCallback(
    ({ scrollX, scrollY, zoom: value }: Camera, now: BoardView) => {
      // The same object while the zoom holds: a new one repaints Excalidraw's whole toolbar for a scroll.
      const zoom = now.zoom.value === value ? now.zoom : { value };
      placed.current = { scrollX, scrollY, zoom, width: now.width, height: now.height };
      api?.updateScene({ appState: { scrollX, scrollY, zoom }, captureUpdate: "NEVER" });
    },
    [api],
  );

  /** Put this board where the tutor's is: a short glide, so it neither jumps nor lags. */
  const place = useCallback(() => {
    const view = tutor.current;
    if (!api || !view || awayNow.current || view.page !== openId.current) return;
    const now = api.getAppState();
    if (!now.width || !now.height) {
      placed.current = null;
      return;
    }
    const to = followView(view, now, focus.current);
    const from = placed.current;
    /**
     * Straight there when a page has just turned or nothing is placed yet:
     * the page has its own camera still to land. So too where a glide would
     * not be seen, or should not be.
     */
    if (!from || document.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      glide.current = null;
      put(to, now);
      return;
    }
    // From the camera last put, which Excalidraw may not have drawn yet: its own state can be a step behind.
    glide.current = { from: cameraOf(from), to, at: Date.now() };
    if (frame.current) return;
    const step = () => {
      const run = glide.current;
      const state = api.getAppState();
      if (!run || awayNow.current || !state.width || !state.height) {
        frame.current = 0;
        glide.current = null;
        return;
      }
      const progress = Math.min(1, (Date.now() - run.at) / GLIDE_MS);
      const eased = 1 - (1 - progress) ** 3;
      const mix = (key: keyof Camera) => run.from[key] + (run.to[key] - run.from[key]) * eased;
      put(progress < 1 ? { scrollX: mix("scrollX"), scrollY: mix("scrollY"), zoom: mix("zoom") } : run.to, state);
      if (progress < 1) {
        frame.current = requestAnimationFrame(step);
        return;
      }
      frame.current = 0;
      glide.current = null;
    };
    frame.current = requestAnimationFrame(step);
  }, [api, openId, put]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    if (!api || leads) return;

    const onData = (
      payload: Uint8Array,
      participant: { attributes?: Readonly<Record<string, string>> } | undefined,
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
        const { tab, seq } = frame.view;
        if (tab !== undefined && seq !== undefined) {
          // Overtaken on the way: what it says is already out of date.
          if (tab === heardFrom.current.tab && seq <= heardFrom.current.seq) return;
          heardFrom.current = { tab, seq };
        }
        // A page the tutor turns is the class's, whoever had wandered off.
        if (tutor.current && tutor.current.page !== frame.view.page) wander(false);
        tutor.current = frame.view;
        if (frame.view.page === openId.current) place();
        else if (!awayNow.current) onTutorPage(frame.view.page);
        return;
      }

      // A phone shows part of the tutor's screen, so it moves along with the
      // writing. Never for a pointer passing over: that would be seasickness.
      const at = frame.pointer;
      if (at.page === openId.current && (at.down || at.laser) && nearEdge(at, api.getAppState())) {
        focus.current = at;
        place();
      }
    };

    const onLeft = (participant: { attributes?: Readonly<Record<string, string>> }) => {
      if (!fromTutor(participant)) return;
      tutor.current = null;
      wander(false);
    };

    room.on(RoomEvent.DataReceived, onData).on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => {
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
          if (!sendView(undefined, true)) return;
          // Once it has stopped, said again reliably: the last lossy frame may never have arrived.
          clearTimeout(settleTimer.current);
          settleTimer.current = setTimeout(() => sendView(), SETTLE_MS);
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
    if (tutor.current && tutor.current.page !== openId.current) return onTutorPage(tutor.current.page);
    // The glide back starts where this person had got to, not where they were last put.
    if (api && placed.current) {
      const { scrollX, scrollY, zoom, width, height } = api.getAppState();
      placed.current = { scrollX, scrollY, zoom, width, height };
    }
    place();
  }, [api, onTutorPage, openId, place, wander]);

  /** Has the tutor's board said where it is? One from before this existed never does. */
  const heard = useCallback(() => tutor.current !== null, []);

  return { away, onChange, onPointerUpdate, sendView, touched, turned, follow, heard };
}
