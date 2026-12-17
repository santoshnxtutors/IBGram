"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, useTransition } from "react";

import type { Paper } from "@/lib/studio/pages";
import { formatClassTime, viewerTimeZone } from "@/lib/student/timezone";

import { loadBoardStillAction } from "./still-actions";

/**
 * A board the room saved, opened when somebody asks for it.
 *
 * §5.7.8 replaced recording with the event stream, and the board stills are
 * the part of it a student actually revises from. They were written every
 * thirty seconds and shown to nobody once the class ended; this is the
 * reader, mounted under a pinned doubt in the homework list and in the class
 * record.
 *
 * Never inside a `<form>`: Excalidraw's menu items are `<button>`s with no
 * `type`, so in a form every one of them submits it.
 *
 * Nothing is fetched until the button is pressed. The still arrives through
 * `loadBoardStillAction`, which checks the viewer against the class, and the
 * canvas chunk loads with it.
 */

const BoardCanvas = dynamic(
  () => {
    // Fonts from this origin, as in Board.tsx. Set before Excalidraw loads.
    (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
    return import("./BoardCanvas");
  },
  {
    ssr: false,
    loading: () => (
      <p className="p-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Opening the board…
      </p>
    ),
  },
);

const button = {
  className: "rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold",
  style: {
    borderColor: "var(--ac-line-strong)",
    background: "var(--ac-surface)",
    color: "var(--ac-ink)",
    minHeight: 44,
  },
};

export function BoardStill({
  sessionId,
  snapshotId,
  label = "Show the board",
  paper,
}: {
  /** The class it was saved in. The action re-checks the viewer against it. */
  sessionId: string;
  snapshotId: string;
  label?: string;
  /** The page's paper, from its `page.paper` event, when the still is of a known page. */
  paper?: Paper;
}) {
  const [elements, setElements] = useState<unknown[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();

  const open = () => {
    setFailed(false);
    start(async () => {
      const result = await loadBoardStillAction({ sessionId, snapshotId });
      if (result.ok) setElements(result.elements);
      else setFailed(true);
    });
  };

  if (elements) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {elements.length === 0 ? (
          // A still with nothing on it is a page that had been cleared, and
          // saying so beats an empty white box that looks like a fault.
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            The board was blank when this was saved.
          </p>
        ) : (
          <div
            className="h-90 w-full min-w-0 overflow-hidden rounded-[var(--ac-radius-sm)] border"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <BoardCanvas elements={elements} paper={paper} sessionId={sessionId} />
          </div>
        )}
        <div>
          <button type="button" onClick={() => setElements(null)} {...button}>
            Close the board
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div>
        <button type="button" onClick={open} disabled={pending} {...button}>
          {pending ? "Opening…" : label}
        </button>
      </div>
      {failed && (
        <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
          That board could not be opened. It may have been removed from the class record.
        </p>
      )}
    </div>
  );
}

/**
 * An instant in the viewer's own zone, printed only once that zone is known.
 *
 * The record pages are server-rendered and a student's zone exists only in
 * the browser, so the server's version of this is nothing at all — the same
 * rule as `ClassesBoard`, which shows no time rather than the deploy host's.
 */
export function LocalWhen({ at, show = "full" }: { at: Date; show?: "full" | "time" }) {
  const [zone, setZone] = useState<string | null>(null);

  // The `.then()` shape is the one the flow-insensitive set-state-in-effect
  // rule accepts; the `live` guard stops a write after unmount.
  useEffect(() => {
    let live = true;
    Promise.resolve(viewerTimeZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!zone) return null;
  const when = formatClassTime(at, zone);
  return <>{show === "full" ? when.full : `${when.time} ${when.zoneLabel}`}</>;
}
