"use client";

import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import { MAX_MESSAGE_BYTES } from "@/lib/studio/board";
import { mayAnnotate } from "@/lib/studio/pages";

/**
 * Drawing on top of a screen share.
 *
 * §7 T6: *"Screen share with annotation on top of it, because pointing at a
 * PDF is half the job."*
 *
 * ## The one thing that must not go wrong
 *
 * This layer sits over the shared screen, so **when annotation is off it must
 * not take pointer events at all** — otherwise the tutor cannot click the
 * video tiles, the controls, or anything else underneath it, and the only
 * symptom is that the room has silently stopped responding. `mayAnnotate` in
 * `pages.ts` is that decision, tested there, and it is also why the controls
 * sit in their own `pointer-events: auto` box rather than inheriting from the
 * canvas: the button that turns annotation back on cannot be inside the thing
 * that is switched off.
 *
 * ## Coordinates are fractions of the frame, not pixels
 *
 * The two people have different window sizes. A mark stored in pixels lands
 * somewhere else on the other screen — which, for a feature whose entire
 * purpose is pointing at a specific line of a PDF, makes it worse than
 * useless. Everything on the wire is 0…1 of the share's own box, rounded to
 * four places because more is smaller than a pixel on a 4K display and costs
 * bytes on the data channel.
 *
 * ## Whose mark is whose is decided by the receiver
 *
 * A stroke carries no colour and no identity. Marks drawn here are the warn
 * token, marks that arrived are the navy one, and that is settled by **which
 * side of the channel the stroke came from** — a fact LiveKit gives us — never
 * by a field in the payload, which is a claim. Without that rule a peer could
 * publish a white stroke that nobody can see, or one that looks like the
 * tutor's.
 *
 * ## Clearing does not touch the board
 *
 * One action, its own topic, its own state. The board is the subject of the
 * lesson and lives in `Board.tsx` on topic `"board"`; wiping a scribble off a
 * screen share must never be able to wipe the lesson's working.
 */

const TOPIC = "annotate";

/** A ceiling on both axes, because every stroke arrives from another browser. */
const MAX_POINTS = 500;
const MAX_STROKES = 200;

type Point = readonly [number, number];

type Stroke = {
  id: string;
  points: Point[];
  /** Set by the receiver, never read from the payload. See the note above. */
  mine: boolean;
};

type Props = {
  room: Room;
  /**
   * False for an observer. Their token already forbids publishing, so this is
   * the second check at the place a UI bug would bypass.
   */
  canAnnotate: boolean;
};

const round = (value: number) => Math.round(value * 1e4) / 1e4;

/** Read an incoming frame, or drop it. One bad packet must never throw. */
function parseFrame(raw: unknown): { clear: true } | { stroke: Omit<Stroke, "mine"> } | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;

  if (candidate.clear === true) return { clear: true };

  const id = candidate.id;
  if (typeof id !== "string" || !id || id.length > 64) return null;
  if (!Array.isArray(candidate.points) || candidate.points.length > MAX_POINTS) return null;

  const points: Point[] = [];
  for (const item of candidate.points) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [x, y] = item as unknown[];
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    // Clamped rather than rejected: a point slightly outside the box is a
    // rounding artefact, not an attack, and dropping the stroke for it would
    // lose a mark the other person can see themselves drawing.
    points.push([Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]);
  }
  if (points.length === 0) return null;

  return { stroke: { id, points } };
}

