import { add, type Box, type Canvas, COMMON, type Common, DIAGRAM_LIMITS, isObj, isPt, Labels, n, poly, type Pt, type Say, type Spot, textCheck, unknownKeys, WIDTHS } from "./diagram-core";

/**
 * The "circuit" kind: standard (IEC / IB) circuit symbols. The author places
 * parts on the straight wire between two points of a grid, and every symbol is
 * drawn in the middle of its wire at a fixed size:
 *
 *     { "battery": [[0, 2], [3, 2]], "label": "6.0 V" }
 *     { "wire": [[0, 2], [0, 0], [3, 0]] }
 *
 * Positions use maths axes (y goes up). Wires run along rows and columns only.
 */

export const CIRCUIT_SYMBOLS = [
  "cell",
  "battery",
  "dcSupply",
  "acSupply",
  "switch",
  "lamp",
  "resistor",
  "variableResistor",
  "thermistor",
  "ldr",
  "diode",
  "led",
  "fuse",
  "ammeter",
  "voltmeter",
  "motor",
] as const;
export type CircuitSymbol = (typeof CIRCUIT_SYMBOLS)[number];
type Side = "above" | "below" | "left" | "right";
type Direction = "up" | "down" | "left" | "right";

export type CircuitPart =
  | ({ [S in CircuitSymbol]?: [Pt, Pt] } & { label?: string; side?: Side; closed?: boolean; signs?: boolean })
  | { wire: Pt[] }
  | { dot: Pt; label?: string; open?: boolean }
  | { current: { at: Pt; to: Direction; label?: string } }
  | { text: { at: Pt; value: string } };

export type CircuitSpec = Common & { kind: "circuit"; parts: CircuitPart[] };

const LIMITS = { parts: 60, wire: 12, pitch: 96, margin: 60 };

/** Half the length of each symbol along its wire, px. */
const HALF: Record<CircuitSymbol, number> = {
  cell: 4,
  battery: 17,
  dcSupply: 20,
  acSupply: 20,
  switch: 18,
  lamp: 13,
  resistor: 20,
  variableResistor: 20,
  thermistor: 20,
  ldr: 20,
  diode: 9,
  led: 9,
  fuse: 20,
  ammeter: 13,
  voltmeter: 13,
  motor: 13,
};
/** How far each symbol reaches from its wire: on its upper (or right) side, and on the other side. */
const REACH: Record<CircuitSymbol, [number, number]> = {
  cell: [13, 13],
  battery: [13, 13],
  dcSupply: [7, 7],
  acSupply: [7, 7],
  switch: [16, 5],
  lamp: [13, 13],
  resistor: [8, 8],
  variableResistor: [18, 18],
  thermistor: [16, 16],
  ldr: [30, 8],
  diode: [9, 9],
  led: [27, 9],
  fuse: [7, 7],
  ammeter: [13, 13],
  voltmeter: [13, 13],
  motor: [13, 13],
};
const LETTER: Partial<Record<CircuitSymbol, string>> = { ammeter: "A", voltmeter: "V", motor: "M" };

const SIDES: Record<Side, Pt> = { above: [0, -1], below: [0, 1], left: [-1, 0], right: [1, 0] };
const DIRECTIONS: Record<Direction, Pt> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

const EPS = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;
const samePt = (a: Pt, b: Pt) => near(a[0], b[0]) && near(a[1], b[1]);
const straight = (a: Pt, b: Pt) => near(a[0], b[0]) || near(a[1], b[1]);
const horizontal = (a: Pt, b: Pt) => near(a[1], b[1]);

/* ------------------------------------------------------------------- checks */

type Run = { a: Pt; b: Pt; part: number; symbol?: CircuitSymbol };

const symbolOf = (part: object): CircuitSymbol | undefined => CIRCUIT_SYMBOLS.find((s) => Object.hasOwn(part, s));

/** Every straight piece of wire, with the symbol on it if there is one. */
function runsOf(parts: CircuitPart[]): Run[] {
  const runs: Run[] = [];
  parts.forEach((part, i) => {
    const symbol = symbolOf(part);
    if (symbol) {
      const [a, b] = (part as Record<CircuitSymbol, [Pt, Pt]>)[symbol];
      runs.push({ a, b, part: i, symbol });
    } else if ("wire" in part) for (let k = 1; k < part.wire.length; k += 1) runs.push({ a: part.wire[k - 1], b: part.wire[k], part: i });
  });
  return runs;
}

