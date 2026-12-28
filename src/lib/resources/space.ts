import { evaluate, MathsSyntaxError, parse } from "@/lib/studio/maths";

import { slidable, spell } from "./letters";
import { withParams } from "./room-graph";

/** Three-dimensional space for the maths lab: what the student types, how it is seen from any side, and how it meets. */
export type V3 = [number, number, number];
export type Thing =
  | { kind: "point"; name: string; at: V3 }
  | { kind: "vector"; name: string; from: V3; by: V3 }
  | { kind: "line"; name: string; at: V3; by: V3 }
  /** n · p = d */
  | { kind: "plane"; name: string; n: V3; d: number }
  | { kind: "surface"; name: string; f: (x: number, y: number) => number };

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const times = (k: number, a: V3): V3 => [k * a[0], k * a[1], k * a[2]];
export const minus = (a: V3, b: V3): V3 => add(a, times(-1, b));
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const size = (a: V3) => Math.hypot(...a);
const EPS = 1e-9;
const none = (a: V3) => size(a) < EPS;

/* ── Reading what is typed ─────────────────────────────────────────── */

const TRIPLE = String.raw`[(\[<]([^()\[\]<>]*,[^()\[\]<>]*,[^()\[\]<>]*)[)\]>]`;
const NAME = String.raw`(?:([A-Za-z][A-Za-z0-9₀-₉]*)\s*=?\s*)?`;
const POINT = new RegExp(`^${NAME}${TRIPLE}$`);
const VECTOR = new RegExp(String.raw`^${NAME}([\[<][^()\[\]<>]*[\]>])(?:\s*from\s*(${TRIPLE}))?$`, "i");
const LINE = new RegExp(String.raw`^${NAME}(${TRIPLE})\s*\+\s*[a-zA-Zλμ]\s*\*?\s*(${TRIPLE})$`);
const HELP = "Type a point (1, 2, 3), a vector [1, 2, 3], a line (1, 0, 2) + t(1, 1, 0), a plane 2x + y - z = 4, or a surface z = x^2 + y^2.";

export type Read = { thing: Thing; letters: string[] } | { error: string; letters: string[] };

export function readThing(text: string, values: Record<string, number>): Read | null {
  const line = text.trim().replace(/[−–—]/g, "-");
  if (!line) return null;
  const letters = new Set<string>();
  const number = (expr: string) => {
    const s = spell(expr);
    for (const l of slidable(s, "")) letters.add(l);
    return evaluate(parse(withParams(s, values)), 0);
  };
  const triple = (t: string) => {
    const v = t.replace(/^[(\[<]|[)\]>]$/g, "").split(",").map(number) as V3;
    if (v.some((n) => !Number.isFinite(n))) throw new MathsSyntaxError("One of these numbers has no value.");
    return v;
  };
  const done = (thing: Thing): Read => ({ thing, letters: [...letters].sort() });
  try {
    let m = LINE.exec(line);
    if (m) {
      const by = triple(m[4]);
      if (none(by)) throw new MathsSyntaxError("A line needs a direction that is not (0, 0, 0).");
      return done({ kind: "line", name: m[1] ?? "", at: triple(m[2]), by });
    }
    m = VECTOR.exec(line);
    if (m) return done({ kind: "vector", name: m[1] ?? "", by: triple(m[2]), from: m[3] ? triple(m[3]) : [0, 0, 0] });
    m = POINT.exec(line);
    if (m) return done({ kind: "point", name: m[1] ?? "", at: triple(m[2]) });
    const sides = line.split("=");
    if (sides.length !== 2 || sides.some((s) => !s.trim())) return { error: HELP, letters: [] };
    const [l, r] = sides.map((s) => spell(s));
    for (const x of slidable(`${l} ${r}`, "xyz")) letters.add(x);
    const at = (e: string, [x, y, z]: V3) => evaluate(parse(withParams(e, { ...values, x, y, z })), 0);
    const f = (p: V3) => at(l, p) - at(r, p);
    const d = f([0, 0, 0]);
    const n: V3 = [f([1, 0, 0]) - d, f([0, 1, 0]) - d, f([0, 0, 1]) - d];
    const flat = ([[2, 3, -1], [-3, 1.5, 2], [0.5, -2, 4]] as V3[]).every((p) => Math.abs(f(p) - d - dot(n, p)) < 1e-7 * (1 + Math.abs(d) + size(n)));
    if (flat) {
      if (none(n)) throw new MathsSyntaxError("There is no x, y or z left in this equation.");
      return done({ kind: "plane", name: "", n, d: -d });
    }
    const body = l.trim() === "z" && !/z/.test(r) ? r : r.trim() === "z" && !/z/.test(l) ? l : null;
    if (body === null) throw new MathsSyntaxError("For a curved surface, write z = … with only x and y on the other side.");
    at(body, [0, 0, 0]);
    return done({ kind: "surface", name: "", f: (x, y) => at(body, [x, y, 0]) });
  } catch (e) {
    return { error: e instanceof MathsSyntaxError ? e.message : HELP, letters: [...letters].sort() };
  }
}

