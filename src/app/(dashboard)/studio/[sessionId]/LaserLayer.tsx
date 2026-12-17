"use client";

import { type MutableRefObject, useEffect, useRef } from "react";
import { type Participant, type Room, RoomEvent } from "livekit-client";

import {
  type BoardPointer,
  type BoardView,
  PUBLISH_EVERY_MS,
  VIEW_TOPIC,
  parseViewFrame,
  pointerFrame,
} from "@/lib/studio/board";
import { fromStudent } from "@/lib/studio/channel";
import { isField } from "@/lib/studio/keys";
import { fromTutor } from "@/lib/studio/moderation";

import { say } from "./useRetell";

/**
 * Everybody's pointer, and their laser, over the board.
 *
 * Excalidraw's own way of showing another person's pointer, its
 * "collaborators", re-rendered its whole interface on a student's screen for
 * every frame of the tutor's: half of all the renders there while the tutor
 * drew. And a student could not hold a laser at all, since on a view-only
 * board Excalidraw pans on every drag whatever tool is in hand. This is one
 * canvas lying over Excalidraw's, painted from requestAnimationFrame and never
 * through React, and nothing on it is drawn on the board or saved.
 *
 * Frames come 20 times a second with every point since the last, and are
 * played back 100 ms behind, so the dot and the trail glide where they used to
 * jump. Never ahead of the last point: a guess overshoots, then snaps back.
 */

/** How long a pointer stays once its frames stop. */
const POINTER_IDLE_MS = 4_000;

/** How far behind its frames a pointer is played: far enough that there is always a next point to move towards. */
const PLAYOUT_MS = 100;

/** How long a laser's trail takes to thin from its head to nothing. */
const TRAIL_MS = 800;

/** Excalidraw's laser red: what the tutor sees their own laser in. */
const TUTOR_COLOUR = "red";

/** Everybody else's, picked by who they are, so each keeps one colour on every screen all lesson. */
const PALETTE = ["--ac-navy-500", "--ac-azure-600", "--ac-ok", "--ac-warn"];

type Sample = { x: number; y: number; t: number; down: boolean };

/** One person's pointer: their points, newest last, each with the time it is shown at. */
type Mark = { page: string; name: string; colour: string; samples: Sample[]; down: boolean; heard: number };

type ToScreen = (x: number, y: number) => [number, number];

function colourOf(element: Element, identity: string): string {
  let hash = 0;
  for (const char of identity) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const style = getComputedStyle(element);
  return style.getPropertyValue(PALETTE[hash % PALETTE.length]!).trim() || style.color;
}

/** Where a pointer is at time `at`: between the points either side of it, held at the first or the last. */
function headAt(samples: readonly Sample[], at: number): Sample {
  const next = samples.findIndex((sample) => sample.t >= at);
  if (next <= 0) return samples[next === 0 ? 0 : samples.length - 1]!;
  const from = samples[next - 1]!;
  const to = samples[next]!;
  const along = (at - from.t) / (to.t - from.t);
  return { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along, t: at, down: from.down };
}

/** The trail as it stands at `at`: wide at the head, thinning to nothing 0.8 s behind it. Returns the head. */
function paintTrail(context: CanvasRenderingContext2D, mark: Mark, at: number, toScreen: ToScreen): Sample {
  const head = headAt(mark.samples, at);
  const played = mark.samples.filter((sample) => sample.t < at);
  const points = [...played, head];
  context.strokeStyle = mark.colour;
  context.lineCap = "round";
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!;
    const to = points[index]!;
    const left = 1 - (at - to.t) / TRAIL_MS;
    if (!from.down || left <= 0) continue;
    context.lineWidth = 6 * left;
    context.beginPath();
    context.moveTo(...toScreen(from.x, from.y));
    context.lineTo(...toScreen(to.x, to.y));
    context.stroke();
  }
  return head;
}

