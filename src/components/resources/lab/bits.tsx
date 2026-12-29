"use client";

import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";

import "../glass.css";

/** Shared pieces of the maths lab. */
export const INK = "#0b1530";
export const COLOURS = ["#1c47a8", "#c2410c", "#0f7a6e", "#7a3fb8", "#b42318", "#5d6b85"];
export const chip = (on: boolean) => `rounded-lg px-2.5 py-1.5 text-sm font-semibold ${on ? "rs-glass-on" : "border border-[#d5deeb] bg-white text-[#41506b] hover:bg-[#f0f4fa]"}`;
/** The picture above what goes with it, or beside it. BESIDE is what the second column and the gaps take. */
export const BESIDE = 376;
export function Board({ beside, picture, children }: { beside?: boolean; picture: ReactNode; children: ReactNode }) {
  return (
    <div className={beside ? "grid grid-cols-[minmax(0,1fr)_20.5rem] items-start gap-4 p-4" : "flex flex-col gap-2 p-2.5"}>
      <div className="flex min-w-0 flex-col gap-2">{picture}</div>
      <div className="flex min-w-0 flex-col gap-2.5">{children}</div>
    </div>
  );
}
export const say = (n: number, dp = 2) => {
  if (!Number.isFinite(n)) return "none";
  const r = Math.round(n * 10 ** dp) / 10 ** dp;
  return String(r === 0 ? 0 : r).replace("-", "−");
};

export function Slider({ label, value, min, max, step, onChange, show }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; show?: string }) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-sm text-[#0b1530]">
      <span className="shrink-0 font-semibold">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="min-w-16 flex-1 accent-[#1c47a8]" />
      <span className="w-14 shrink-0 text-right font-mono text-sm font-bold">{show ?? say(value)}</span>
    </label>
  );
}

/** The real width of a box, so a picture in it keeps its words at reading size on a phone. */
export function useWidth(first: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(first);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(([e]) => e.contentRect.width > 0 && setWidth(Math.round(e.contentRect.width)));
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, []);
  return [ref, width] as const;
}

/** One slider for each letter the student typed; each starts at 1 and may go from −10 to 10. */
export function useLetters(start: Record<string, number> = {}) {
  const [values, setValues] = useState<Record<string, number>>(start);
  const of = (letters: string[]) => ({ ...Object.fromEntries(letters.map((l) => [l, 1])), ...values });
  const sliders = (letters: string[]) =>
    letters.length > 0 && (
      <div className="grid gap-x-4 gap-y-1 rounded-lg bg-[#f8fafd] px-3 py-2 sm:grid-cols-2">
        {letters.map((l) => (
          <Slider key={l} label={l} value={values[l] ?? 1} min={-10} max={10} step={0.1} onChange={(v) => setValues((o) => ({ ...o, [l]: v }))} />
        ))}
      </div>
    );
  return { of, sliders };
}

/** Drag with a finger, a pen or a mouse. `onMove` gets the pointer in the drawing's own units and the step since the last one. */
export function useDrag(width: number, onMove: (at: [number, number], by: [number, number]) => void) {
  const last = useRef<[number, number] | null>(null);
  const place = (e: PointerEvent<SVGSVGElement>): [number, number] => {
    const box = e.currentTarget.getBoundingClientRect();
    const k = box.width ? width / box.width : 1;
    return [(e.clientX - box.left) * k, (e.clientY - box.top) * k];
  };
  return {
    onPointerDown: (e: PointerEvent<SVGSVGElement>) => {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      last.current = place(e);
      onMove(last.current, [0, 0]);
    },
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => {
      if (!last.current) return;
      const at = place(e);
      onMove(at, [at[0] - last.current[0], at[1] - last.current[1]]);
      last.current = at;
    },
    onPointerUp: () => {
      last.current = null;
    },
    onPointerCancel: () => {
      last.current = null;
    },
  };
}

/** The arrow keys as steps, for someone who does not drag. */
export const arrows = (step: (across: number, up: number) => void) => (e: KeyboardEvent) => {
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (!move) return;
  e.preventDefault();
  step(move[0], move[1]);
};

export function Arrow({ from, to, colour, width = 2.5, dashed }: { from: [number, number]; to: [number, number]; colour: string; width?: number; dashed?: boolean }) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const l = Math.hypot(dx, dy);
  if (l < 1) return null;
  const [u, v] = [dx / l, dy / l];
  const h = Math.min(11, l / 2);
  const back: [number, number] = [to[0] - u * h, to[1] - v * h];
  return (
    <g>
      <line x1={from[0]} y1={from[1]} x2={back[0]} y2={back[1]} stroke={colour} strokeWidth={width} strokeDasharray={dashed ? "5 4" : undefined} />
      <polygon points={`${to.join()} ${back[0] - v * h * 0.45},${back[1] + u * h * 0.45} ${back[0] + v * h * 0.45},${back[1] - u * h * 0.45}`} fill={colour} />
    </g>
  );
}

export function Label({ at, children, colour = INK, anchor = "middle" }: { at: [number, number]; children: ReactNode; colour?: string; anchor?: "start" | "middle" | "end" }) {
  return (
    <text x={at[0]} y={at[1]} fill={colour} textAnchor={anchor} fontSize={13} fontWeight={700} stroke="#fff" strokeWidth={4} paintOrder="stroke" style={{ userSelect: "none" }}>
      {children}
    </text>
  );
}
