"use client";

import { type MutableRefObject, type PointerEvent, useCallback, useEffect, useRef } from "react";

import { type BoardElement, type BoardView, extent, scrollbar } from "@/lib/studio/board";

import type { ViewApi } from "./useTutorView";

type Axis = "x" | "y";

/** Where the board is seen from: a change that moves this is a scroll or a zoom. */
const cameraOf = ({ scrollX, scrollY, zoom, width, height }: BoardView) => `${scrollX} ${scrollY} ${zoom.value} ${width} ${height}`;

/**
 * Scrollbars along the right and the bottom of the board.
 *
 * The board scrolls with a wheel, a trackpad or two fingers, and had nothing
 * on screen that said so: a tutor with a plain mouse wrote until the page was
 * full and then rubbed it out to carry on. They are for a mouse. A keyboard
 * has the arrow and page keys, and touch has the page itself, so they are
 * hidden from both, and from a screen reader.
 *
 * Painted straight onto the two thumbs, because that happens on every scroll
 * and every point of every stroke, and a render each time would show. At most
 * once a frame, however many changes land in it.
 */
export function BoardScroll({
  api,
  paintRef,
}: {
  api: ViewApi & { getSceneElementsIncludingDeleted: () => readonly BoardElement[] };
  /** Filled here; the board calls it whenever anything on the canvas moves. */
  paintRef: MutableRefObject<((elements: readonly BoardElement[], view: BoardView) => void) | null>;
}) {
  const thumbs = useRef<Record<Axis, HTMLDivElement | null>>({ x: null, y: null });
  /**
   * The bar being dragged. The stretch of board it stands for is held still
   * meanwhile, or the thumb would run away from the hand as the page grew.
   */
  const drag = useRef<{ axis: Axis; from: number; span: number; grab: number; perPixel: number } | null>(null);
  /** How far what is drawn reaches, measured once rather than on every scroll of a full page. */
  const drawn = useRef<({ elements: readonly BoardElement[] } & Record<Axis, ReturnType<typeof extent>>) | null>(null);

  const draw = useCallback((elements: readonly BoardElement[], view: BoardView) => {
    if (!view.width || !view.height) return;
    if (drawn.current?.elements !== elements) drawn.current = { elements, x: extent(elements, "x"), y: extent(elements, "y") };
    for (const axis of ["x", "y"] as const) {
      const thumb = thumbs.current[axis];
      if (!thumb) continue;
      let { at, size } = scrollbar(elements, view, axis, drawn.current[axis]);
      const held = drag.current;
      if (held?.axis === axis) {
        const shown = (axis === "x" ? view.width : view.height) / (view.zoom.value || 1);
        size = Math.min(1, shown / held.span);
        at = (-(axis === "x" ? view.scrollX : view.scrollY) - held.from) / held.span;
      }
      at = Math.min(1 - size, Math.max(0, at));
      thumb.style[axis === "x" ? "left" : "top"] = `${at * 100}%`;
      thumb.style[axis === "x" ? "width" : "height"] = `${size * 100}%`;
    }
  }, []);

  useEffect(() => {
    // The bars are hidden on a touch screen, so there is nothing to paint.
    const touch = window.matchMedia?.("(pointer: coarse)");
    let frame = 0;
    let wanted: Parameters<typeof draw> | null = null;
    let camera = cameraOf(api.getAppState());
    paintRef.current = (elements, view) => {
      if (touch?.matches) return;
      // Excalidraw grows a stroke, and drags a shape, inside the same array: only a
      // change that moved the camera can keep what was measured.
      const at = cameraOf(view);
      if (at === camera) drawn.current = null;
      camera = at;
      wanted = [elements, view];
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        if (wanted) draw(...wanted);
      });
    };
    if (!touch?.matches) draw(api.getSceneElementsIncludingDeleted(), api.getAppState());
    return () => {
      paintRef.current = null;
      cancelAnimationFrame(frame);
    };
  }, [api, draw, paintRef]);

  /** Show the board from here on this axis, in its own coordinates. */
  const scrollTo = (axis: Axis, start: number) => {
    const { scrollX, scrollY, zoom } = api.getAppState();
    api.updateScene({
      appState: { scrollX: axis === "x" ? -start : scrollX, scrollY: axis === "y" ? -start : scrollY, zoom },
      captureUpdate: "NEVER",
    });
  };

  const bar = (axis: Axis) => {
    const along = (event: PointerEvent) => (axis === "x" ? event.clientX : event.clientY);
    const release = () => {
      drag.current = null;
      draw(api.getSceneElementsIncludingDeleted(), api.getAppState());
    };
    return (
      <div
        // A press beside the thumb moves one screen that way, as any scrollbar does.
        onPointerDown={(event) => {
          if (event.target !== event.currentTarget || event.button !== 0) return;
          const view = api.getAppState();
          const thumb = thumbs.current[axis]?.getBoundingClientRect();
          if (!thumb) return;
          const shown = (axis === "x" ? view.width : view.height) / (view.zoom.value || 1);
          const start = -(axis === "x" ? view.scrollX : view.scrollY);
          scrollTo(axis, start + (along(event) < (axis === "x" ? thumb.left : thumb.top) ? -0.9 : 0.9) * shown);
        }}
        className={`absolute z-[3] [@media(pointer:coarse)]:hidden ${
          axis === "x" ? "bottom-0 left-4 right-4 h-3" : "bottom-4 right-0 top-4 w-3"
        }`}
      >
        <div
          ref={(element) => {
            thumbs.current[axis] = element;
          }}
          data-axis={axis}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const track = event.currentTarget.parentElement?.getBoundingClientRect();
            const length = axis === "x" ? track?.width : track?.height;
            if (!length) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            const view = api.getAppState();
            const { at, span } = scrollbar(api.getSceneElementsIncludingDeleted(), view, axis);
            const start = -(axis === "x" ? view.scrollX : view.scrollY);
            const perPixel = span / length;
            drag.current = { axis, from: start - at * span, span, perPixel, grab: start - along(event) * perPixel };
          }}
          onPointerMove={(event) => {
            const held = drag.current;
            if (held?.axis === axis) scrollTo(axis, held.grab + along(event) * held.perPixel);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          className={`absolute cursor-default rounded-full opacity-60 transition-opacity hover:opacity-80 active:opacity-90 ${
            axis === "x" ? "bottom-0.5 h-2 min-w-8" : "right-0.5 min-h-8 w-2"
          }`}
          style={{ background: "#475569" }}
        />
      </div>
    );
  };

  return (
    <div aria-hidden className="contents">
      {bar("y")}
      {bar("x")}
    </div>
  );
}