export function Annotate({ room, canAnnotate }: Props) {
  const [on, setOn] = useState(false);
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  const canvas = useRef<HTMLCanvasElement | null>(null);
  /** The stroke being drawn right now. Kept out of state: see `extend`. */
  const drawing = useRef<Stroke | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });

  const active = mayAnnotate(on, canAnnotate);

  /* ----------------------------------------------------------------- the box */

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setBox({ width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  /* --------------------------------------------------------------- the paint */

  const pen = useCallback((element: HTMLCanvasElement, mine: boolean) => {
    const style = getComputedStyle(element);
    // The design tokens are the source of truth for the colour; canvas needs a
    // concrete value, so it is read from the cascade rather than written here.
    const token = style.getPropertyValue(mine ? "--ac-warn" : "--ac-navy-500").trim();
    return token || style.color;
  }, []);

  /** Repaint everything. Only on a change of the stroke set or the box size. */
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context || box.width === 0 || box.height === 0) return;

    context.clearRect(0, 0, element.width, element.height);
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";

    for (const stroke of strokes) {
      context.strokeStyle = pen(element, stroke.mine);
      context.beginPath();
      stroke.points.forEach(([x, y], index) => {
        const point: [number, number] = [x * box.width, y * box.height];
        if (index === 0) context.moveTo(...point);
        else context.lineTo(...point);
      });
      context.stroke();
    }
  }, [strokes, box, pen]);

  /* --------------------------------------------------------------- the wire */

  useEffect(() => {
    const onData = (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== TOPIC) return;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      const frame = parseFrame(raw);
      if (!frame) return;

      if ("clear" in frame) {
        setStrokes([]);
        return;
      }

      // Replace by id, so the live partials of one stroke collapse into one
      // mark instead of stacking up as the sender draws it.
      setStrokes((current) => {
        const next = current.filter((stroke) => stroke.id !== frame.stroke.id);
        next.push({ ...frame.stroke, mine: false });
        return next.slice(-MAX_STROKES);
      });
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  const send = useCallback(
    (frame: { id: string; points: Point[] } | { clear: true }) => {
      if (!canAnnotate) return;
      const body = new TextEncoder().encode(JSON.stringify(frame));
      // Over the limit the frame is dropped rather than fragmenting the
      // channel the lesson's own signalling shares. The point cap above keeps
      // a stroke well inside it, so this is a guard, not a path.
      if (body.byteLength > MAX_MESSAGE_BYTES) return;
      void room.localParticipant.publishData(body, { reliable: true, topic: TOPIC }).catch(() => undefined);
    },
    [room, canAnnotate],
  );

  /* -------------------------------------------------------------- the pointer */

  const at = useCallback((event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [
      round(rect.width ? (event.clientX - rect.left) / rect.width : 0),
      round(rect.height ? (event.clientY - rect.top) / rect.height : 0),
    ];
  }, []);

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!active) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drawing.current = { id: crypto.randomUUID(), points: [at(event)], mine: true };
    },
    [active, at],
  );

  /**
   * Extend the live stroke by painting the new segment only.
   *
   * The in-progress stroke is deliberately NOT in React state: a full repaint
   * of every mark on every pointer move is what makes annotation stutter on a
   * phone, and the segment being added is one `lineTo`.
   */
  const extend = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const stroke = drawing.current;
      const element = canvas.current;
      const context = element?.getContext("2d");
      if (!active || !stroke || !element || !context) return;
      if (stroke.points.length >= MAX_POINTS) return;

      const previous = stroke.points[stroke.points.length - 1]!;
      const point = at(event);
      stroke.points.push(point);

      context.lineWidth = 3;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.strokeStyle = pen(element, true);
      context.beginPath();
      context.moveTo(previous[0] * box.width, previous[1] * box.height);
      context.lineTo(point[0] * box.width, point[1] * box.height);
      context.stroke();

      // The other side sees the stroke grow rather than appearing at the end.
      // Replaced by id there, so sending it repeatedly is idempotent.
      if (stroke.points.length % 8 === 0) send({ id: stroke.id, points: stroke.points });
    },
    [active, at, box, pen, send],
  );

  const finish = useCallback(() => {
    const stroke = drawing.current;
    drawing.current = null;
    if (!stroke) return;
    setStrokes((current) => [...current, stroke].slice(-MAX_STROKES));
    send({ id: stroke.id, points: stroke.points });
  }, [send]);

  const clear = useCallback(() => {
    drawing.current = null;
    setStrokes([]);
    send({ clear: true });
  }, [send]);

  /* -------------------------------------------------------------------- view */

  return (
    /**
     * The wrapper never takes pointer events. Only the canvas does, and only
     * while annotation is on — see the note at the top of the file.
     */
    <div className="pointer-events-none absolute inset-0">
      <canvas
        ref={canvas}
        width={box.width}
        height={box.height}
        onPointerDown={begin}
        onPointerMove={extend}
        onPointerUp={finish}
        onPointerCancel={finish}
        className="h-full w-full"
        style={{
          pointerEvents: active ? "auto" : "none",
          // Without this a drag scrolls the page on a touch screen instead of
          // drawing.
          touchAction: active ? "none" : "auto",
          cursor: active ? "crosshair" : "default",
        }}
        aria-hidden={!active}
        aria-label={active ? "Annotation layer" : undefined}
      />

      {canAnnotate ? (
        <div className="pointer-events-auto absolute right-2 top-2 flex gap-2">
          <button
            type="button"
            onClick={() => setOn((current) => !current)}
            aria-pressed={on}
            className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
            style={{
              minHeight: 44,
              borderColor: on ? "var(--ac-warn)" : "var(--ac-line-strong)",
              // Orange is a fill, never text.
              background: on ? "var(--ac-warn-50)" : "var(--ac-surface)",
              color: on ? "var(--ac-warn)" : "var(--ac-ink)",
            }}
          >
            {on ? "Stop drawing" : "Draw on this"}
          </button>

          {strokes.length > 0 ? (
            <button
              type="button"
              onClick={clear}
              className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
              style={{
                minHeight: 44,
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
              }}
            >
              Clear marks
            </button>
          ) : null}

          <p className="sr-only" role="status">
            {active
              ? "Drawing on the shared screen. Your marks are orange, theirs are navy."
              : "Not drawing. Clicks go through to the shared screen."}
          </p>
        </div>
      ) : null}
    </div>
  );
}
