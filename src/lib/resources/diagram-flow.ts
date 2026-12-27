import { type Canvas, COMMON, type Common, DIAGRAM_LIMITS, FS, isNum, isObj, n, type Pt, type Say, textCheck, textWidth, unknownKeys } from "./diagram-core";

/**
 * The "flow" kind: an energy flow (Sankey) diagram. One band comes in from the
 * left and splits; the width of every arrow is its share of the input. The
 * first output goes straight on, the others turn down (or up) in the order
 * they are listed, so a power station's losses can leave one after another.
 */

type Shown = { label?: string; value: number; show?: boolean | string };
export type FlowOutput = Shown & { turn?: "down" | "up" };
export type FlowSpec = Common & { kind: "flow"; input: Shown; outputs: FlowOutput[]; unit?: string; grid?: number };

const LIMITS = { outputs: 8, thinnest: 0.02 };
const LINE = FS * 1.25;
const BEND = 14;

/* ------------------------------------------------------------------- checks */

export function flowErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "input", "outputs", "unit", "grid"], "flow", say);
  textCheck(raw.unit, "unit", 12, say);
  const band = (o: Record<string, unknown>, name: string, allowed: string[]) => {
    unknownKeys(o, allowed, name, say);
    textCheck(o.label, `${name} label`, DIAGRAM_LIMITS.label, say);
    if (!isNum(o.value) || o.value <= 0) say(`${name}: value is a positive number (use "show": "?" to hide it)`);
    if (typeof o.show === "string") textCheck(o.show, `${name} show`, 16, say, true);
    else if (o.show !== undefined && typeof o.show !== "boolean") say(`${name}: show is true, false or short text like "?"`);
  };
  if (!isObj(raw.input)) say('input: write {"label": "electrical energy", "value": 100}');
  else band(raw.input, "input", ["label", "value", "show"]);
  const outputs = raw.outputs;
  if (!Array.isArray(outputs) || outputs.length === 0) return say("outputs: list at least one output");
  if (outputs.length > LIMITS.outputs) return say(`more than ${LIMITS.outputs} outputs`);
  outputs.forEach((o, i) => {
    const name = `output ${i + 1}`;
    if (!isObj(o)) return say(`${name} must be an object`);
    band(o, name, ["label", "value", "show", "turn"]);
    if (o.turn === undefined) return;
    if (i === 0) say(`${name} goes straight on: turn is for the others`);
    else if (o.turn !== "down" && o.turn !== "up") say(`${name}: turn is "down" or "up"`);
  });
  const total = isObj(raw.input) ? raw.input.value : undefined;
  const values = outputs.map((o) => (isObj(o) ? o.value : undefined));
  if (!isNum(total) || total <= 0 || !values.every((v): v is number => isNum(v) && v > 0)) return;
  const sum = values.reduce((s, v) => s + v, 0);
  if (Math.abs(sum - total) > total * 0.001) say(`the outputs add up to ${Number(sum.toPrecision(6))}, not ${Number(total.toPrecision(6))}: list every output, and hide a value with "show": "?"`);
  values.forEach((v, i) => v < total * LIMITS.thinnest && say(`output ${i + 1} is under ${LIMITS.thinnest * 100}% of the input: too thin to draw`));
  if (raw.grid === undefined) return;
  if (!isNum(raw.grid) || raw.grid <= 0) return say("grid is how much one square is worth, like 10");
  const across = total / raw.grid;
  if (across > 25 || across < 2) say("grid: the input must be 2–25 squares wide");
}

/* ------------------------------------------------------------------ drawing */

