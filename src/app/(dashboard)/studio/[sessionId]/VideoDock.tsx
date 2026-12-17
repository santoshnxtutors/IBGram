"use client";

import { type PointerEvent, type ReactNode, memo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Video, VideoOff } from "lucide-react";

import type { Peer } from "./Classroom";
import { PanelBoundary } from "./PanelBoundary";
import { VideoTile } from "./VideoTile";

/**
 * The faces over the board, in one box that goes in whichever corner suits.
 *
 * They float rather than sit in a band above the stage: in the flow they stole
 * height from the working area and vanished in full screen, which is exactly
 * when a tutor most needs to see whether the student is still following. Fixed
 * to one corner, though, they sat on whatever the lesson had there, so the box
 * moves. Dragged, it follows the pointer by a transform written straight onto
 * it, so a drag costs no render; let go, it settles into the nearest corner,
 * and this device keeps that corner for every lesson after.
 *
 * In full screen the controls come along in the same box, because the bars
 * they live on are put away.
 */

type Corner = `${"top" | "bottom"}-${"left" | "right"}`;
const CORNERS: readonly Corner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];

/** `localStorage`, not the tab's: a corner suits a screen, not one lesson. */
const CORNER_KEY = "ibgram.studio.dock";

/** A press that travels further than this is a drag, not a click on the button it started on. */
const DRAG_PX = 6;

function keptCorner(): Corner | null {
  try {
    const kept = localStorage.getItem(CORNER_KEY);
    return CORNERS.find((corner) => corner === kept) ?? null;
  } catch {
    return null;
  }
}

/** A tile is drawn again when its own person changes, not when the box moves or somebody else speaks. */
const MemoVideoTile = memo(VideoTile);

export function VideoDock({
  peers,
  controls,
  board,
}: {
  /** The faces, in the order shown. Empty where they are not wanted, such as on People. */
  peers: readonly Peer[];
  /** In full screen, the controls that ride along. */
  controls?: ReactNode;
  /** On the board, where Help and the zoom run along the bottom. */
  board: boolean;
}) {
  const [chosen, setChosen] = useState<Corner | null>(keptCorner);
  /**
   * The faces put away on this screen only. A tutor working through a past
   * paper often wants the page and nothing else, and a student shy of their
   * room can take the tiles off their own screen without turning their camera
   * off. It is a view preference, not a moderation act: nobody is muted and
   * nobody is told.
   */
  const [hidden, setHidden] = useState(false);
  const press = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);
  /** The press that ended a drag, so the click it ends in is not taken as a press on a button. */
  const dragged = useRef(false);

  // Until somebody moves it. On the board the top right is the page row and
  // the shape library, so there it starts at the bottom, above Help.
  const corner = chosen ?? (board ? "bottom-right" : "top-right");
  const top = corner.startsWith("top");
  const left = corner.endsWith("left");

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (event.button !== 0) return;
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    // No button down: a mouse let go off the box, where the box never heard
    // it, and is only passing over now. Without this the box followed it.
    if (event.buttons === 0) {
      press.current = null;
      event.currentTarget.style.transform = "";
      return;
    }
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.moving) {
      if (Math.hypot(dx, dy) < DRAG_PX) return;
      held.moving = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.currentTarget.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  };

  /** Into the corner nearest where it was let go, gliding there from the pointer rather than jumping. */
  const settle = (box: HTMLElement) => {
    const from = box.getBoundingClientRect();
    box.style.transform = "";
    const area = box.parentElement?.getBoundingClientRect();
    if (!area) return;
    const next: Corner = `${from.top + from.height / 2 < area.top + area.height / 2 ? "top" : "bottom"}-${
      from.left + from.width / 2 < area.left + area.width / 2 ? "left" : "right"
    }`;
    try {
      localStorage.setItem(CORNER_KEY, next);
    } catch {
      /* kept for this lesson only */
    }
    flushSync(() => setChosen(next));
    const to = box.getBoundingClientRect();
    if ("animate" in box && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      box.animate(
        [{ transform: `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        { duration: 180, easing: "ease-out" },
      );
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current;
    press.current = null;
    if (!held?.moving) return;
    dragged.current = true;
    settle(event.currentTarget);
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    press.current = null;
    event.currentTarget.style.transform = "";
  };

  if (peers.length === 0 && !controls) return null;

  return (
    <div
      // See-through to the pointer, so the board between the pieces can still
      // be drawn on; every piece is a handle. `touch-none` keeps a finger's
      // drag from scrolling the page instead.
      className={`pointer-events-none absolute z-20 flex max-w-[calc(100%-1.5rem)] touch-none select-none gap-1.5 sm:max-w-[60%] ${
        top ? "top-2 flex-col" : `${board ? "bottom-20" : "bottom-2"} flex-col-reverse`
      } ${left ? "left-3 items-start" : "right-3 items-end"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClickCapture={(event) => {
        if (!dragged.current) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {controls && <div className={`pointer-events-auto flex flex-wrap gap-1.5 ${left ? "" : "justify-end"}`}>{controls}</div>}

      {peers.length > 0 && (
        <button
          type="button"
          onClick={() => setHidden((was) => !was)}
          title={hidden ? "Show the video" : "Hide the video on your screen only"}
          className="pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[length:var(--ac-text-xs)] font-semibold shadow-sm"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)", opacity: 0.92 }}
        >
          {hidden ? <Video aria-hidden size={16} /> : <VideoOff aria-hidden size={16} />}
          {hidden ? `Video (${peers.length})` : "Hide video"}
        </button>
      )}

      {peers.length > 0 && !hidden && (
        <div
          title="Drag to another corner"
          className={`pointer-events-auto flex cursor-grab flex-wrap gap-1.5 active:cursor-grabbing ${left ? "" : "justify-end"}`}
        >
          <PanelBoundary>
            {peers.map((peer) => (
              <div
                key={peer.identity}
                // The tile is a fixed 160px below lg; here it fills the box, or a phone sees half a face.
                className="h-14 w-20 overflow-hidden rounded-[var(--ac-radius-sm)] shadow-md sm:h-24 sm:w-36 [&>div]:h-full! [&>div]:w-full!"
                style={{ border: "1px solid var(--ac-line)" }}
              >
                {/* `videoOnly`: the People pane behind this is hidden, not
                    unmounted, and still owns the audio. A second attach here
                    plays every remote voice twice. */}
                <MemoVideoTile peer={peer} videoOnly />
              </div>
            ))}
          </PanelBoundary>
        </div>
      )}
    </div>
  );
}