/** px per grid unit: as large as the width allows with room for labels at the sides, but a small circuit stays small, so its labels stay readable on a phone. */
function pitchOf(runs: Run[], W: number): number {
  const xs = runs.flatMap((r) => [r.a[0], r.b[0]]);
  const ys = runs.flatMap((r) => [r.a[1], r.b[1]]);
  const dx = Math.max(...xs) - Math.min(...xs);
  const dy = Math.max(...ys) - Math.min(...ys);
  return Math.min(LIMITS.pitch, dx > 0 ? (W - LIMITS.margin) / dx : Infinity, dy > 0 ? (W * 0.8) / dy : Infinity);
}

/** Is p on the run, ends included? */
function onRun(p: Pt, r: Run): boolean {
  const k = horizontal(r.a, r.b) ? 0 : 1;
  return near(p[1 - k], r.a[1 - k]) && p[k] > Math.min(r.a[k], r.b[k]) - EPS && p[k] < Math.max(r.a[k], r.b[k]) + EPS;
}

/** Do two runs lie on top of each other for more than a point? */
function cover(p: Run, q: Run): boolean {
  if (horizontal(p.a, p.b) !== horizontal(q.a, q.b)) return false;
  const k = horizontal(p.a, p.b) ? 0 : 1;
  if (!near(p.a[1 - k], q.a[1 - k])) return false;
  return Math.min(Math.max(p.a[k], p.b[k]), Math.max(q.a[k], q.b[k])) - Math.max(Math.min(p.a[k], p.b[k]), Math.min(q.a[k], q.b[k])) > EPS;
}

export function circuitErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "parts"], "circuit", say);
  const parts = raw.parts;
  if (!Array.isArray(parts) || parts.length === 0) return say("parts: list at least one part");
  if (parts.length > LIMITS.parts) return say(`more than ${LIMITS.parts} parts`);
  const names = [...CIRCUIT_SYMBOLS, "wire", "dot", "current", "text"];
  let ok = true;
  const fail: Say = (m) => {
    ok = false;
    say(m);
  };
  parts.forEach((part, i) => {
    if (!isObj(part)) return fail(`part ${i + 1} must be an object`);
    const kinds = Object.keys(part).filter((k) => names.includes(k));
    if (kinds.length === 0) return fail(`part ${i + 1}: unknown part (use ${names.join(", ")})`);
    if (kinds.length > 1) return fail(`part ${i + 1}: one of ${kinds.join(", ")} per part`);
    partErrors(kinds[0], part, `part ${i + 1} (${kinds[0]})`, fail);
  });
  if (!ok) return;

  // The grid makes sense: symbols have room, nothing lies on a symbol, arrows are on a wire.
  const list = parts as CircuitPart[];
  const runs = runsOf(list);
  if (!runs.length) return say("parts: add at least one wire or symbol");
  const pitch = pitchOf(runs, WIDTHS[(raw.width as keyof typeof WIDTHS) ?? "medium"] ?? WIDTHS.medium);
  const nameOf = (r: Run) => `part ${r.part + 1} (${r.symbol ?? "wire"})`;
  runs.forEach((r, i) => {
    if (r.symbol && (Math.abs(r.a[0] - r.b[0]) + Math.abs(r.a[1] - r.b[1])) * pitch < 2 * HALF[r.symbol] + 8) {
      say(`${nameOf(r)}: the two points are too close for the symbol: move them apart, or use a larger width`);
    }
    for (const other of runs.slice(i + 1)) {
      if ((r.symbol || other.symbol) && cover(r, other)) say(`${nameOf(r)} and ${nameOf(other)} lie on top of each other`);
    }
    if (!r.symbol) return;
    for (const other of runs) {
      if (horizontal(other.a, other.b) === horizontal(r.a, r.b)) continue;
      const meet: Pt = horizontal(r.a, r.b) ? [other.a[0], r.a[1]] : [r.a[0], other.a[1]];
      if (onRun(meet, r) && onRun(meet, other) && !samePt(meet, r.a) && !samePt(meet, r.b)) say(`${nameOf(other)} meets ${nameOf(r)} in its middle: join it at an end point`);
    }
  });
  list.forEach((part, i) => {
    if (!("current" in part)) return;
    const { at, to } = part.current;
    const flat = DIRECTIONS[to][1] === 0;
    const on = runs.filter((r) => onRun(at, r) && horizontal(r.a, r.b) === flat);
    if (!on.length) return say(`part ${i + 1} (current): no ${flat ? "horizontal" : "vertical"} wire at [${at.join(", ")}]`);
    const hit = on.find((r) => r.symbol && Math.hypot(at[0] - (r.a[0] + r.b[0]) / 2, at[1] - (r.a[1] + r.b[1]) / 2) * pitch < HALF[r.symbol] + 7);
    if (hit) say(`part ${i + 1} (current): the arrow is on the ${hit.symbol}: move it along the wire`);
  });
}

