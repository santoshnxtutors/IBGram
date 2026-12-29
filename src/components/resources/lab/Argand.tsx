"use client";

import { useRef, useState } from "react";

import { arg, type C, cAdd, cMul, mod, powers, roots, sayC } from "@/lib/resources/argand";

import { Arrow, arrows, Board, chip, INK, Label, say, Slider, useDrag } from "./bits";

type Op = "add" | "multiply" | "powers" | "roots";
const NAMES: Record<Op, string> = { add: "Add", multiply: "Multiply", powers: "Powers", roots: "Roots" };
const [Z, W, R] = ["#1c47a8", "#c2410c", "#0f7a6e"];

/** Complex numbers as places and arrows: drag z and w, and watch what the operation does to them. */
export function Argand({ width, op: first = "multiply", beside }: { width: number; op?: Op; beside?: boolean }) {
  const [z, setZ] = useState<C>([2, 1]);
  const [w, setW] = useState<C>([1, 1.5]);
  const [n, setN] = useState(3);
  const [op, setOp] = useState<Op>(first);
  const [snap, setSnap] = useState(true);
  const held = useRef<"z" | "w">("z");
  const two = op === "add" || op === "multiply";
  const out = op === "add" ? [cAdd(z, w)] : op === "multiply" ? [cMul(z, w)] : op === "powers" ? powers(z, n) : roots(z, n);
  const h = Math.round(Math.min(width * 0.8, 500));
  const s = Math.min(24, Math.max(4, Math.ceil(Math.max(mod(z), two ? mod(w) : 0, ...(op === "powers" ? [mod(z) ** 2] : out.map(mod))) * 1.15)));
  const k = h / 2 / s;
  const at = ([a, b]: C): [number, number] => [width / 2 + a * k, h / 2 - b * k];
  const o = at([0, 0]);
  const put = (which: "z" | "w", c: C) => {
    const g = snap ? 2 : 20;
    const lim = (v: number) => Math.max(-5, Math.min(5, Math.round(v * g) / g));
    (which === "z" ? setZ : setW)([lim(c[0]), lim(c[1])]);
  };
  const drag = useDrag(width, ([x, y], [dx, dy]) => {
    const c: C = [(x - width / 2) / k, (h / 2 - y) / k];
    // The press chooses the nearer one; the drag then moves it.
    if (!dx && !dy) held.current = two && mod([c[0] - w[0], c[1] - w[1]]) < mod([c[0] - z[0], c[1] - z[1]]) ? "w" : "z";
    else put(held.current, c);
  });
  const gap = s > 12 ? 5 : s > 6 ? 2 : 1;
  const marks = Array.from({ length: 2 * Math.floor((s * width) / h / gap) + 1 }, (_, i) => (i - Math.floor((s * width) / h / gap)) * gap);
  const field = (name: "z" | "w", c: C, colour: string) => (
    <fieldset className="flex items-center gap-1.5 text-sm">
      <legend className="sr-only">{name}</legend>
      <span className="font-bold" style={{ color: colour }}>{name} =</span>
      {([0, 1] as const).map((i) => (
        <span key={i} className="flex items-center gap-1">
          {i === 1 && "+"}
          <input
            type="number"
            step={0.5}
            min={-5}
            max={5}
            value={c[i]}
            aria-label={`${name}: ${i ? "imaginary" : "real"} part`}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) (name === "z" ? setZ : setW)(i ? [c[0], Math.max(-5, Math.min(5, v))] : [Math.max(-5, Math.min(5, v)), c[1]]);
            }}
            className="h-9 w-16 rounded-lg border border-[#d6deea] px-2 font-mono"
          />
          {i === 1 && "i"}
        </span>
      ))}
    </fieldset>
  );
  const polar = (c: C) => `length ${say(mod(c))}, turn ${say(arg(c), 1)}°`;
  const rule =
    op === "add" ? "Adding: walk along z, then along w. The two orders make a parallelogram."
    : op === "multiply" ? `Multiplying: the lengths multiply (${say(mod(z))} × ${say(mod(w))} = ${say(mod(z) * mod(w))}) and the turns add (${say(arg(z), 1)}° + ${say(arg(w), 1)}° = ${say(arg(z) + arg(w), 1)}°).`
    : op === "powers" ? `Each power turns ${say(arg(z), 1)}° more and is ${say(mod(z))} times as long.`
    : `The ${n} roots all have length ${say(mod(z) ** (1 / n))}. They are ${say(360 / n, 1)}° apart, so they make a regular shape.`;
  return (
    <Board
      beside={beside}
      picture={
        <>
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(NAMES) as Op[]).map((x) => (
          <button key={x} type="button" aria-pressed={op === x} className={chip(op === x)} onClick={() => setOp(x)}>{NAMES[x]}</button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-sm text-[#41506b]">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} className="size-4 accent-[#1c47a8]" /> Snap to halves
        </label>
      </div>
      <svg
        viewBox={`0 0 ${width} ${h}`}
        role="img"
        tabIndex={0}
        aria-label={`Complex plane. z is ${sayC(z)}${two ? `, w is ${sayC(w)}` : ""}. ${NAMES[op]}: ${out.map(sayC).join(", ")}. Drag z${two ? " or w" : ""}, or move z with the arrow keys.`}
        className="w-full cursor-pointer touch-none select-none rounded-xl border border-[#e3eaf3] bg-white outline-none focus-visible:ring-2 focus-visible:ring-[#1c47a8]"
        onKeyDown={arrows((a, b) => put("z", [z[0] + a * 0.5, z[1] + b * 0.5]))}
        {...drag}
      >
        <g stroke="#e9eef6">
          {marks.map((m) => <line key={`x${m}`} x1={at([m, 0])[0]} x2={at([m, 0])[0]} y1={0} y2={h} />)}
          {marks.map((m) => <line key={`y${m}`} y1={at([0, m])[1]} y2={at([0, m])[1]} x1={0} x2={width} />)}
        </g>
        <line x1={0} x2={width} y1={o[1]} y2={o[1]} stroke="#9aa8bf" />
        <line x1={o[0]} x2={o[0]} y1={0} y2={h} stroke="#9aa8bf" />
        <Label at={[width - 16, o[1] - 8]} colour="#5d6b85">Re</Label>
        <Label at={[o[0] - 15, 15]} colour="#5d6b85">Im</Label>
        <Label at={[at([gap, 0])[0], o[1] + 17]} colour="#5d6b85">{gap}</Label>
        {op === "add" && (
          <>
            <Arrow from={at(z)} to={at(out[0])} colour={W} width={1.5} dashed />
            <Arrow from={at(w)} to={at(out[0])} colour={Z} width={1.5} dashed />
          </>
        )}
        {op === "powers" && <polyline points={out.map((c) => at(c).join()).join(" ")} fill="none" stroke={R} strokeDasharray="4 4" />}
        {op === "roots" && (
          <>
            <circle cx={o[0]} cy={o[1]} r={mod(out[0]) * k} fill="none" stroke="#cbd5e3" />
            <polygon points={out.map((c) => at(c).join()).join(" ")} fill={R} fillOpacity={0.12} stroke={R} />
          </>
        )}
        <Arrow from={o} to={at(z)} colour={Z} />
        {two && <Arrow from={o} to={at(w)} colour={W} />}
        {out.map((c, i) => (op === "powers" && i === 0 ? null : (
          <g key={i}>
            <Arrow from={o} to={at(c)} colour={R} width={two ? 3.5 : 2} />
            {!two && <circle cx={at(c)[0]} cy={at(c)[1]} r={4} fill={R} />}
            <Label at={[at(c)[0] + 12, at(c)[1] - 10]} colour={R}>{op === "add" ? "z + w" : op === "multiply" ? "zw" : op === "powers" ? `z${"⁰¹²³⁴⁵⁶⁷⁸"[i + 1]}` : i + 1}</Label>
          </g>
        )))}
        {([["z", z, Z], ...(two ? [["w", w, W]] : [])] as [string, C, string][]).map(([name, c, colour]) => (
          <g key={name}>
            <circle cx={at(c)[0]} cy={at(c)[1]} r={8} fill="#fff" stroke={colour} strokeWidth={3} />
            <Label at={[at(c)[0] - 14, at(c)[1] - 10]} colour={colour}>{name}</Label>
          </g>
        ))}
      </svg>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {field("z", z, Z)}
        {two && field("w", w, W)}
        {!two && <div className="min-w-40 flex-1"><Slider label={op === "powers" ? "Up to power" : "How many roots"} value={n} min={2} max={8} step={1} onChange={setN} /></div>}
      </div>
      <div className="rounded-lg bg-[#f8fafd] px-3 py-2 text-sm" style={{ color: INK }} aria-live="polite">
        <p><b style={{ color: Z }}>z</b>: {polar(z)}{two && <> · <b style={{ color: W }}>w</b>: {polar(w)}</>}</p>
        <p className="font-mono font-bold" style={{ color: R }}>{out.map((c, i) => (op === "powers" ? `z${"⁰¹²³⁴⁵⁶⁷⁸"[i + 1]} = ${sayC(c)}` : op === "roots" ? sayC(c) : `${op === "add" ? "z + w" : "zw"} = ${sayC(c)}`)).join(op === "roots" ? ",  " : "  ·  ")}</p>
        <p className="mt-1">{rule}</p>
      </div>
    </Board>
  );
}
