"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Plus, Sparkles, Trash2 } from "lucide-react";

import { slidable, spell } from "@/lib/resources/letters";
import { normaliseMaths } from "@/lib/resources/marking";
import { withParams } from "@/lib/resources/room-graph";
import { compile, CURVE_COLOURS, MathsSyntaxError } from "@/lib/studio/maths";

import { FloatingWindow } from "./FloatingWindow";
import { useLetters } from "./lab/bits";
import { MathKeys } from "./MathKeys";

/** The light tokens MathKeys draws with: the graph window is always white, whatever the page theme. */
const LIGHT = {
  "--ac-surface": "#ffffff",
  "--ac-surface-2": "#f0f4f9",
  "--ac-line": "#d6deea",
  "--ac-ink": "#0b1530",
  "--ac-ink-2": "#41506b",
  "--ac-ink-3": "#5d6b85",
  "--ac-navy-500": "#1c47a8",
  "--ac-navy-50": "#edf2fb",
  "--ac-warn": "#b25a05",
} as CSSProperties;

const SAYS_Y = /^\s*(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\))\s*=/i;

/**
 * A graphing calculator in a floating window: up to five functions of x,
 * drag to pan, scroll or pinch to zoom, the coordinates under the pointer, and
 * the key points a GDC would find (where each curve crosses the x-axis and
 * where two curves meet), worked out numerically in the visible window.
 *
 * Expressions go through the Studio's parser (src/lib/studio/maths.ts): a
 * tree walker with an allow-list of functions, never eval. JSXGraph is MIT
 * and already in the app for the Studio's maths board.
 */

type Board = {
  create: (type: string, parents: unknown[], attrs?: unknown) => unknown;
  removeObject: (object: unknown) => void;
  resizeContainer: (w: number, h: number) => void;
  setBoundingBox: (box: [number, number, number, number], keepAspect?: boolean) => void;
  getBoundingBox: () => [number, number, number, number];
  getUsrCoordsOfMouse: (event: Event) => [number, number];
  on: (event: string, handler: (event: Event) => void) => void;
  suspendUpdate: () => void;
  unsuspendUpdate: () => void;
};
type Jxg = { JSXGraph: { initBoard: (el: HTMLElement, opts: unknown) => Board; freeBoard: (b: Board) => void } };

type Row = { id: number; text: string };
type Fn = (x: number) => number;

const START: [number, number, number, number] = [-10, 10, 10, -10];
const MAX = CURVE_COLOURS.length;

/** "y = x² − 3", "f(x)=2x+1" or just "2x+1": the right-hand side, each letter its own quantity. */
const bodyOf = (text: string) => spell(normaliseMaths(text).replace(/^\s*(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\))\s*=\s*/i, "").trim());

/** The function of x, with the sliders' values in place of the other letters. */
function read(text: string, values: Record<string, number>): { fn: Fn } | { error: string } | null {
  const body = withParams(bodyOf(text), values);
  if (!body) return null;
  try {
    const fn = compile(body);
    return { fn };
  } catch (e) {
    return { error: e instanceof MathsSyntaxError ? e.message : "We cannot read this yet." };
  }
}

/** Where f crosses zero between a and b, by sign changes then bisection. Gaps (NaN) and jumps are skipped. */
function zeros(f: Fn, a: number, b: number, steps = 600): number[] {
  const out: number[] = [];
  const dx = (b - a) / steps;
  let x0 = a;
  let y0 = f(x0);
  for (let i = 1; i <= steps; i++) {
    const x1 = a + i * dx;
    const y1 = f(x1);
    if (Number.isFinite(y0) && Number.isFinite(y1)) {
      if (y0 === 0) out.push(x0);
      else if (y0 * y1 < 0) {
        let lo = x0;
        let hi = x1;
        let flo = y0;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          const fm = f(mid);
          if (!Number.isFinite(fm)) break;
          if (flo * fm <= 0) hi = mid;
          else {
            lo = mid;
            flo = fm;
          }
        }
        const root = (lo + hi) / 2;
        // A sign change across a pole (tan x, 1/x) is not a root: the value there is not small.
        if (Math.abs(f(root)) < 1e-6 * Math.max(1, Math.abs(y0), Math.abs(y1))) out.push(root);
      }
    }
    x0 = x1;
    y0 = y1;
  }
  return out.filter((x, i) => i === 0 || Math.abs(x - out[i - 1]) > dx / 2);
}

const fmt = (v: number) => {
  if (!Number.isFinite(v)) return "—";
  const r = Math.abs(v) < 1e-9 ? 0 : v;
  return String(Number(r.toPrecision(4)));
};