function partErrors(kind: string, part: Record<string, unknown>, name: string, say: Say): void {
  const s: Say = (m) => say(`${name}: ${m}`);
  const inner = (allowed: string[]): Record<string, unknown> | null => {
    const o = part[kind];
    unknownKeys(part, [kind], name, say);
    if (!isObj(o)) {
      s(`write {"${kind}": {${allowed.map((a) => `"${a}": …`).join(", ")}}}`);
      return null;
    }
    unknownKeys(o, allowed, name, say);
    if (!isPt(o.at)) s("at is [x, y] with numbers");
    return o;
  };
  if (kind === "wire") {
    unknownKeys(part, ["wire"], name, say);
    const w = part.wire;
    if (!Array.isArray(w) || w.length < 2 || w.length > LIMITS.wire || !w.every(isPt)) return s(`wire is 2–${LIMITS.wire} points [[x, y], …]`);
    for (let k = 1; k < w.length; k += 1) {
      if (samePt(w[k - 1], w[k])) return s(`points ${k} and ${k + 1} are the same`);
      if (!straight(w[k - 1], w[k])) return s(`points ${k} and ${k + 1} are not on the same row or column: add a corner point`);
    }
    return;
  }
  if (kind === "dot") {
    unknownKeys(part, ["dot", "label", "open"], name, say);
    if (!isPt(part.dot)) s("dot is [x, y] with numbers");
    textCheck(part.label, "label", DIAGRAM_LIMITS.label, s);
    if (part.open !== undefined && typeof part.open !== "boolean") s("open is true or false");
    return;
  }
  if (kind === "current") {
    const o = inner(["at", "to", "label"]);
    if (!o) return;
    if (typeof o.to !== "string" || !Object.hasOwn(DIRECTIONS, o.to)) s('to is "up", "down", "left" or "right"');
    return textCheck(o.label, "label", DIAGRAM_LIMITS.label, s);
  }
  if (kind === "text") {
    const o = inner(["at", "value"]);
    if (o) textCheck(o.value, "value", DIAGRAM_LIMITS.text, s, true);
    return;
  }

  const extra = kind === "switch" ? ["closed"] : kind === "cell" || kind === "battery" ? ["signs"] : [];
  unknownKeys(part, [kind, "label", "side", ...extra], name, say);
  const v = part[kind];
  textCheck(part.label, "label", DIAGRAM_LIMITS.label, s);
  for (const b of extra) if (part[b] !== undefined && typeof part[b] !== "boolean") s(`${b} is true or false`);
  if (!Array.isArray(v) || v.length !== 2 || !isPt(v[0]) || !isPt(v[1])) return s(`${kind} is [[x1, y1], [x2, y2]]: the two ends of its wire`);
  if (samePt(v[0], v[1])) return s("the two points are the same");
  if (!straight(v[0], v[1])) return s("the two points must be on the same row or column");
  if (part.side !== undefined) {
    const sides = horizontal(v[0], v[1]) ? ["above", "below"] : ["left", "right"];
    if (!sides.includes(part.side as string)) s(`side is "${sides[0]}" or "${sides[1]}" here`);
  }
}

/* ------------------------------------------------------------------ drawing */

