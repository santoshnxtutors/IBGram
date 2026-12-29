"use client";

import { Plus, RotateCw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { add, behind, type Eye, facts, lineInBox, look, meets, minus, planeInBox, readThing, surfaceInBox, type Thing, times, type V3, type ViewName, VIEWS } from "@/lib/resources/space";

import { Arrow, arrows, Board, chip, COLOURS, INK, Label, say, useDrag, useLetters } from "./bits";

const MAX = 6;
const STARTS: [string, string[]][] = [
  ["Line and plane", ["(1, 0, 2) + t(1, 2, -1)", "x + y + 2z = 4"]],
  ["Skew lines", ["(0, 0, -2) + t(1, 1, 0)", "(0, 1, 2) + s(1, -1, 0)"]],
  ["Two planes", ["x + y + z = 2", "2x - y + z = 1"]],
  ["Three planes", ["x + y + z = 3", "x - y = 0", "z = 1"]],
  ["Vector product", ["a = [2, 0, 1]", "b = [1, 2, 0]", "c = [-2, 1, 4]"]],
  ["Bowl", ["z = a(x^2 + y^2)/4 - 3"]],
  ["Saddle", ["z = (x^2 - y^2)/5"]],
  ["Waves", ["z = 2sin(x)cos(y)"]],
];
const KIND: Record<Thing["kind"], string> = { point: "a point", vector: "a vector", line: "a line", plane: "a plane", surface: "a surface" };

const spot = (p: V3) => `(${p.map((v) => say(v)).join(", ")})`;

/** From low to high: deep blue, teal, warm orange. */
const heat = (h: number) => {
  const stops = [[28, 71, 168], [15, 160, 148], [246, 178, 107]];
  const k = Math.min(1.999, Math.max(0, h * 2));
  const [a, b] = [stops[Math.floor(k)], stops[Math.floor(k) + 1]];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * (k % 1))).join(",")})`;
};

const CUTS = 40;
const mean = (ps: V3[]) => times(1 / ps.length, ps.reduce(add));
const AXES: [V3, string][] = [[[1, 0, 0], "x"], [[0, 1, 0], "y"], [[0, 0, 1], "z"]];

function Picture({ things, eye, s, w, h, marks }: { things: { n: number; thing: Thing }[]; eye: Eye; s: number; w: number; h: number; marks: boolean }) {
  const see = look(eye);
  const k = Math.min(w, h * 1.15) / (s * 3.5);
  const at = (p: V3): [number, number] => {
    const [x, y] = see(p);
    return [w / 2 + x * k, h / 2 - y * k];
  };
  const pts = (ps: V3[]) => ps.map((p) => at(p).map((v) => v.toFixed(1)).join()).join(" ");
  // The heavy part does not depend on where the viewer stands.
  const pieces = useMemo(() => things.map(({ thing: t }) => (t.kind === "surface" ? surfaceInBox(t.f, s).map((ps) => ({ ps, mid: mean(ps), colour: heat((mean(ps)[2] + s) / (2 * s)) })) : t.kind === "plane" ? [{ ps: planeInBox(t.n, t.d, s), mid: [0, 0, 0] as V3, colour: "" }] : [])), [things, s]);
  const met = useMemo(() => (marks ? meets(things.map((t) => t.thing)) : null), [things, marks]);
  const planes = things.flatMap(({ thing: t }) => (t.kind === "plane" ? [t] : []));
  const toViewer = AXES.map(([a]) => see(a)[2]) as V3;
  const ticks = Array.from({ length: s * 2 + 1 }, (_, i) => i - s);
  // Everything solid goes in one list, painted from the far side to the near side.
  const list: { near: number; el: ReactNode }[] = [];
  things.forEach(({ n, thing }, i) => {
    if (thing.kind !== "surface") return;
    pieces[i].forEach(({ ps, mid, colour }, m) => list.push({ near: see(mid)[2], el: <polygon key={`f${n}-${m}`} points={pts(ps)} fill={colour} stroke={colour} strokeWidth={0.6} fillOpacity={0.9} /> }));
  });
  /** A straight line in short pieces; the part behind a plane shows as dashes. */
  const straight = (key: string, from: V3, to: V3, colour: string, width: number) => {
    const step = times(1 / CUTS, minus(to, from));
    for (let i = 0; i < CUTS; i++) {
      const p = add(from, times(i, step));
      const mid = add(p, times(0.5, step));
      if (behind(mid, planes, toViewer, s) && i % 2) continue;
      const [a, b] = [at(p), at(add(p, times(1.04, step)))];
      list.push({ near: see(mid)[2] + 0.02, el: <line key={`${key}-${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colour} strokeWidth={width} /> });
    }
  };
  AXES.forEach(([a, name]) => straight(name, times(-s, a), times(s * 1.05, a), "#5d6b85", 1.4));
  things.forEach(({ n, thing: t }) => {
    const ends = t.kind === "line" && lineInBox(t.at, t.by, s);
    if (ends) straight(`l${n}`, ends[0], ends[1], COLOURS[(n - 1) % MAX], 3);
  });
  met?.lines.forEach(({ at: p, by }, i) => {
    const ends = lineInBox(p, by, s);
    if (ends) straight(`m${i}`, ends[0], ends[1], INK, 3.5);
  });
  list.sort((a, b) => a.near - b.near);
  const sheets = things.map(({ n, thing }, i) => thing.kind === "plane" && pieces[i][0].ps.length > 2 && <polygon key={n} points={pts(pieces[i][0].ps)} fill={COLOURS[(n - 1) % MAX]} fillOpacity={0.18} stroke={COLOURS[(n - 1) % MAX]} strokeWidth={1.5} />);
  const curved = things.some((t) => t.thing.kind === "surface");
  const inside = (p: V3) => p.every((v) => Math.abs(v) <= s + 1e-6);
  return (
    <>
      <g stroke="#e3eaf3">
        {ticks.map((t) => (
          <g key={t}>
            <polyline points={pts([[t, -s, 0], [t, s, 0]])} />
            <polyline points={pts([[-s, t, 0], [s, t, 0]])} />
          </g>
        ))}
      </g>
      {!curved && sheets}
      {list.map((x) => x.el)}
      {curved && sheets}
      {AXES.map(([a, name]) => {
        // An axis pointing straight at the viewer has no arrow to draw.
        if (Math.hypot(see(a)[0], see(a)[1]) < 0.25) return null;
        const end = at(times(s * 1.24, a));
        return (
          <g key={name}>
            <Arrow from={at(times(s * 1.04, a))} to={at(times(s * 1.14, a))} colour="#5d6b85" width={1.4} />
            <Label at={[end[0], end[1] + 4]} colour="#41506b">{name}</Label>
          </g>
        );
      })}
      {things.map(({ n, thing: t }) => {
        const c = COLOURS[(n - 1) % MAX];
        if (t.kind === "vector") {
          const tip = add(t.from, t.by);
          return (
            <g key={n}>
              <Arrow from={at(t.from)} to={at(tip)} colour={c} width={3} />
              <Label at={[at(tip)[0] + 10, at(tip)[1] - 8]} colour={c}>{t.name || n}</Label>
            </g>
          );
        }
        if (t.kind !== "point") return null;
        const [x, y] = at(t.at);
        const [fx, fy] = at([t.at[0], t.at[1], 0]);
        return (
          <g key={n}>
            {/* A point alone could be anywhere along the line of sight: its drop to the floor fixes it. */}
            <line x1={x} y1={y} x2={fx} y2={fy} stroke={c} strokeDasharray="3 4" />
            <circle cx={x} cy={y} r={5} fill={c} stroke="#fff" strokeWidth={1.5} />
            <Label at={[x + 10, y - 8]} colour={c} anchor="start">{t.name || spot(t.at)}</Label>
          </g>
        );
      })}
      {met?.gaps.map(([p, q], i) => inside(p) && inside(q) && <line key={i} x1={at(p)[0]} y1={at(p)[1]} x2={at(q)[0]} y2={at(q)[1]} stroke={INK} strokeWidth={2.5} strokeDasharray="6 4" />)}
      {met?.points.map((p, i) => inside(p) && (
        <g key={i}>
          <circle cx={at(p)[0]} cy={at(p)[1]} r={6} fill="#fff" stroke={INK} strokeWidth={3} />
          <Label at={[at(p)[0] + 11, at(p)[1] - 9]} anchor="start">{spot(p)}</Label>
        </g>
      ))}
    </>
  );
}