export function GraphTool({ open, onClose, onToggle }: { open: boolean; onClose: () => void; onToggle?: () => void }) {
  const [rows, setRows] = useState<Row[]>([
    { id: 1, text: "x^2 - 3" },
    { id: 2, text: "" },
  ]);
  const [keyPoints, setKeyPoints] = useState(true);
  const [pointer, setPointer] = useState<[number, number] | null>(null);
  const [view, setView] = useState(0); // bumps when the visible window moves, to refresh key points
  const holder = useRef<HTMLDivElement | null>(null);
  const board = useRef<Board | null>(null);
  const [ready, setReady] = useState(false);
  const drawn = useRef<unknown[]>([]);
  const width = useRef(320);
  // The row being typed in: its maths keys and "Reads as" show under it.
  const [active, setActive] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);

  // "ax² + b": every letter but x (and y, which is the answer) gets a slider.
  const { of, sliders } = useLetters();
  const letters = useMemo(() => [...new Set(rows.flatMap((r) => slidable(bodyOf(r.text), "xy")))].sort(), [rows]);
  const key = JSON.stringify(of(letters));
  const parsed = useMemo(() => {
    const values = JSON.parse(key) as Record<string, number>;
    return rows.map((r) => ({ ...r, res: read(r.text, values) }));
  }, [rows, key]);
  const fns = useMemo(
    () => parsed.flatMap((r, i) => (r.res && "fn" in r.res ? [{ fn: r.res.fn, colour: CURVE_COLOURS[i % MAX], n: i + 1 }] : [])),
    [parsed],
  );

  // The board: made when the window opens, freed when it closes.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let made: Board | null = null;
    let jxg: Jxg | null = null;
    void (async () => {
      jxg = (await import("jsxgraph")).default as unknown as Jxg;
      if (cancelled || !holder.current) return;
      made = jxg.JSXGraph.initBoard(holder.current, {
        boundingbox: START,
        axis: true,
        showCopyright: false,
        showNavigation: true,
        keepaspectratio: false,
        pan: { enabled: true, needTwoFingers: false },
        zoom: { wheel: true, pinch: true, needShift: false },
      });
      board.current = made;
      made.on("move", (e) => {
        const [x, y] = made!.getUsrCoordsOfMouse(e);
        setPointer([x, y]);
      });
      made.on("boundingbox", () => setView((v) => v + 1));
      setReady(true);
    })();
    return () => {
      cancelled = true;
      if (made && jxg) jxg.JSXGraph.freeBoard(made);
      board.current = null;
      drawn.current = [];
      setReady(false);
    };
  }, [open]);

  // Curves and key points, redrawn when the functions or the window change.
  useEffect(() => {
    const b = board.current;
    if (!ready || !b) return;
    b.suspendUpdate();
    for (const o of drawn.current) b.removeObject(o);
    drawn.current = [];
    for (const { fn, colour } of fns) {
      drawn.current.push(b.create("functiongraph", [fn], { strokeColor: colour, strokeWidth: 2.5, highlight: false }));
    }
    if (keyPoints) {
      const [x1, , x2] = b.getBoundingBox();
      const pts: { x: number; y: number; colour: string }[] = [];
      for (const { fn, colour } of fns) for (const x of zeros(fn, x1, x2)) pts.push({ x, y: 0, colour });
      for (let i = 0; i < fns.length; i++)
        for (let j = i + 1; j < fns.length; j++) {
          const d: Fn = (x) => fns[i].fn(x) - fns[j].fn(x);
          for (const x of zeros(d, x1, x2)) pts.push({ x, y: fns[i].fn(x), colour: "#0b1530" });
        }
      for (const p of pts.slice(0, 24)) {
        drawn.current.push(
          b.create("point", [p.x, p.y], {
            name: `(${fmt(p.x)}, ${fmt(p.y)})`,
            size: 3,
            fixed: true,
            strokeColor: p.colour,
            fillColor: "#ffffff",
            label: { fontSize: 11, offset: [6, 8], strokeColor: "#41506b" },
          }),
        );
      }
    }
    b.unsuspendUpdate();
  }, [fns, keyPoints, ready, view]);

  const sizeBoard = useCallback((w: number) => {
    if (w === width.current) return;
    width.current = w;
    board.current?.resizeContainer(w, Math.round(w * 0.78));
  }, []);

  const setText = (id: number, text: string) => setRows((r) => r.map((x) => (x.id === id ? { ...x, text } : x)));

  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_graph_v1"
      title="Graph"
      shortcut="g"
      tint={false}
      tips="Type a function of x, like x^2 - 3, 2sin(x) or y = (x+1)/(x-2). Any other letter, as in ax^2 + b, gets a slider. Drag the graph to move it; scroll or pinch to zoom. Key points marks where curves cross the x-axis and where two curves meet. Alt+G opens or closes the graph."
      defaultW={340}
      minW={280}
      maxW={720}
      defaultRight={300}
      barText={fns.length ? `Graph · ${fns.length} curve${fns.length > 1 ? "s" : ""}` : undefined}
    >
      {(w) => (
          <div className="flex flex-col">
            <OnWidth w={w} onWidth={sizeBoard} />
            <div className="flex flex-col gap-1.5 p-2.5">
              {parsed.map((r, i) => (
                <div key={r.id}>
                  <label className="flex items-center gap-2 rounded-lg border border-[#d6deea] bg-white px-2 focus-within:border-[#1c47a8]">
                    <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: CURVE_COLOURS[i % MAX] }} />
                    <span className="font-mono text-xs font-bold text-[#5d6b85]">y{"₁₂₃₄₅"[i]} =</span>
                    <input
                      value={r.text}
                      onChange={(e) => setText(r.id, e.target.value)}
                      onFocus={(e) => {
                        field.current = e.currentTarget;
                        setActive(r.id);
                        setTyping(true);
                      }}
                      onBlur={() => setTyping(false)}
                      placeholder="e.g. 2x + 1"
                      aria-label={`Function ${i + 1}`}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-8 min-w-0 flex-1 bg-transparent font-mono text-sm outline-none"
                    />
                    {rows.length > 1 && (
                      <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} aria-label={`Remove function ${i + 1}`} className="grid size-6 place-items-center rounded text-[#7a88a3] hover:bg-[#eef2f8] hover:text-[#b42318]">
                        <Trash2 aria-hidden className="size-3.5" />
                      </button>
                    )}
                  </label>
                  {active === r.id ? (
                    <div className="px-0.5" style={LIGHT}>
                      <MathKeys
                        field={field}
                        value={r.text}
                        onChange={(v) => setText(r.id, v)}
                        open={typing}
                        set="graph"
                        prefix={SAYS_Y.test(r.text) ? "" : `y_{${i + 1}} =`}
                      />
                    </div>
                  ) : (
                    r.res && "error" in r.res && <p className="mt-0.5 px-1 text-[11px] font-semibold text-[#b25a05]">{r.res.error}</p>
                  )}
                </div>
              ))}
              {sliders(letters)}
              <div className="flex items-center gap-2">
                {rows.length < MAX && (
                  <button type="button" onClick={() => setRows((rs) => [...rs, { id: Date.now(), text: "" }])} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-bold text-[#1c47a8] hover:bg-[#eef2f8]">
                    <Plus aria-hidden className="size-3.5" /> Add function
                  </button>
                )}
                <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[#41506b]">
                  <input type="checkbox" checked={keyPoints} onChange={(e) => setKeyPoints(e.target.checked)} className="size-3.5 accent-[#1c47a8]" />
                  <Sparkles aria-hidden className="size-3.5 text-[#dd7006]" /> Key points
                </label>
                <button type="button" onClick={() => board.current?.setBoundingBox(START)} className="rounded-md px-1.5 py-1 text-xs font-bold text-[#1c47a8] hover:bg-[#eef2f8]">
                  Reset view
                </button>
              </div>
            </div>
            <div ref={holder} className="jxgbox border-t border-[#e3eaf3]" style={{ width: w, height: Math.round(w * 0.78) }} />
            <p className="flex min-h-7 flex-wrap items-center gap-x-3 px-2.5 py-1 pr-8 font-mono text-[11px] text-[#41506b]">
              {pointer ? (
                <>
                  <span>
                    x {fmt(pointer[0])}, y {fmt(pointer[1])}
                  </span>
                  {fns.map(({ fn, colour, n }) => (
                    <span key={n} style={{ color: colour }}>
                      y{"₁₂₃₄₅"[n - 1]}({fmt(pointer[0])}) = {fmt(fn(pointer[0]))}
                    </span>
                  ))}
                </>
              ) : (
                <span className="text-[#7a88a3]">Move over the graph to read values</span>
              )}
            </p>
          </div>
      )}
    </FloatingWindow>
  );
}

/** Tells the board the window's width after each resize (a render cannot resize a JSXGraph board). */
function OnWidth({ w, onWidth }: { w: number; onWidth: (w: number) => void }) {
  useEffect(() => onWidth(w), [w, onWidth]);
  return null;
}