export function drawCircuit(spec: CircuitSpec, W: number, c: Canvas): void {
  const runs = runsOf(spec.parts);
  const pitch = pitchOf(runs, W);
  const xs = runs.flatMap((r) => [r.a[0], r.b[0]]);
  const ys = runs.flatMap((r) => [r.a[1], r.b[1]]);
  const left = Math.min(...xs);
  const top = Math.max(...ys);
  const S = (p: Pt): Pt => [(p[0] - left) * pitch, (top - p[1]) * pitch];
  const middle = S([(left + Math.max(...xs)) / 2, (top + Math.min(...ys)) / 2]);
  const labels = new Labels(c);
  const wire = (a: Pt, b: Pt) => {
    c.line(a, b);
    labels.line(a, b);
  };

  for (const part of spec.parts) if ("wire" in part) {
    const pts = part.wire.map(S);
    c.path(poly(pts), pts);
    for (let k = 1; k < pts.length; k += 1) labels.line(pts[k - 1], pts[k]);
  }

  for (const part of spec.parts) {
    const symbol = symbolOf(part);
    if (!symbol) continue;
    const p = part as { label?: string; side?: Side; closed?: boolean; signs?: boolean } & Record<CircuitSymbol, [Pt, Pt]>;
    const [a, b] = p[symbol].map(S) as [Pt, Pt];
    const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const flat = Math.abs(a[1] - b[1]) < 0.01;
    const along: Pt = flat ? [Math.sign(b[0] - a[0]), 0] : [0, Math.sign(b[1] - a[1])];
    const up: Pt = flat ? [0, -1] : [1, 0];
    wire(a, add(mid, along, -HALF[symbol]));
    wire(add(mid, along, HALF[symbol]), b);
    drawSymbol(c, symbol, (u, v) => add(add(mid, along, u), up, v), { mid, closed: p.closed, signs: p.signs });

    const [high, low] = REACH[symbol];
    const half = HALF[symbol];
    const corners = [add(add(mid, along, -half), up, high), add(add(mid, along, half), up, -low)];
    labels.block(boxOf(corners));
    // Outside the circuit first; a symbol with arrows on that side takes its label on the plain side.
    const outer = flat ? (mid[1] <= middle[1] + 0.01 ? 1 : -1) : mid[0] >= middle[0] - 0.01 ? 1 : -1;
    const order = high > 25 ? [-1, 1] : [outer, -outer];
    const gap = (side: number) => (side > 0 ? high : low) + 4;
    const spots: Spot[] = p.side
      ? [{ at: mid, dir: SIDES[p.side], gap: gap(p.side === "above" || p.side === "right" ? 1 : -1) }]
      : order.map((side) => ({ at: mid, dir: [up[0] * side, up[1] * side], gap: gap(side) }));
    labels.put(p.label, spots);
  }

  for (const j of junctions(runs)) c.circle(S(j), 2.8, { fill: "currentColor", width: 0 });

  for (const part of spec.parts) {
    if ("dot" in part) {
      const p = S(part.dot);
      if (part.open) c.circle(p, 3.6, { width: 1.5, cls: "d-hole" }, "fill:var(--ac-surface,#fff)");
      else c.circle(p, 2.8, { fill: "currentColor", width: 0 });
      labels.block([p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3]);
      const out: Pt = [p[0] < middle[0] ? -1 : 1, p[1] <= middle[1] ? -1 : 1];
      const slant = (x: number, y: number): Spot => ({ at: p, dir: [x * 0.7071, y * 0.7071], gap: 7 });
      labels.put(part.label, [
        { at: p, dir: [0, out[1]], gap: 6 },
        { at: p, dir: [out[0], 0], gap: 6 },
        slant(out[0], out[1]),
        slant(-out[0], out[1]),
        slant(out[0], -out[1]),
        slant(-out[0], -out[1]),
      ]);
    } else if ("current" in part) {
      const p = S(part.current.at);
      const d = DIRECTIONS[part.current.to];
      c.arrowHead(add(p, d, 5.5), add(p, d, -6), 11);
      labels.block([p[0] - 6, p[1] - 6, p[0] + 6, p[1] + 6]);
      const flat = d[1] === 0;
      const outer = flat ? (p[1] <= middle[1] + 0.01 ? -1 : 1) : p[0] >= middle[0] - 0.01 ? 1 : -1;
      labels.put(part.current.label, [outer, -outer].map((side) => ({ at: p, dir: flat ? [0, side] : [side, 0], gap: 8 })));
    } else if ("text" in part) {
      const p = S(part.text.at);
      c.text(p[0], p[1], part.text.value, "middle", undefined, true);
    }
  }
  labels.flush();
}

