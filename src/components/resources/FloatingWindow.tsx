"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, GripHorizontal, HelpCircle, MoveDiagonal2, RotateCcw, X } from "lucide-react";

/**
 * A small window that floats over whatever the student is doing: the
 * calculator and the graph tool both live in one.
 *
 * - Drag it by its top bar; resize it from the bottom-right corner.
 * - Collapse it to a slim bar (the bar can say something, like the last answer).
 * - A keyboard shortcut opens and closes it from anywhere on the page.
 * - ↺ puts it back to its first size and place.
 * Place, size and collapsed state are remembered on this device, per window.
 */

const BAR_W = 240;
const MARGIN = 12;

type Saved = { x: number; y: number; w: number; min: boolean };

function clamp(x: number, y: number, w: number, h: number) {
  const maxX = Math.max(MARGIN, window.innerWidth - w - MARGIN);
  const maxY = Math.max(MARGIN, window.innerHeight - Math.min(h, window.innerHeight) - MARGIN);
  return { x: Math.min(Math.max(MARGIN, x), maxX), y: Math.min(Math.max(MARGIN, y), maxY) };
}

export type FloatingWindowProps = {
  open: boolean;
  onClose: () => void;
  onToggle?: () => void;
  /** localStorage key for place and size. */
  storageKey: string;
  title: string;
  /** Alt + this letter opens and closes it, e.g. "c". */
  shortcut?: string;
  tips?: string;
  defaultW: number;
  minW: number;
  maxW: number;
  /** First place: from the right edge and from the top. */
  defaultRight?: number;
  defaultTop?: number;
  /** What the collapsed bar says. */
  barText?: string;
  tint?: boolean;
  /** The window's body, given its current width. */
  children: (width: number) => ReactNode;
};

