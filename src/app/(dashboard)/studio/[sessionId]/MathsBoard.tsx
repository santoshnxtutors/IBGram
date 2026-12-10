"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import { compile } from "@/lib/studio/maths";

import { EquationInput } from "./EquationInput";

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
 */

const TOPIC = "maths";

type Curve = { id: string; expression: string; colour: string };

/** Distinguishable in both themes, and distinguishable from each other. */
const COLOURS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"];

export function MathsBoard({ room, canEdit }: { room: Room; canEdit: boolean }) {
  const holder = useRef<HTMLDivElement | null>(null);
  const boardRef = useRef<{ create: (type: string, parents: unknown[], attrs?: unknown) => unknown; removeObject: (o: unknown) => void } | null>(null);
  const drawn = useRef<Map<string, unknown>>(new Map());

  const [curves, setCurves] = useState<Curve[]>([]);

  /* ------------------------------------------------------------------ board */

  useEffect(() => {
    // Captured once: the cleanup must clear the map THIS effect drew into.
    const drawnCurves = drawn.current;
    let cancelled = false;

    void (async () => {
      // Loaded in the browser only: JSXGraph touches `document` at import.
      const JXG = (await import("jsxgraph")).default as unknown as {
        JSXGraph: { initBoard: (el: HTMLElement, opts: unknown) => unknown };
      };
      if (cancelled || !holder.current) return;

      boardRef.current = JXG.JSXGraph.initBoard(holder.current, {
        boundingbox: [-10, 10, 10, -10],
        axis: true,
        showCopyright: false,
        showNavigation: true,
        keepaspectratio: false,
        // Pan and zoom with a finger: half of these lessons are on a phone.
        pan: { enabled: true, needTwoFingers: false },
        zoom: { wheel: true, pinch: true },
      }) as typeof boardRef.current;
    })();

    return () => {
      cancelled = true;
      boardRef.current = null;
      drawnCurves.clear();
    };
  }, []);

  /* ------------------------------------------------------- draw the curves */

  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;

    // Remove what is no longer in the list.
    for (const [id, object] of drawn.current) {
      if (!curves.some((curve) => curve.id === id)) {
        board.removeObject(object);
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
      const object = board.create("functiongraph", [fn], {
        strokeColor: curve.colour,
        strokeWidth: 2,
        highlight: false,
      });
      drawn.current.set(curve.id, object);
    }
  }, [curves]);

  /* ---------------------------------------------------------------- sharing */

  useEffect(() => {
    const onData = (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== TOPIC) return;
      try {
        const incoming = JSON.parse(new TextDecoder().decode(payload)) as Curve[];
        if (!Array.isArray(incoming)) return;
        // Whole list, not a diff: there are at most a handful of curves, and a
        // diff protocol for five items is complexity with nothing to show.
        setCurves(incoming.slice(0, COLOURS.length));
      } catch {
        /* a malformed frame is dropped */
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  const share = useCallback(
    (next: Curve[]) => {
      setCurves(next);
      if (!canEdit) return;
      void room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(next)), {
        reliable: true,
        topic: TOPIC,
      }).catch(() => undefined);
    },
    [room, canEdit],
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
      if (curves.length >= COLOURS.length) return;
      share([
        ...curves,
        { id: crypto.randomUUID(), expression, colour: COLOURS[curves.length % COLOURS.length]! },
      ]);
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
        (curves.length >= COLOURS.length ? (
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
