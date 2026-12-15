"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import { CURVE_COLOURS, type Curve, type Graph, compile, readGraph, replacesGraph } from "@/lib/studio/maths";

import { EquationInput } from "./EquationInput";
import { say, useRetell } from "./useRetell";

/**
 * Graphing and geometry, via JSXGraph.
 *
 * §5.7.7 picked it on licensing: dual MIT / LGPL-3.0-or-later, explicitly fine
 * in a commercial product. **GeoGebra is not an option without a negotiated
 * paid licence**, and Desmos' embed terms are unverified — neither is used
 * here, and neither should be added without the decision being made first.
 *
 * ## The plotted function is parsed, never compiled
 *
 * `src/lib/studio/maths.ts` turns the text into a tree and evaluates it by
 * walking it. The alternative — `new Function("x", "return " + input)` — would
 * be arbitrary code execution in the other participant's session, because the
 * expression arrives over the data channel from their browser.
 *
 * ## Shared, like the board
 *
 * Both people see the same curves. A maths tool only the tutor can drive is a
 * screen share with extra steps; the point is that the student plots something
 * wrong and the tutor sees what they did.
 *
 * ## Mounted for the whole lesson, drawn once its tab is opened
 *
 * A curve sent to somebody who had not opened the tab was never received, and
 * the frame is the only copy. So it listens from the start, and fetches
 * JSXGraph when there is a graph to look at.
 */

const TOPIC = "maths";

/** The two methods of a JSXGraph board this file calls. */
type Axes = {
  create: (type: string, parents: unknown[], attrs?: unknown) => unknown;
  removeObject: (object: unknown) => void;
};