/* ── Seeing it ─────────────────────────────────────────────────────── */

/** Where the viewer stands, in degrees: around the z-axis, and up from the floor. */
export type Eye = { turn: number; lift: number };
export const VIEWS = {
  "3D": { turn: 28, lift: 22 },
  Top: { turn: -90, lift: 90 },
  Bottom: { turn: -90, lift: -90 },
  Front: { turn: -90, lift: 0 },
  Side: { turn: 0, lift: 0 },
} as const satisfies Record<string, Eye>;
export type ViewName = keyof typeof VIEWS;

/** Across, up, and how near to the viewer. No perspective, so parallel lines stay parallel, as in an exam drawing. */
export function look({ turn, lift }: Eye): (p: V3) => V3 {
  const [a, b] = [(turn * Math.PI) / 180, (lift * Math.PI) / 180];
  const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
  return ([x, y, z]) => [-sa * x + ca * y, -sb * ca * x - sb * sa * y + cb * z, cb * ca * x + cb * sa * y + sb * z];
}

/** The part of a line inside the box, or null when it passes outside. */
export function lineInBox(at: V3, by: V3, s: number): [V3, V3] | null {
  let [from, to] = [-Infinity, Infinity];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(by[i]) < EPS) {
      if (Math.abs(at[i]) > s + EPS) return null;
      continue;
    }
    const [p, q] = [(-s - at[i]) / by[i], (s - at[i]) / by[i]];
    from = Math.max(from, Math.min(p, q));
    to = Math.min(to, Math.max(p, q));
  }
  return from < to ? [add(at, times(from, by)), add(at, times(to, by))] : null;
}

/** The corners of a plane inside the box, in order round its edge. */
export function planeInBox(n: V3, d: number, s: number): V3[] {
  const found: V3[] = [];
  for (let axis = 0; axis < 3; axis++)
    for (const u of [-s, s])
      for (const v of [-s, s]) {
        const p: V3 = [0, 0, 0];
        p[(axis + 1) % 3] = u;
        p[(axis + 2) % 3] = v;
        if (Math.abs(n[axis]) < EPS) continue;
        p[axis] = (d - dot(n, p)) / n[axis];
        if (Math.abs(p[axis]) <= s + EPS && !found.some((q) => size(minus(p, q)) < 1e-6)) found.push(p);
      }
  if (found.length < 3) return [];
  const mid = times(1 / found.length, found.reduce(add));
  const u = minus(found[0], mid);
  const v = cross(n, u);
  const angle = (p: V3) => Math.atan2(dot(minus(p, mid), v) / size(v), dot(minus(p, mid), u) / size(u));
  return found.sort((a, b) => angle(a) - angle(b));
}