export function FloatingWindow({
  open,
  onClose,
  onToggle,
  storageKey,
  title,
  shortcut,
  tips,
  defaultW,
  minW,
  maxW,
  defaultRight = 24,
  defaultTop = 190,
  barText,
  tint = true,
  children,
}: FloatingWindowProps) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<Saved | null>(null);

  const fresh = useCallback(
    (): Saved => ({ x: window.innerWidth - defaultW - defaultRight, y: defaultTop, w: defaultW, min: false }),
    [defaultW, defaultRight, defaultTop],
  );

  const save = useCallback(
    (next: Saved) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* private mode: it is just not remembered */
      }
    },
    [storageKey],
  );

  const fit = useCallback((s: Saved): Saved => {
    // Never wider than the screen: on a phone the first width would run off its edge.
    const open = Math.min(s.w, window.innerWidth - 2 * MARGIN);
    const h = box.current?.offsetHeight ?? (s.min ? 48 : 480);
    return { ...s, w: open, ...clamp(s.x, s.y, s.min ? BAR_W : open, h) };
  }, []);

  // Alt + letter from anywhere opens or closes it.
  useEffect(() => {
    if (!onToggle || !shortcut) return;
    const onKey = (event: KeyboardEvent) => {
      const letter = shortcut.toLowerCase();
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === `Key${letter.toUpperCase()}` || event.key?.toLowerCase() === letter)) {
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onToggle, shortcut]);

  // Place it on open: where it was left, else the first place.
  useEffect(() => {
    if (!open) return;
    let start = fresh();
    try {
      const s = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Saved | null;
      if (s && [s.x, s.y, s.w].every(Number.isFinite)) start = { ...s, w: Math.min(Math.max(s.w, minW), maxW) };
    } catch {
      /* a bad saved value just means the first place */
    }
    void Promise.resolve().then(() => setState(fit(start)));
    const onResize = () => setState((s) => (s ? fit(s) : s));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, fit, fresh, storageKey, minW, maxW]);

  // After a size or collapse change the height changes: keep it on screen.
  useEffect(() => {
    if (!state) return;
    const id = requestAnimationFrame(() => {
      setState((s) => {
        if (!s) return s;
        const next = fit(s);
        return next.x === s.x && next.y === s.y ? s : next;
      });
    });
    return () => cancelAnimationFrame(id);
  }, [state, fit]);

  /** A pointer drag on window listeners, so it keeps going when the pointer outruns the handle. */
  const track = useCallback(
    (event: React.PointerEvent, step: (dx: number, dy: number, from: Saved) => Saved) => {
      if (event.button !== 0 || !state) return;
      event.preventDefault();
      event.stopPropagation();
      const from = state;
      const x0 = event.clientX;
      const y0 = event.clientY;
      let last = from;
      const move = (e: PointerEvent) => {
        last = step(e.clientX - x0, e.clientY - y0, from);
        setState(last);
      };
      const up = (e: PointerEvent) => {
        move(e);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        save(last);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [state, save],
  );

  const onMoveStart = (event: React.PointerEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const h = box.current?.offsetHeight ?? 480;
    track(event, (dx, dy, from) => ({ ...from, ...clamp(from.x + dx, from.y + dy, from.min ? BAR_W : from.w, h) }));
  };

  const onResizeStart = (event: React.PointerEvent) =>
    track(event, (dx, _dy, from) => {
      const room = window.innerWidth - from.x - MARGIN;
      return { ...from, w: Math.round(Math.min(Math.max(minW, from.w + dx), maxW, Math.max(minW, room))) };
    });

  const update = (patch: Partial<Saved>) =>
    setState((s) => {
      if (!s) return s;
      const next = { ...s, ...patch };
      save(next);
      return next;
    });

  const reset = () => {
    const next = fresh();
    save(next);
    setState(fit(next));
  };

  if (!open) return null;
  const min = state?.min ?? false;
  const bodyW = state?.w ?? defaultW;
  const width = min ? BAR_W : bodyW;
  const iconBtn = `grid size-7 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-[#f6871f] ${tint ? "hover:bg-white/60" : "hover:bg-[#eef2f8]"}`;
  const hotkey = shortcut ? ` (Alt+${shortcut.toUpperCase()})` : "";

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={title}
      className={`fixed z-[60] overflow-hidden rounded-2xl shadow-[0_24px_60px_-20px_rgba(28,71,168,.6)] ring-1 ${tint ? "bg-[#dfeaff]/85 text-[#0b1530] ring-[#2f7bff]/30 backdrop-blur-xl backdrop-saturate-150" : "bg-white text-[#0b1530] ring-[#d6deea]"}`}
      style={{ width, left: state?.x ?? -9999, top: state?.y ?? -9999, visibility: state ? "visible" : "hidden" }}
    >
      <div
        onPointerDown={onMoveStart}
        onDoubleClick={(e) => !(e.target as HTMLElement).closest("button") && update({ min: !min })}
        className={`flex cursor-grab touch-none select-none items-center gap-1.5 px-2.5 py-1.5 active:cursor-grabbing ${tint ? "text-[#26334f]" : "border-b border-[#e3eaf3] text-[#41506b]"}`}
        title="Drag to move · double-click to collapse"
      >
        <GripHorizontal aria-hidden className="size-4 shrink-0 opacity-70" />
        <span className={`min-w-0 flex-1 truncate ${min && barText ? "font-mono text-sm font-semibold" : "text-xs font-semibold"}`}>{min && barText ? barText : title}</span>
        {!min && tips && (
          <button type="button" title={tips} aria-label={`${title} tips: ${tips}`} className={iconBtn}>
            <HelpCircle aria-hidden className="size-4" />
          </button>
        )}
        {!min && (
          <button type="button" onClick={reset} title="Reset size and place" aria-label={`Reset the ${title.toLowerCase()}'s size and place`} className={iconBtn}>
            <RotateCcw aria-hidden className="size-4" />
          </button>
        )}
        <button type="button" onClick={() => update({ min: !min })} aria-expanded={!min} aria-label={min ? `Expand ${title.toLowerCase()}` : `Collapse ${title.toLowerCase()}`} title={min ? "Expand" : "Collapse"} className={iconBtn}>
          {min ? <ChevronUp aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
        </button>
        <button type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} title={`Close${hotkey}`} className={iconBtn}>
          <X aria-hidden className="size-4" />
        </button>
      </div>

      {/* Kept mounted while collapsed, so whatever is inside survives. */}
      <div hidden={min} className="relative">
        {children(bodyW)}
        <div
          onPointerDown={onResizeStart}
          title="Drag to resize"
          aria-hidden
          className={`absolute bottom-0 right-0 grid size-7 cursor-nwse-resize touch-none place-items-center rounded-tl-lg ${tint ? "bg-white/40 text-[#41506b] hover:bg-white/80" : "bg-[#eef2f8] text-[#5d6b85] hover:bg-[#dfe7f2]"}`}
        >
          <MoveDiagonal2 className="size-4" />
        </div>
      </div>
    </div>
  );
}