function boxOf(pts: Pt[]): Box {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Points where three or more wires meet: a run that ends there counts once, a run that passes through counts twice. */
function junctions(runs: Run[]): Pt[] {
  const found: Pt[] = [];
  for (const p of runs.flatMap((r) => [r.a, r.b])) {
    if (found.some((f) => samePt(f, p))) continue;
    const ways = new Set<string>();
    for (const r of runs) {
      if (!onRun(p, r)) continue;
      for (const end of [r.a, r.b]) {
        if (!samePt(end, p)) ways.add(`${near(end[0], p[0]) ? 0 : Math.sign(end[0] - p[0])},${near(end[1], p[1]) ? 0 : Math.sign(end[1] - p[1])}`);
      }
    }
    if (ways.size >= 3) found.push(p);
  }
  return found;
}

type Place = (u: number, v: number) => Pt;

/** One symbol. `at(u, v)`: u px along the wire from the middle (first point to second), v px towards its upper (or right) side. */
function drawSymbol(c: Canvas, symbol: CircuitSymbol, at: Place, o: { mid: Pt; closed?: boolean; signs?: boolean }): void {
  const box = (half: number, high: number) => {
    const pts = [at(-half, high), at(half, high), at(half, -high), at(-half, -high)];
    c.path(poly(pts, true), pts);
  };
  const plate = (u: number, long: boolean) => c.line(at(u, long ? 13 : 7), at(u, long ? -13 : -7), { width: long ? 1.5 : 3.2 });
  const arrow = (u0: number, v0: number, u1: number, v1: number) => {
    c.line(at(u0, v0), at(u1, v1), { width: 1.2 });
    c.arrowHead(at(u1, v1), at(u0, v0), 7);
  };
  const terminal = (u: number, r = 3) => c.circle(at(u, 0), r);
  switch (symbol) {
    case "cell":
    case "battery": {
      // The long thin line is the positive terminal, at the first point.
      if (symbol === "cell") {
        plate(-4, true);
        plate(4, false);
      } else {
        plate(-17, true);
        plate(-9.5, false);
        c.line(at(-6, 0), at(6, 0), { dashed: true, width: 1.2 });
        plate(9.5, true);
        plate(17, false);
      }
      if (o.signs) {
        const u = HALF[symbol] + 8;
        c.letter(...at(-u, 10), "+");
        c.letter(...at(u, 10), "−");
      }
      return;
    }
    case "dcSupply":
      terminal(-17);
      terminal(17);
      c.letter(...at(-7, 0), "+");
      c.letter(...at(7, 0), "−");
      return;
    case "acSupply": {
      terminal(-17);
      terminal(17);
      const [x, y] = o.mid;
      c.path(`M${n(x - 8)} ${n(y)}C${n(x - 5)} ${n(y - 8)} ${n(x - 3)} ${n(y - 8)} ${n(x)} ${n(y)}S${n(x + 5)} ${n(y + 8)} ${n(x + 8)} ${n(y)}`, []);
      return;
    }
    case "switch":
      terminal(-15);
      terminal(15);
      if (o.closed) c.line(at(-12, 0), at(12, 0));
      else c.line(at(-12.4, 1.5), at(12, 15));
      return;
    case "lamp": {
      c.circle(o.mid, 13);
      const d = 13 * Math.SQRT1_2;
      c.line(at(-d, -d), at(d, d));
      c.line(at(-d, d), at(d, -d));
      return;
    }
    case "resistor":
      return box(20, 7.5);
    case "variableResistor":
      box(20, 7.5);
      return arrow(-15, -17, 15, 17);
    case "thermistor":
      box(20, 7.5);
      return c.path(poly([at(-23, -15), at(-14, -15), at(15, 15)]), [at(-23, -15), at(15, 15)], { width: 1.2 });
    case "ldr":
      box(20, 7.5);
      arrow(-17, 28, -6, 11);
      return arrow(-5, 28, 6, 11);
    case "diode":
    case "led": {
      // Conducts from the first point to the second.
      const tri = [at(-9, 9), at(9, 0), at(-9, -9)];
      c.path(poly(tri, true), tri);
      c.line(at(9, 9), at(9, -9), { width: 2 });
      c.line(at(-9, 0), at(9, 0));
      if (symbol === "led") {
        arrow(-3, 12, 6, 25);
        arrow(6, 10, 15, 23);
      }
      return;
    }
    case "fuse":
      box(20, 6);
      return c.line(at(-20, 0), at(20, 0));
    default:
      c.circle(o.mid, 13);
      c.letter(o.mid[0], o.mid[1], LETTER[symbol] ?? "", 14);
  }
}