/** A surface as small flat pieces, cut off cleanly at the floor and the ceiling of the box. */
export function surfaceInBox(f: (x: number, y: number) => number, s: number, steps = 26): V3[][] {
  const at = (i: number) => -s + (2 * s * i) / steps;
  const z = Array.from({ length: steps + 1 }, (_, i) => Array.from({ length: steps + 1 }, (_, j) => f(at(i), at(j))));
  const cut = (poly: V3[], keep: (p: V3) => number) =>
    poly.flatMap((p, i) => {
      const q = poly[(i + 1) % poly.length];
      const [a, b] = [keep(p), keep(q)];
      const mid = a * b < 0 ? [add(p, times(a / (a - b), minus(q, p)))] : [];
      return a >= 0 ? [p, ...mid] : mid;
    });
  const out: V3[][] = [];
  for (let i = 0; i < steps; i++)
    for (let j = 0; j < steps; j++) {
      const poly = ([[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const).map(([a, b]): V3 => [at(a), at(b), z[a][b]]);
      if (poly.some((p) => !Number.isFinite(p[2]))) continue;
      const shown = cut(cut(poly, (p) => s - p[2]), (p) => p[2] + s);
      if (shown.length > 2) out.push(shown);
    }
  return out;
}

/* ── What the picture says ─────────────────────────────────────────── */

const say = (n: number) => String(Number((Math.abs(n) < 1e-9 ? 0 : n).toPrecision(3))).replace("-", "−");
const spot = (p: V3) => `(${p.map(say).join(", ")})`;
const acute = (c: number) => (Math.acos(Math.min(1, Math.abs(c))) * 180) / Math.PI;

/** The one point on three planes, or null. */
export function threePlanes(p: [V3, number][]): V3 | null {
  const [[a, d], [b, e], [c, f]] = p;
  const det = dot(a, cross(b, c));
  if (Math.abs(det) < EPS) return null;
  return times(1 / det, add(add(times(d, cross(b, c)), times(e, cross(c, a))), times(f, cross(a, b))));
}

function pair(a: Thing, b: Thing): string | null {
  if (a.kind === "point" && b.kind === "point") return `the distance is ${say(size(minus(a.at, b.at)))}`;
  if (a.kind === "vector" && b.kind === "vector") {
    if (none(a.by) || none(b.by)) return null;
    const c = dot(a.by, b.by) / size(a.by) / size(b.by);
    return `scalar product ${say(dot(a.by, b.by))}, angle ${say((Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI)}°, vector product ${spot(cross(a.by, b.by))}`;
  }
  if (a.kind === "plane" && b.kind === "plane") {
    const along = cross(a.n, b.n);
    if (size(along) < EPS * size(a.n) * size(b.n) + EPS) return Math.abs(a.d * size(b.n) - Math.sign(dot(a.n, b.n)) * b.d * size(a.n)) < 1e-7 ? "they are the same plane" : "they are parallel and never meet";
    return `they meet in a line with direction ${spot(along)}, at an angle of ${say(acute(dot(a.n, b.n) / size(a.n) / size(b.n)))}°`;
  }
  if (a.kind === "line" && b.kind === "line") {
    const w = minus(b.at, a.at);
    const across = cross(a.by, b.by);
    if (size(across) < EPS * size(a.by) * size(b.by) + EPS) {
      const gap = size(cross(w, a.by)) / size(a.by);
      return gap < 1e-7 ? "they are the same line" : `they are parallel, ${say(gap)} apart`;
    }
    const gap = Math.abs(dot(w, across)) / size(across);
    if (gap > 1e-7) return `they are skew: they never meet and are not parallel. The shortest distance is ${say(gap)}`;
    return `they meet at ${spot(add(a.at, times(dot(cross(w, b.by), across) / dot(across, across), a.by)))}`;
  }
  const line = a.kind === "line" ? a : b.kind === "line" ? b : null;
  const plane = a.kind === "plane" ? a : b.kind === "plane" ? b : null;
  const point = a.kind === "point" ? a : b.kind === "point" ? b : null;
  if (line && plane) {
    const c = dot(line.by, plane.n);
    const left = plane.d - dot(plane.n, line.at);
    if (Math.abs(c) < EPS) return Math.abs(left) < 1e-7 ? "the line lies in the plane" : "the line is parallel to the plane and never meets it";
    return `they meet at ${spot(add(line.at, times(left / c, line.by)))}, at an angle of ${say(90 - acute(c / size(line.by) / size(plane.n)))}°`;
  }
  if (point && plane) return `the distance is ${say(Math.abs(dot(plane.n, point.at) - plane.d) / size(plane.n))}`;
  if (point && line) return `the distance is ${say(size(cross(minus(point.at, line.at), line.by)) / size(line.by))}`;
  return null;
}

/** Where a line through `at` along `by` crosses a plane, or null when it never does or always does. */
const crossing = (at: V3, by: V3, n: V3, d: number): V3 | null => (Math.abs(dot(by, n)) < EPS ? null : add(at, times((d - dot(n, at)) / dot(by, n), by)));

/** What to mark when the student asks how things meet: points, lines in common, and shortest gaps. */
export function meets(things: Thing[]): { points: V3[]; lines: { at: V3; by: V3 }[]; gaps: [V3, V3][] } {
  const out: ReturnType<typeof meets> = { points: [], lines: [], gaps: [] };
  const spotOn = (p: V3) => {
    if (!out.points.some((q) => size(minus(p, q)) < 1e-6)) out.points.push(p);
  };
  const gap = (p: V3, q: V3) => (size(minus(p, q)) < 1e-7 ? spotOn(p) : void out.gaps.push([p, q]));
  things.forEach((x, i) =>
    things.slice(i + 1).forEach((y) => {
      const has = (k: Thing["kind"]) => (x.kind === k ? x : y.kind === k ? y : null);
      const [line, plane, point] = [has("line"), has("plane"), has("point")];
      if (x.kind === "plane" && y.kind === "plane") {
        const by = cross(x.n, y.n);
        const at = none(by) ? null : threePlanes([[x.n, x.d], [y.n, y.d], [by, 0]]);
        if (at) out.lines.push({ at, by });
      } else if (x.kind === "line" && y.kind === "line") {
        const c = cross(x.by, y.by);
        // Each foot is where one line crosses the plane holding the other line and the common perpendicular.
        const p = crossing(x.at, x.by, cross(y.by, c), dot(cross(y.by, c), y.at));
        const q = crossing(y.at, y.by, cross(x.by, c), dot(cross(x.by, c), x.at));
        if (!none(c) && p && q) gap(p, q);
      } else if (line?.kind === "line" && plane?.kind === "plane") {
        const p = crossing(line.at, line.by, plane.n, plane.d);
        if (p) spotOn(p);
      } else if (point?.kind === "point" && plane?.kind === "plane") gap(point.at, crossing(point.at, plane.n, plane.n, plane.d) as V3);
      else if (point?.kind === "point" && line?.kind === "line") gap(point.at, crossing(line.at, line.by, line.by, dot(line.by, point.at)) as V3);
    }),
  );
  const planes = things.flatMap((t): [V3, number][] => (t.kind === "plane" ? [[t.n, t.d]] : []));
  const at = planes.length === 3 ? threePlanes(planes) : null;
  if (at) spotOn(at);
  return out;
}

/** Is a plane between this place and the viewer? `eye` points from the picture to the viewer. */
export function behind(p: V3, planes: { n: V3; d: number }[], eye: V3, s: number): boolean {
  return planes.some(({ n, d }) => {
    const q = crossing(p, eye, n, d);
    return !!q && dot(minus(q, p), eye) > 1e-6 && q.every((v) => Math.abs(v) <= s + 1e-6);
  });
}

/** Every pair the student has typed, by row number, and the three-plane case. */
export function facts(things: { n: number; thing: Thing }[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < things.length; i++)
    for (let j = i + 1; j < things.length; j++) {
      const s = pair(things[i].thing, things[j].thing);
      if (s) out.push(`${things[i].n} and ${things[j].n}: ${s}.`);
    }
  const planes = things.flatMap(({ n, thing }) => (thing.kind === "plane" ? [{ n, thing }] : []));
  if (planes.length === 3) {
    const at = threePlanes(planes.map(({ thing }) => [thing.n, thing.d]));
    out.push(`${planes.map((p) => p.n).join(", ")}: ${at ? `the three planes meet at one point, ${spot(at)}` : "the three planes do not meet at one single point"}.`);
  }
  return out;
}