/** A label and its value as short lines, none wider than `max` px unless one word is. */
function linesOf(band: Shown, unit: string | undefined, max: number): string[] {
  const lines: string[] = [];
  for (const word of (band.label ?? "").trim().split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && textWidth(`${last} ${word}`) <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const value = typeof band.show === "string" ? band.show : band.show === false ? "" : `${Number(band.value.toPrecision(6))}${!unit ? "" : unit === "%" ? unit : ` ${unit}`}`;
  return value ? [...lines, value] : lines;
}

const widest = (lines: string[]) => Math.max(0, ...lines.map((l) => textWidth(l)));

/** An arrow head is wider than its band by this much on each side, and this long. */
const shoulder = (w: number) => Math.max(5, Math.min(10, w * 0.25));
const headLength = (w: number) => Math.min(40, Math.max(12, (w / 2 + shoulder(w)) * 0.9));

type Turned = { w: number; lines: string[]; x: number };

export function drawFlow(spec: FlowSpec, W: number, c: Canvas): void {
  const total = spec.input.value;
  // With a grid the bands are whole squares wide where the values are.
  const square = spec.grid ? Math.max(8, Math.round((W * 0.27) / (total / spec.grid))) : 0;
  const px = spec.grid ? square / spec.grid : (W * 0.25) / total;
  const snap = (v: number) => (square ? Math.ceil(v / square - 1e-9) * square : v);
  const bend = square ? snap(BEND) : BEND;
  const wrap = Math.min(115, W * 0.25);

  const intro = linesOf(spec.input, spec.unit, wrap);
  const T = total * px;
  const start = snap(Math.max(70, widest(intro) + 22));
  const [straight, ...others] = spec.outputs;

  // Each side on its own: the first to leave is the outermost strip.
  const place = (side: "up" | "down"): Turned[] => {
    let from = start;
    let edge = -Infinity;
    return others
      .filter((o) => (o.turn ?? "down") === side)
      .map((o) => {
        const w = o.value * px;
        const lines = linesOf(o, spec.unit, wrap);
        const half = Math.max(widest(lines) / 2 + 7, w / 2 + shoulder(w) + 4);
        const x = snap(Math.max(from, edge + half - bend - w / 2));
        from = x + bend + w;
        edge = x + bend + w / 2 + half;
        return { w, lines, x };
      });
  };
  const ups = place("up");
  const downs = place("down");

  const reach = Math.max(start, ...[...ups, ...downs].map((b) => b.x + bend + b.w + 12));
  const w0 = straight.value * px;
  const y0 = ups.reduce((s, b) => s + b.w, 0);
  const y1 = y0 + w0;
  const neck = snap(reach + 10);
  const tip = neck + headLength(w0);
  const topBase = -bend - 12;
  const footBase = T + bend + 12;

  let d = `M0 ${n(T)}V0`;
  const covers: Pt[] = [
    [0, 0],
    [0, T],
  ];
  // Up the upper edge from left to right…
  let y = 0;
  for (const b of ups) {
    const l = b.x + bend;
    const r = l + b.w;
    const s = shoulder(b.w);
    const top = topBase - headLength(b.w);
    d += `H${n(b.x)}A${n(bend)} ${n(bend)} 0 0 0 ${n(l)} ${n(y - bend)}V${n(topBase)}H${n(l - s)}L${n((l + r) / 2)} ${n(top)}L${n(r + s)} ${n(topBase)}H${n(r)}V${n(y - bend)}A${n(bend + b.w)} ${n(bend + b.w)} 0 0 1 ${n(b.x)} ${n(y + b.w)}`;
    covers.push([l - s, top], [r + s, topBase]);
    y += b.w;
  }
  // …round the straight arrow…
  const s0 = shoulder(w0);
  d += `H${n(neck)}V${n(y0 - s0)}L${n(tip)} ${n((y0 + y1) / 2)}L${n(neck)} ${n(y1 + s0)}V${n(y1)}`;
  covers.push([tip, y0 - s0], [tip, y1 + s0]);
  // …and back along the lower edge.
  y = y1;
  for (const b of [...downs].reverse()) {
    const l = b.x + bend;
    const r = l + b.w;
    const s = shoulder(b.w);
    const foot = footBase + headLength(b.w);
    y += b.w;
    d += `H${n(b.x)}A${n(bend + b.w)} ${n(bend + b.w)} 0 0 1 ${n(r)} ${n(y + bend)}V${n(footBase)}H${n(r + s)}L${n((l + r) / 2)} ${n(foot)}L${n(l - s)} ${n(footBase)}H${n(l)}V${n(y + bend)}A${n(bend)} ${n(bend)} 0 0 0 ${n(b.x)} ${n(y)}`;
    covers.push([l - s, foot], [r + s, footBase]);
  }

  if (square) {
    const right = snap(tip);
    const top = ups.length ? -snap(-Math.min(...ups.map((b) => topBase - headLength(b.w)))) : -square;
    const foot = downs.length ? snap(Math.max(...downs.map((b) => footBase + headLength(b.w)))) : T + square;
    let g = "";
    for (let x = 0; x <= right + 0.01; x += square) g += `M${n(x)} ${n(top)}V${n(foot)}`;
    for (let v = top; v <= foot + 0.01; v += square) g += `M0 ${n(v)}H${n(right)}`;
    c.path(g, [[0, top], [right, foot]], { width: 1, opacity: 0.2 });
  }
  c.path(`${d}Z`, covers, { fill: "currentColor", fillOpacity: 0.1 });

  const write = (lines: string[], x: number, top: number, anchor: "start" | "middle" = "middle") => lines.forEach((l, i) => c.text(x, top + LINE * (i + 0.5), l, anchor, FS, square > 0));
  write(intro, start / 2 - 2, T / 2 - (intro.length * LINE) / 2);
  const out = linesOf(straight, spec.unit, wrap);
  write(out, tip + 8, (y0 + y1) / 2 - (out.length * LINE) / 2, "start");
  for (const b of ups) write(b.lines, b.x + bend + b.w / 2, topBase - headLength(b.w) - 5 - b.lines.length * LINE);
  for (const b of downs) write(b.lines, b.x + bend + b.w / 2, footBase + headLength(b.w) + 5);
}