type Props = {
  room: Room;
  api: { getAppState: () => BoardView };
  /** The page on the canvas: a pointer on any other is not drawn. */
  openId: MutableRefObject<string>;
  /** This seat's own laser is in hand: a drag points instead of moving the board. */
  on: boolean;
  /** Escape puts it down. */
  onStop: () => void;
};

export function LaserLayer({ room, api, openId, on, onStop }: Props) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  /** This screen's own laser: drawn at once, and with no name on it. */
  const own = useRef<Mark | null>(null);
  /** Paint until nothing is left to show. Filled by the effect that paints. */
  const repaint = useRef(() => {});

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const people = new Map<string, Mark>();
    const style = getComputedStyle(element);
    const halo = style.getPropertyValue("--ac-surface").trim() || style.color;
    const font = `600 12px ${style.fontFamily || "sans-serif"}`;
    let frame = 0;

    const paint = () => {
      frame = 0;
      const context = element.getContext("2d");
      if (!context) return;
      const { scrollX, scrollY, zoom, width, height } = api.getAppState();
      const ratio = window.devicePixelRatio || 1;
      // The size of Excalidraw's own canvas, which lies under this one. Setting it clears it, so only on a change.
      if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
        element.width = Math.round(width * ratio);
        element.height = Math.round(height * ratio);
      }
      // Behind another tab of the room there is nothing to paint on; the next frame that arrives wakes it.
      if (!width || !height) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      // As Excalidraw draws, less the offset of its container on the page: this canvas is that container's box.
      const toScreen: ToScreen = (x, y) => [(x + scrollX) * zoom.value, (y + scrollY) * zoom.value];
      const now = Date.now();
      let busy = false;

      for (const [identity, mark] of people) {
        if (mark.page !== openId.current || now - mark.heard > POINTER_IDLE_MS) {
          people.delete(identity);
          continue;
        }
        busy = true;
        const head = paintTrail(context, mark, now - PLAYOUT_MS, toScreen);
        const [x, y] = toScreen(head.x, head.y);
        context.fillStyle = mark.colour;
        context.beginPath();
        context.arc(x, y, 4, 0, Math.PI * 2);
        context.fill();
        if (!mark.name) continue;
        context.font = font;
        context.lineJoin = "round";
        context.lineWidth = 3;
        context.strokeStyle = halo;
        context.strokeText(mark.name, x + 8, y + 18);
        context.fillText(mark.name, x + 8, y + 18);
      }

      const mine = own.current;
      if (mine && mine.page === openId.current && now - mine.samples.at(-1)!.t < TRAIL_MS) {
        busy = true;
        paintTrail(context, mine, now, toScreen);
      } else {
        own.current = null;
      }
      if (busy) frame = requestAnimationFrame(paint);
    };
    const wake = () => {
      frame ||= requestAnimationFrame(paint);
    };

    const onData = (payload: Uint8Array, participant?: Participant, _kind?: unknown, topic?: string) => {
      const identity = participant?.identity;
      if (topic !== VIEW_TOPIC || !identity || identity === room.localParticipant.identity) return;
      let frame: ReturnType<typeof parseViewFrame> = null;
      try {
        frame = parseViewFrame(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        return;
      }
      if (!frame || !("pointer" in frame)) return;
      const { pointer } = frame;
      // From the role signed into the sender's token: anybody but the tutor shows only while pointing a laser, and
      // only a student holds one. A parent sitting in watches.
      const tutor = fromTutor(participant);
      if (!tutor && !(pointer.laser && fromStudent(participant))) return;
      if (pointer.page !== openId.current) {
        if (people.delete(identity)) wake();
        return;
      }

      const now = Date.now();
      const known = people.get(identity);
      const mark: Mark =
        known && known.page === pointer.page
          ? known
          : {
              page: pointer.page,
              name: participant.name?.trim().split(/\s+/)[0] || (tutor ? "Tutor" : ""),
              colour: tutor ? TUTOR_COLOUR : colourOf(element, identity),
              samples: [],
              down: false,
              heard: now,
            };
      people.set(identity, mark);
      // What has played and faded is never drawn again.
      while (mark.samples.length > 1 && mark.samples[1]!.t < now - PLAYOUT_MS - TRAIL_MS) mark.samples.shift();

      // Each point at its place in the 50 ms it was drawn in, after any already here.
      const from = Math.max(mark.samples.at(-1)?.t ?? 0, now - PUBLISH_EVERY_MS);
      const { pts } = pointer;
      pts.forEach(([x, y], index) => {
        // A press let go during this frame was still down for every point before its last.
        const down = index === pts.length - 1 ? pointer.down : pointer.down || mark.down;
        mark.samples.push({ x, y, t: from + ((now - from) * (index + 1)) / pts.length, down: pointer.laser && down });
      });
      mark.down = pointer.laser && pointer.down;
      mark.heard = now;
      wake();
    };

    const onLeft = (participant: Participant) => {
      if (people.delete(participant.identity)) wake();
    };

    repaint.current = wake;
    room.on(RoomEvent.DataReceived, onData).on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => {
      cancelAnimationFrame(frame);
      repaint.current = () => {};
      room.off(RoomEvent.DataReceived, onData).off(RoomEvent.ParticipantDisconnected, onLeft);
    };
  }, [room, api, openId]);

  /** This seat's own laser: drawn here at once, and sent to the room, lossy, a frame each 50 ms at most. */
  useEffect(() => {
    const element = canvas.current;
    if (!on || !element) return;
    const colour = colourOf(element, room.localParticipant.identity);
    const pending: [number, number][] = [];
    let last: Omit<BoardPointer, "pts"> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const send = () => {
      clearTimeout(timer);
      timer = undefined;
      if (last && pending.length > 0) say(room, VIEW_TOPIC, pointerFrame(last, pending.splice(0)), undefined, false);
    };

    const point = (event: PointerEvent, down: boolean) => {
      const { scrollX, scrollY, zoom } = api.getAppState();
      const box = element.getBoundingClientRect();
      const x = (event.clientX - box.left) / zoom.value - scrollX;
      const y = (event.clientY - box.top) / zoom.value - scrollY;
      const page = openId.current;
      const held = last?.down ?? false;
      last = { page, x, y, laser: true, down };
      pending.push([x, y]);
      // Only a press leaves a trail, and the point it is let go at ends it.
      if (down || held) {
        const now = Date.now();
        const mark: Mark = own.current?.page === page ? own.current : { page, name: "", colour, samples: [], down, heard: now };
        mark.samples.push({ x, y, t: now, down });
        own.current = mark;
        repaint.current();
      }
      timer ??= setTimeout(send, PUBLISH_EVERY_MS);
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      element.setPointerCapture(event.pointerId);
      point(event, true);
    };
    const onMove = (event: PointerEvent) => point(event, last?.down ?? false);
    const onUp = (event: PointerEvent) => {
      if (!last?.down) return;
      point(event, false);
      send();
    };
    // Ended where it was last seen: a cancelled pointer need not say where it went, and some browsers say 0, 0.
    const release = () => {
      if (last?.down) {
        last = { ...last, down: false };
        pending.push([last.x, last.y]);
      }
      send();
    };
    // First, before the room's own Escape (which leaves full screen), and only that: it is answered here.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isField(event.target)) return;
      event.preventDefault();
      onStop();
    };
    // The wheel still scrolls and zooms the board: handed on to Excalidraw's own canvas underneath.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      element.parentElement?.querySelector("canvas.interactive")?.dispatchEvent(new WheelEvent("wheel", event));
    };

    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", release);
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", release);
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey, { capture: true });
      // Put down mid-press: the room is told the press has ended.
      release();
    };
  }, [on, onStop, room, api, openId]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-laser
      className="absolute inset-0 z-3 h-full w-full"
      // Only while this seat's laser is in hand does it take the pointer, and a drag then points instead of panning.
      style={on ? { cursor: "crosshair", touchAction: "none" } : { pointerEvents: "none" }}
    />
  );
}
