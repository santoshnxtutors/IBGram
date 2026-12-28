"use client";

import { useId, useMemo, useState } from "react";

import { readout, withParams, type Play } from "@/lib/resources/room-graph";
import { evaluate, parse } from "@/lib/studio/maths";

const W = 640;
const H = 360;

/** A graph the student moves with sliders, and what changes as it moves. */
export function RoomGraph({ play }: { play: Play }) {
  const id = useId();
  const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(play.params.map((p) => [p.name, p.value])));
  const [x0, x1] = play.xRange;
  const [y0, y1] = play.yRange;
  const px = (x: number) => ((x - x0) / (x1 - x0)) * W;
  const py = (y: number) => H - ((y - y0) / (y1 - y0)) * H;

  const [path, path2] = useMemo(() => [play.fn, play.fn2].map((fn) => {
    if (!fn) return "";
    const node = parse(withParams(fn, values));
    let d = "";
    let pen = false;
    for (let i = 0; i <= 240; i += 1) {
      const x = x0 + ((x1 - x0) * i) / 240;
      const y = evaluate(node, x);
      // Just past the edge is enough: the frame clips it.
      const inside = Number.isFinite(y) && y > y0 - (y1 - y0) && y < y1 + (y1 - y0);
      if (inside) d += `${pen ? "L" : "M"}${(((x - x0) / (x1 - x0)) * W).toFixed(1)} ${(H - ((y - y0) / (y1 - y0)) * H).toFixed(1)}`;
      pen = inside;
    }
    return d;
  }), [play.fn, play.fn2, values, x0, x1, y0, y1]);
  const dots = (play.points ?? []).map((p) => p.map((v) => evaluate(parse(withParams(v, values)), 0))).filter((p) => p.every(Number.isFinite));

  const ticks = (from: number, to: number) => {
    const gap = to - from > 16 ? 5 : to - from > 8 ? 2 : 1;
    const out: number[] = [];
    // Not on the frame itself, where a number would be cut off.
    for (let t = Math.ceil(from / gap) * gap; t < to; t += gap) if (t > from) out.push(t);
    return out;
  };
  const said = play.readouts.map((r) => ({ label: r.label, value: readout(r.value, values) }));

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-[#d5deeb] bg-white">
      <p className="border-b border-[#e3eaf3] bg-[#f4f8fe] px-4 py-2.5 font-semibold text-[#0f2350]">{`Try it: ${play.task}`}</p>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Graph. ${said.map((r) => `${r.label}: ${r.value}`).join(". ")}`} className="w-full rounded-lg bg-[#fbfcfe]">
          {ticks(x0, x1).map((t) => (
            <g key={`x${t}`}>
              <line x1={px(t)} x2={px(t)} y1={0} y2={H} stroke="#e6ecf5" />
              {t !== 0 && (
                <text x={px(t)} y={Math.min(H - 4, py(0) + 16)} textAnchor="middle" fontSize="13" fill="#5d6b85">
                  {String(t).replace("-", "−")}
                </text>
              )}
            </g>
          ))}
          {ticks(y0, y1).map((t) => (
            <g key={`y${t}`}>
              <line x1={0} x2={W} y1={py(t)} y2={py(t)} stroke="#e6ecf5" />
              {t !== 0 && (
                <text x={Math.max(18, px(0) - 6)} y={py(t) + 4} textAnchor="end" fontSize="13" fill="#5d6b85">
                  {String(t).replace("-", "−")}
                </text>
              )}
            </g>
          ))}
          <line x1={0} x2={W} y1={py(0)} y2={py(0)} stroke="#41506b" strokeWidth="1.5" />
          <line x1={px(0)} x2={px(0)} y1={0} y2={H} stroke="#41506b" strokeWidth="1.5" />
          {path2 && <path d={path2} fill="none" stroke="#c2570c" strokeWidth="3" strokeDasharray="9 5" strokeLinejoin="round" />}
          <path d={path} fill="none" stroke="#1c47a8" strokeWidth="3" strokeLinejoin="round" />
          {dots.map(([x, y], i) => (
            <circle key={i} cx={px(x)} cy={py(y)} r="6" fill="#0b1530" stroke="#fff" strokeWidth="2" />
          ))}
        </svg>
        <div className="flex flex-col gap-4">
          {play.params.map((p) => (
            <div key={p.name}>
              <label htmlFor={`${id}-${p.name}`} className="flex justify-between font-semibold text-[#0b1530]">
                <i className="font-serif">{p.name}</i>
                <span className="font-mono">{String(values[p.name]).replace("-", "−")}</span>
              </label>
              <input
                id={`${id}-${p.name}`}
                type="range"
                min={p.min}
                max={p.max}
                step={p.step}
                value={values[p.name]}
                onChange={(e) => setValues((v) => ({ ...v, [p.name]: Number(e.target.value) }))}
                className="mt-1 h-6 w-full accent-[#1c47a8] [color-scheme:light]"
              />
            </div>
          ))}
          <dl className="flex flex-col gap-1.5 border-t border-[#e3eaf3] pt-3 text-[15px]">
            {said.map((r) => (
              <div key={r.label} className="flex justify-between gap-3">
                <dt className="text-[#41506b]">{r.label}</dt>
                <dd className="text-right font-mono font-bold text-[#0f2350]">{r.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  );
}