/** Three-dimensional space: type into it, turn it all the way round, look from any side. */
export function Space({ width, rows: first = STARTS[0][1], view = "3D", values: fixed, bare, beside }: { width: number; rows?: string[]; view?: ViewName; values?: Record<string, number>; bare?: boolean; beside?: boolean }) {
  const [rows, setRows] = useState(first.map((text, id) => ({ id, text })));
  const [eye, setEye] = useState<Eye>(VIEWS[view]);
  const [s, setS] = useState(5);
  const [spin, setSpin] = useState(false);
  const [tell, setTell] = useState(false);
  const { of, sliders } = useLetters(fixed);
  const letters = useMemo(() => [...new Set(rows.flatMap((r) => readThing(r.text, {})?.letters ?? []))].sort(), [rows]);
  const key = JSON.stringify(of(letters));
  const read = useMemo(() => {
    const values = JSON.parse(key) as Record<string, number>;
    return rows.map((r) => ({ ...r, res: readThing(r.text, values) }));
  }, [rows, key]);
  const things = useMemo(() => read.flatMap((r, i) => (r.res && "thing" in r.res ? [{ n: i + 1, thing: r.res.thing }] : [])), [read]);
  const turn = (a: number, b: number) => setEye((e) => ({ turn: (e.turn + a) % 360, lift: Math.max(-90, Math.min(90, e.lift + b)) }));
  const drag = useDrag(width, (_, [dx, dy]) => {
    if (!dx && !dy) return;
    setSpin(false);
    turn(-dx * 0.6, dy * 0.6);
  });
  useEffect(() => {
    if (!spin) return;
    const id = window.setInterval(() => setEye((e) => ({ ...e, turn: (e.turn + 1.5) % 360 })), 50);
    return () => window.clearInterval(id);
  }, [spin]);
  const h = Math.round(Math.min(width * 0.78, 520));
  const said = tell ? facts(things) : [];
  const now = (Object.keys(VIEWS) as ViewName[]).find((v) => VIEWS[v].turn === eye.turn && VIEWS[v].lift === eye.lift);
  return (
    <Board
      beside={beside}
      picture={
        <>
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(VIEWS) as ViewName[]).map((v) => (
          <button key={v} type="button" aria-pressed={now === v} className={chip(now === v)} onClick={() => (setSpin(false), setEye(VIEWS[v]))}>
            {v}
          </button>
        ))}
        <button type="button" aria-pressed={spin} className={`${chip(spin)} inline-flex items-center gap-1.5`} onClick={() => setSpin(!spin)}>
          <RotateCw aria-hidden className="size-3.5" /> 360°
        </button>
        <span className="ml-auto flex items-center gap-1 text-sm text-[#41506b]">
          <button type="button" aria-label="Zoom in" className={chip(false)} disabled={s <= 3} onClick={() => setS(s - 1)}>+</button>
          <button type="button" aria-label="Zoom out" className={chip(false)} disabled={s >= 12} onClick={() => setS(s + 1)}>−</button>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${h}`}
        className={`w-full cursor-grab select-none ${bare ? "touch-pan-y" : "touch-none"} rounded-xl border border-[#e3eaf3] bg-white outline-none focus-visible:ring-2 focus-visible:ring-[#1c47a8] active:cursor-grabbing`}
        role="img"
        tabIndex={0}
        aria-label={`Three-dimensional picture with ${things.map(({ n, thing }) => `${n}: ${KIND[thing.kind]}, ${rows[n - 1].text}`).join("; ") || "nothing in it yet"}. Drag it or use the arrow keys to turn it.`}
        onKeyDown={arrows((x, y) => turn(-x * 6, y * 6))}
        {...drag}
      >
        <Picture things={things} eye={eye} s={s} w={width} h={h} marks={tell} />
      </svg>
        </>
      }
    >
      <button type="button" aria-expanded={tell} onClick={() => setTell(!tell)} className="self-start py-0.5 text-sm font-bold text-[#1c47a8] hover:underline">
        {tell ? "Hide how they meet" : "Show how they meet"}
      </button>
      {tell && (
        <ul className="rounded-lg bg-[#eef8f6] px-3 py-2 text-sm text-[#0b1530]" aria-live="polite">
          {said.length ? said.map((f) => <li key={f}>{f}</li>) : <li>Type two or more points, vectors, lines or planes to compare them.</li>}
        </ul>
      )}
      {sliders(letters)}
      <ul className="flex flex-col gap-1.5">
        {read.map((r, i) => (
          <li key={r.id}>
            <label className="flex items-center gap-2 rounded-lg border border-[#d6deea] bg-white px-2 focus-within:border-[#1c47a8]">
              <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold text-white" style={{ background: COLOURS[i % MAX] }}>{i + 1}</span>
              <input
                value={r.text}
                onChange={(e) => setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, text: e.target.value } : x)))}
                placeholder="2x + y - z = 4"
                aria-label={`Row ${i + 1}: a point, vector, line, plane or surface`}
                spellCheck={false}
                autoComplete="off"
                className="h-9 min-w-0 flex-1 bg-transparent font-mono text-sm outline-none"
              />
              {rows.length > 1 && (
                <button type="button" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} className="grid size-7 place-items-center rounded text-[#7a88a3] hover:bg-[#eef2f8] hover:text-[#b42318]">
                  <Trash2 aria-hidden className="size-4" />
                </button>
              )}
            </label>
            {r.res && "error" in r.res && <p className="mt-0.5 px-1 text-sm font-semibold text-[#b25a05]">{r.res.error}</p>}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        {rows.length < MAX && (
          <button type="button" onClick={() => setRows((rs) => [...rs, { id: Math.max(-1, ...rs.map((x) => x.id)) + 1, text: "" }])} className="inline-flex items-center gap-1 py-1 font-bold text-[#1c47a8] hover:underline">
            <Plus aria-hidden className="size-4" /> Add your own
          </button>
        )}
      </div>
      {!bare && (
        <div className="flex flex-wrap gap-1.5 border-t border-[#e3eaf3] pt-2">
          <span className="self-center text-sm font-semibold text-[#41506b]">Start from:</span>
          {STARTS.map(([name, rs]) => (
            <button key={name} type="button" className={chip(false)} onClick={() => (setTell(false), setRows(rs.map((text, i) => ({ id: Date.now() + i, text }))))}>
              {name}
            </button>
          ))}
        </div>
      )}
    </Board>
  );
}
