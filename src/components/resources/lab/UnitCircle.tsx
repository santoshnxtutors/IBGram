"use client";

import { useState } from "react";

import { Arrow, arrows, Board, chip, INK, Label, say, Slider, useDrag } from "./bits";

type F = "sin" | "cos" | "tan";
const C: Record<F, string> = { sin: "#c2410c", cos: "#1c47a8", tan: "#0f7a6e" };
const rad = (d: number) => (d * Math.PI) / 180;
const EXACT: Record<number, string> = { 0: "0", 0.5: "1/2", 1: "1", [Math.round(Math.SQRT1_2 * 1e6) / 1e6]: "√2/2", [Math.round((Math.sqrt(3) / 2) * 1e6) / 1e6]: "√3/2", [Math.round(Math.sqrt(3) * 1e6) / 1e6]: "√3", [Math.round((1 / Math.sqrt(3)) * 1e6) / 1e6]: "√3/3" };

export function exact(f: F, d: number): string {
  const v = f === "tan" ? (Math.abs(Math.cos(rad(d))) < 1e-9 ? NaN : Math.tan(rad(d))) : Math[f](rad(d));
  if (Number.isNaN(v)) return "has no value";
  const e = d % 15 === 0 ? EXACT[Math.round(Math.abs(v) * 1e6) / 1e6] : undefined;
  return e ? `${v < -1e-9 ? "−" : ""}${e}` : `≈ ${say(v, 3)}`;
}
export function radians(d: number): string {
  if (d % 15) return `${say(rad(d), 2)} rad`;
  let [a, b] = [Math.abs(d), 180];
  while (b) [a, b] = [b, a % b];
  const [n, m] = [Math.abs(d) / a, 180 / a];
  return d === 0 ? "0 rad" : `${d < 0 ? "−" : ""}${n === 1 ? "" : n}π${m === 1 ? "" : `/${m}`} rad`;
}