export function MathsBoard({ room, canEdit, shown = true }: { room: Room; canEdit: boolean; shown?: boolean }) {
  const holder = useRef<HTMLDivElement | null>(null);
  const [axes, setAxes] = useState<Axes | null>(null);
  const drawn = useRef<Map<string, unknown>>(new Map());

  /**
   * Each room's own graph. A room with none yet opens on the last one seen (a
   * breakout on the class's) at version 0, so whatever is plotted there is
   * newer. One graph for all rooms brought the breakout's back to the class at
   * version 0, and the class, further on, took nothing the tutor plotted next.
   */
  const [plots, setPlots] = useState<{ last: Graph; by: ReadonlyMap<Room, Graph> }>({
    last: { v: 0, curves: [] },
    by: new Map(),
  });
  const graph = plots.by.get(room) ?? { ...plots.last, v: 0 };
  const plot = useCallback(
    (next: Graph) => setPlots(({ by }) => ({ last: next, by: new Map(by).set(room, next) })),
    [room],
  );
  const { curves } = graph;

  /* ------------------------------------------------------------------ board */

  useEffect(() => {
    if (!shown) return;
    // Captured once: the cleanup must clear the map THIS effect drew into.
    const drawnCurves = drawn.current;
    let cancelled = false;

    void (async () => {
      // Loaded in the browser only: JSXGraph touches `document` at import.
      const JXG = (await import("jsxgraph")).default as unknown as {
        JSXGraph: { initBoard: (el: HTMLElement, opts: unknown) => unknown };
      };
      if (cancelled || !holder.current) return;

      setAxes(
        JXG.JSXGraph.initBoard(holder.current, {
          boundingbox: [-10, 10, 10, -10],
          axis: true,
          showCopyright: false,
          showNavigation: true,
          keepaspectratio: false,
          // Pan and zoom with a finger: half of these lessons are on a phone.
          pan: { enabled: true, needTwoFingers: false },
          zoom: { wheel: true, pinch: true },
        }) as Axes,
      );
    })();

    return () => {
      cancelled = true;
      drawnCurves.clear();
    };
  }, [shown]);

  /* ------------------------------------------------------- draw the curves */

  // Again when the axes arrive: on a slow line the curves were here first, and stayed undrawn.
  useEffect(() => {
    if (!axes) return;

    // Remove what is no longer in the list.
    for (const [id, object] of drawn.current) {
      if (!curves.some((curve) => curve.id === id)) {
        axes.removeObject(object);
        drawn.current.delete(id);
      }
    }

    for (const curve of curves) {
      if (drawn.current.has(curve.id)) continue;
      let fn: (x: number) => number;
      try {
        fn = compile(curve.expression);
      } catch {
        // A curve that arrived malformed over the wire is skipped, never
        // thrown: one bad expression must not blank the board for both people.
        continue;
      }
      const object = axes.create("functiongraph", [fn], {
        strokeColor: curve.colour,
        strokeWidth: 2,
        highlight: false,
      });
      drawn.current.set(curve.id, object);
    }
  }, [axes, curves]);

  /* ---------------------------------------------------------------- sharing */

  /** The graph a frame is compared with: the latest, not the one the last render drew. */
  const latest = useRef<Graph>(graph);
  useEffect(() => {
    latest.current = graph;
  });

  const tell = useCallback(
    ({ v, curves: all }: Graph, to?: string) => {
      if (canEdit && v > 0) say(room, TOPIC, JSON.stringify({ v, curves: all }), to);
    },
    [room, canEdit],
  );
  useRetell(room, (to) => tell(graph, to?.identity));

  useEffect(() => {
    const onData = (payload: Uint8Array, sender: { identity?: string } | undefined, _k: unknown, topic?: string) => {
      if (topic !== TOPIC) return;
      let theirs: Graph | null = null;
      try {
        theirs = readGraph(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        /* a malformed frame is dropped */
      }
      if (!theirs) return;
      if (replacesGraph(latest.current, theirs)) {
        latest.current = theirs;
        plot(theirs);
      } else if (latest.current.v > theirs.v) {
        // They were away when it changed.
        tell(latest.current, sender?.identity);
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, tell, plot]);

  const share = useCallback(
    (next: Curve[]) => {
      const mine = { v: graph.v + 1, curves: next };
      plot(mine);
      tell(mine);
    },
    [plot, graph.v, tell],
  );

  /**
   * `EquationInput` only commits a string its own `parse` accepted, so there is
   * nothing to re-validate here — `compile` would be the same parse twice.
   *
   * The curve limit is still this component's, because it is the only thing
   * that knows how many curves there are. It is stated before the attempt
   * rather than after a rejected click, and this guard closes the gap between
   * a stale render and the button.
   */
  const add = useCallback(
    (expression: string) => {
      // One nobody is using: by position, the curve after a removed one took a colour still on the graph.
      const colour = CURVE_COLOURS.find((free) => !curves.some((curve) => curve.colour === free));
      if (colour) share([...curves, { id: crypto.randomUUID(), expression, colour }]);
    },
    [curves, share],
  );

  return (
    <div className="flex h-full flex-col gap-2">
      <div
        ref={holder}
        className="min-h-[18rem] w-full flex-1 rounded-[var(--ac-radius)] border"
        style={{ borderColor: "var(--ac-line)", background: "#fff" }}
      />

      {curves.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {curves.map((curve) => (
            <li
              key={curve.id}
              className="flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2 py-1 text-[length:var(--ac-text-xs)]"
              style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
            >
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ background: curve.colour }}
              />
              <span className="ac-num">{curve.expression}</span>
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Remove ${curve.expression}`}
                  onClick={() => share(curves.filter((other) => other.id !== curve.id))}
                  style={{ color: "var(--ac-ink-3)" }}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit &&
        (curves.length >= CURVE_COLOURS.length ? (
          <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            Five curves at a time is the limit — remove one above to plot another.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <EquationInput canEdit={canEdit} onCommit={add} action="Plot" />
            {/* The one thing the input cannot know: the curves are shared. */}
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Both of you see the same graph.
            </p>
          </div>
        ))}
    </div>
  );
}
