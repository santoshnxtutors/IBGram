"use client";

import { useId, useMemo, useState } from "react";

import { gridGap, readout, valueOf, withParams, type Play } from "@/lib/resources/room-graph";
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
  const place = (p: string[]) => p.map((v) => valueOf(v, values));
  const dots = (play.points ?? []).map((p, i) => ({ at: place(p), name: play.names?.[i] })).filter((d) => d.at.every(Number.isFinite));
  const shapes = (play.shapes ?? []).map((s) => ({ ...s, at: s.at.map(place) })).filter((s) => s.at.every((c) => c.every(Number.isFinite)));
  const circles = (play.circles ?? []).map(place).filter((c) => c.every(Number.isFinite));
  // A name sits on the far side of its dot from the middle of the figure, so the lines do not run through it.
  const middle = [0, 1].map((k) => dots.reduce((sum, d) => sum + d.at[k], 0) / (dots.length || 1));
  const nameAt = ([x, y]: number[]) => {
    const [dx, dy] = [px(x) - px(middle[0]), py(y) - py(middle[1])];
    const far = Math.hypot(dx, dy);
    if (!far) return { x: px(x) + 16, y: py(y) - 10 };
    return { x: px(x) + (dx / far) * 20, y: py(y) + (dy / far) * 20 + 6 };
  };

  const ticks = (from: number, to: number) => {
    const gap = gridGap(to - from);
    const out: number[] = [];
    // Not on the frame itself, where a number would be cut off.
    for (let t = Math.ceil(from / gap) * gap; t < to; t += gap) if (t > from) out.push(t);
    return out;
  };
  const said = play.readouts.map((r) => ({ label: r.label, value: readout(r.value, values) }));

  return (
    <div className="@container mt-5 overflow-hidden rounded-2xl border border-[#2f7bff]/20 bg-white">
      <p className="border-b border-[#2f7bff]/12 bg-[#2f7bff]/[.06] px-4 py-3 font-semibold text-[#14397f]">{`Try it: ${play.task}`}</p>
      <div className="grid gap-4 p-4 @2xl:grid-cols-[minmax(0,1fr)_16rem] @5xl:grid-cols-[minmax(0,1fr)_20rem]">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Graph. ${said.map((r) => `${r.label}: ${r.value}`).join(". ")}`} className="w-full rounded-lg bg-[#fbfcfe]">
          {!play.plain && ticks(x0, x1).map((t) => (
            <g key={`x${t}`}>
              <line x1={px(t)} x2={px(t)} y1={0} y2={H} stroke="#e6ecf5" />
              {t !== 0 && (
                <text x={px(t)} y={Math.min(H - 4, py(0) + 16)} textAnchor="middle" fontSize="13" className="max-sm:text-[22px]" fill="#5d6b85">
                  {String(t).replace("-", "−")}
                </text>
              )}
            </g>
          ))}
          {!play.plain && ticks(y0, y1).map((t) => (
            <g key={`y${t}`}>
              <line x1={0} x2={W} y1={py(t)} y2={py(t)} stroke="#e6ecf5" />
              {t !== 0 && (
                <text x={Math.max(4 + 8 * String(t).length, px(0) - 6)} y={py(t) + 4} textAnchor="end" fontSize="13" className="max-sm:text-[22px]" fill="#5d6b85">
                  {String(t).replace("-", "−")}
                </text>
              )}
            </g>
          ))}
          {!play.plain && <line x1={0} x2={W} y1={py(0)} y2={py(0)} stroke="#41506b" strokeWidth="1.5" />}
          {!play.plain && <line x1={px(0)} x2={px(0)} y1={0} y2={H} stroke="#41506b" strokeWidth="1.5" />}
          {circles.map(([x, y, r], i) => (
            <ellipse key={`c${i}`} cx={px(x)} cy={py(y)} rx={Math.abs(px(x + r) - px(x))} ry={Math.abs(py(y + r) - py(y))} fill="none" stroke="#7d8ba5" strokeWidth="2" />
          ))}
          {shapes.map((s, i) => (
            <path
              key={`s${i}`}
              d={`M${s.at.map(([x, y]) => `${px(x).toFixed(1)} ${py(y).toFixed(1)}`).join("L")}${s.open ? "" : "Z"}`}
              fill={s.open || s.dashed ? "none" : "#1c47a8"}
              fillOpacity={0.1}
              stroke={s.dashed ? "#c2570c" : "#1c47a8"}
              strokeWidth="3"
              strokeDasharray={s.dashed ? "9 5" : undefined}
              strokeLinejoin="round"
            />
          ))}
          {path2 && <path d={path2} fill="none" stroke="#c2570c" strokeWidth="3" strokeDasharray="9 5" strokeLinejoin="round" />}
          {path && <path d={path} fill="none" stroke="#1c47a8" strokeWidth="3" strokeLinejoin="round" />}
          {play.axes && (
            <>
              <text x={W - 8} y={py(0) - 8} textAnchor="end" fontSize="15" className="max-sm:text-[24px]" fill="#41506b" fontWeight="600" stroke="#fbfcfe" strokeWidth="5" paintOrder="stroke">
                {play.axes[0]}
              </text>
              <text x={px(0) + 8} y={18} fontSize="15" className="max-sm:text-[24px]" fill="#41506b" fontWeight="600" stroke="#fbfcfe" strokeWidth="5" paintOrder="stroke">
                {play.axes[1]}
              </text>
            </>
          )}
          {dots.map(({ at: [x, y], name }, i) => (
            <g key={i}>
              <circle cx={px(x)} cy={py(y)} r="6" fill="#0b1530" stroke="#fff" strokeWidth="2" />
              {name && (
                <text {...nameAt([x, y])} textAnchor="middle" fontSize="19" className="max-sm:text-[32px]" fontWeight="600" fill="#0b1530" stroke="#fbfcfe" strokeWidth="4" paintOrder="stroke">
                  {name}
                </text>
              )}
            </g>
          ))}
        </svg>
        <div className="flex flex-col gap-4">
          {play.params.map((p) => (
            <div key={p.name}>
              <label htmlFor={`${id}-${p.name}`} className="flex justify-between gap-3 font-semibold text-[#0b1530]">
                {p.label ? <span>{p.label}</span> : <i className="font-serif">{p.name}</i>}
                <span className="shrink-0 font-mono">{String(values[p.name]).replace("-", "−")}</span>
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
                <dd className="shrink-0 whitespace-nowrap text-right font-mono font-bold text-[#0f2350]">{r.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  );
}