/** The unit circle and the wave it draws: drag the point round. */
export function UnitCircle({ width, start = 50, beside }: { width: number; start?: number; beside?: boolean }) {
  const [d, setD] = useState(start);
  const [f, setF] = useState<F>("sin");
  const wide = width >= 460;
  const r = wide ? width * 0.155 : width * 0.195;
  const o: [number, number] = wide ? [r * 1.45, r * 1.9] : [width / 2, r * 1.85];
  const h = wide ? r * 3.8 : r * 6.2;
  const [gx, gw, gy] = wide ? [r * 3.35, width - r * 3.35 - 12, o[1]] : [26, width - 40, r * 4.8];
  const p: [number, number] = [o[0] + r * Math.cos(rad(d)), o[1] - r * Math.sin(rad(d))];
  const value = (t: number) => (f === "tan" ? Math.tan(rad(t)) : Math[f](rad(t)));
  const x = (t: number) => gx + (gw * (t + 360)) / 720;
  const y = (v: number) => gy - v * r * (f === "tan" ? 0.45 : 1);
  const path = (from: number, to: number) => {
    let out = "";
    let pen = false;
    for (let t = from; t <= to; t += 2) {
      const v = value(t);
      const shown = f !== "tan" || (Math.abs(Math.cos(rad(t))) > 0.05 && Math.abs(v) < 3);
      if (shown) out += `${pen ? "L" : "M"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = shown;
    }
    return out;
  };
  const move = (to: number) => setD(Math.max(-360, Math.min(360, Math.round(to))));
  const drag = useDrag(width, ([px, py]) => {
    // On the wave, across is the angle; on the circle, the way round is.
    if (wide ? px > gx - 8 : py > r * 3.35) return move(((px - gx) / gw) * 720 - 360);
    const a = (Math.atan2(o[1] - py, px - o[0]) * 180) / Math.PI;
    // Keep going the same way through 180° and 360°, so a second turn is possible.
    const step = ((a - d + 540) % 360) - 180;
    move(Math.abs(d + step) > 360 ? a : d + step);
  });
  const t = Math.tan(rad(d));
  const tanShown = Math.abs(Math.cos(rad(d))) > 1e-9;
  const arc = (k: number) => Array.from({ length: 41 }, (_, i) => rad((d * i) / 40)).map((a) => `${(o[0] + k * r * Math.cos(a)).toFixed(1)},${(o[1] - k * r * Math.sin(a)).toFixed(1)}`).join(" ");
  const quarter = d % 90 === 0 ? "On an axis" : `Quadrant ${Math.floor((((d % 360) + 360) % 360) / 90) + 1}`;
  return (
    <Board
      beside={beside}
      picture={
        <>
      <div className="flex flex-wrap items-center gap-1.5">
        {(["sin", "cos", "tan"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={f === k} className={chip(f === k)} onClick={() => setF(k)}>
            {k}
          </button>
        ))}
        <span className="ml-auto text-sm font-semibold text-[#41506b]">{quarter}</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${h}`}
        role="img"
        tabIndex={0}
        aria-label={`Unit circle with the point at ${d} degrees: across ${exact("cos", d)}, up ${exact("sin", d)}. Beside it, the graph of ${f}. Drag or use the arrow keys.`}
        className="w-full cursor-pointer touch-none select-none rounded-xl border border-[#e3eaf3] bg-white outline-none focus-visible:ring-2 focus-visible:ring-[#1c47a8]"
        onKeyDown={arrows((a, b) => move(d + (a + b) * 5))}
        {...drag}
      >
        <line x1={o[0] - r * 1.3} x2={o[0] + r * 1.35} y1={o[1]} y2={o[1]} stroke="#9aa8bf" />
        <line x1={o[0]} x2={o[0]} y1={o[1] - r * 1.3} y2={o[1] + r * 1.3} stroke="#9aa8bf" />
        <circle cx={o[0]} cy={o[1]} r={r} fill="none" stroke={INK} strokeWidth={1.5} />
        <polyline points={arc(0.24)} fill="none" stroke="#7a3fb8" strokeWidth={2.5} />
        {f === "tan" && (
          <>
            <line x1={o[0] + r} x2={o[0] + r} y1={o[1] - r * 1.82} y2={o[1] + r * 1.4} stroke="#cbd5e3" strokeDasharray="4 4" />
            {tanShown && Math.abs(t) < 1.8 && (
              <>
                <line x1={o[0]} y1={o[1]} x2={o[0] + r} y2={o[1] - r * t} stroke="#cbd5e3" />
                <line x1={o[0] + r} x2={o[0] + r} y1={o[1]} y2={o[1] - r * t} stroke={C.tan} strokeWidth={4} />
              </>
            )}
          </>
        )}
        <line x1={o[0]} y1={o[1]} x2={p[0]} y2={o[1]} stroke={C.cos} strokeWidth={f === "cos" ? 5 : 3} />
        <line x1={p[0]} y1={o[1]} x2={p[0]} y2={p[1]} stroke={C.sin} strokeWidth={f === "sin" ? 5 : 3} />
        <Arrow from={o} to={p} colour={INK} width={2} />
        <circle cx={p[0]} cy={p[1]} r={8} fill="#fff" stroke={INK} strokeWidth={2.5} />
        <line x1={gx} x2={gx + gw} y1={gy} y2={gy} stroke="#9aa8bf" />
        <line x1={x(0)} x2={x(0)} y1={gy - r * 1.35} y2={gy + r * 1.35} stroke="#9aa8bf" />
        {[-360, -180, 180, 360].map((k) => (
          <g key={k}>
            <line x1={x(k)} x2={x(k)} y1={gy - 4} y2={gy + 4} stroke="#9aa8bf" />
            <Label at={[Math.min(width - 18, Math.max(18, x(k))), gy + 19]} colour="#5d6b85">{`${say(k)}°`}</Label>
          </g>
        ))}
        <path d={path(-360, 360)} fill="none" stroke={C[f]} strokeOpacity={0.25} strokeWidth={2} />
        <path d={path(Math.min(0, d), Math.max(0, d))} fill="none" stroke={C[f]} strokeWidth={3.5} />
        {(f !== "tan" || (tanShown && Math.abs(t) < 3)) && (
          <>
            <line x1={x(d)} x2={x(d)} y1={gy} y2={y(value(d))} stroke={C[f]} strokeWidth={3} />
            <circle cx={x(d)} cy={y(value(d))} r={6} fill={C[f]} stroke="#fff" strokeWidth={2} />
          </>
        )}
      </svg>
        </>
      }
    >
      <Slider label="Angle" value={d} min={-360} max={360} step={1} onChange={move} show={`${say(d)}°`} />
      <div className="flex flex-wrap gap-1.5">
        {[0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 270, 330].map((k) => (
          <button key={k} type="button" aria-pressed={d === k} className={chip(d === k)} onClick={() => setD(k)}>{`${k}°`}</button>
        ))}
      </div>
      <dl className={`grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-[#f8fafd] px-3 py-2 text-sm ${beside ? "" : "sm:grid-cols-4"}`} aria-live="polite">
        <div><dt className="text-[#41506b]">Angle</dt><dd className="font-mono font-bold">{radians(d)}</dd></div>
        {(["cos", "sin", "tan"] as const).map((k) => (
          <div key={k}><dt style={{ color: C[k] }}>{k === "cos" ? "cos: across" : k === "sin" ? "sin: up" : "tan: up ÷ across"}</dt><dd className="font-mono font-bold">{exact(k, d)}</dd></div>
        ))}
      </dl>
    </Board>
  );
}
