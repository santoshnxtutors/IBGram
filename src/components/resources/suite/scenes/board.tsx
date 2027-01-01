import { createElement, type ReactNode } from "react";

/**
 * A small drawing board in space: three numbers in, a picture out, no library and no canvas.
 * On the board `a` runs to the right, `b` towards the reader and `h` up, in true units and true angles.
 *
 * `b` towards the reader makes a left-handed frame: for a vector product to point the right way, a direction
 * that turns anticlockwise when seen from above has a negative `b`.
 */
export type Vec = readonly number[];
export type Turn = (p: Vec) => Vec;
export const C = { ink: "#0b1530", blue: "#1c47a8", top: "#8ccbee", leg: "#7fb6d8", red: "#c2410c", ok: "#0f7a6e", pencil: "#f0a93b", soft: "#41506b", lilac: "#7a4bc0", edge: "#3892c8", pale: "#8fa9dc", paleLilac: "#b9a0e0" } as const;
export const RAD = Math.PI / 180;

export const add = (p: Vec, q: Vec, k = 1): number[] => p.map((v, i) => v + k * q[i]);
const len = (v: Vec) => Math.hypot(...v);
export const unit = (v: Vec): number[] => v.map((x) => x / (len(v) || 1));

/** Turns: the table tips to the side, to the front, or goes round on the spot. */
export const rollB = (t: number): Turn => ([a, b, h]) => [a * Math.cos(t) - h * Math.sin(t), b, a * Math.sin(t) + h * Math.cos(t)];
export const rollA = (t: number): Turn => ([a, b, h]) => [a, b * Math.cos(t) - h * Math.sin(t), b * Math.sin(t) + h * Math.cos(t)];
export const spinH = (t: number): Turn => ([a, b, h]) => [a * Math.cos(t) - b * Math.sin(t), a * Math.sin(t) + b * Math.cos(t), h];
/** The same turn about a point instead of the middle. */
export const near = (c: Vec, turn: Turn): Turn => (p) => add(turn(add(p, c, -1)), c);

export type Look = { yaw?: number; tilt?: number; S?: number; cx?: number; cy?: number; turn?: Turn };
type Label = { it?: boolean; size?: number; anchor?: "start" | "middle" | "end" };
const r1 = (v: number) => Math.round(v * 10) / 10;

export class Board {
  readonly parts: ReactNode[] = [];
  private readonly look: Required<Look>;

  constructor(look: Look = {}) {
    this.look = { yaw: -0.3, tilt: 25, S: 46, cx: 240, cy: 196, turn: (p) => p, ...look };
  }

  /** Where a point of the board falls on the paper. */
  at(p: Vec): [number, number] {
    const { yaw, tilt, S, cx, cy, turn } = this.look;
    const [a, b, h] = turn(p);
    const [cs, sn, st, ct] = [Math.cos(yaw), Math.sin(yaw), Math.sin(tilt * RAD), Math.cos(tilt * RAD)];
    return [cx + S * (a * cs - b * sn), cy + S * ((a * sn + b * cs) * st - h * ct)];
  }

  /** Any SVG shape, in the order it is drawn. */
  put(tag: string, props: Record<string, unknown>, child?: ReactNode): this {
    this.parts.push(createElement(tag, { ...props, key: this.parts.length }, child));
    return this;
  }

  private flat(list: readonly Vec[]) {
    return list.map((p) => `${r1(p[0])},${r1(p[1])}`).join(" ");
  }

  line(p: Vec, q: Vec, stroke: string, width = 3, dash?: string): this {
    const [x, y] = this.at(p);
    const [u, v] = this.at(q);
    return this.put("line", { x1: r1(x), y1: r1(y), x2: r1(u), y2: r1(v), stroke, strokeWidth: width, strokeLinecap: "round", strokeDasharray: dash });
  }

  poly(list: readonly Vec[], fill: string = C.top, fillOpacity = 0.72, stroke: string = C.edge, width = 2, dash?: string): this {
    return this.put("polygon", { points: this.flat(list.map((p) => this.at(p))), fill, fillOpacity, stroke, strokeWidth: width, strokeLinejoin: "round", strokeDasharray: dash });
  }

  path(list: readonly Vec[], stroke: string, width = 2.5): this {
    return this.put("polyline", { points: this.flat(list.map((p) => this.at(p))), fill: "none", stroke, strokeWidth: width });
  }

  /** `short`: stops this far before the point, so a dot there stays whole. */
  arrow(p: Vec, q: Vec, colour: string, width = 4, short = 0): this {
    const a = this.at(p);
    const end = this.at(q);
    const L = Math.hypot(end[0] - a[0], end[1] - a[1]);
    if (L < 12) return this;
    const [x, y] = [(end[0] - a[0]) / L, (end[1] - a[1]) / L];
    const b = [end[0] - x * short, end[1] - y * short];
    this.put("line", { x1: r1(a[0]), y1: r1(a[1]), x2: r1(b[0] - x * 11), y2: r1(b[1] - y * 11), stroke: colour, strokeWidth: width, strokeLinecap: "round" });
    return this.put("polygon", { points: this.flat([b, [b[0] - x * 14 - y * 6.5, b[1] - y * 14 + x * 6.5], [b[0] - x * 14 + y * 6.5, b[1] - y * 14 - x * 6.5]]), fill: colour });
  }

  dot(p: Vec, fill: string = C.ink, r = 5): this {
    const [x, y] = this.at(p);
    return this.put("circle", { cx: r1(x), cy: r1(y), r, fill, stroke: "#fff", strokeWidth: r > 5 ? 2 : 1 });
  }

  /** A name beside a point, moved by `dx` and `dy` on the paper. */
  text(p: Vec, dx: number, dy: number, words: string, fill: string = C.ink, { it = true, size = 19, anchor = "start" }: Label = {}): this {
    const [x, y] = this.at(p);
    return this.put("text", { x: r1(x + dx), y: r1(y + dy), fontSize: size, fontWeight: 700, fill, textAnchor: anchor, fontStyle: it ? "italic" : undefined }, words);
  }

  /** The normal vector: a pencil that stands on the plane. */
  pencil(p: Vec, length = 3, opacity = 1, up: Vec = [0, 0, 1]): this {
    const on = (k: number) => this.at(add(p, up, k));
    const [a, b, n, t] = [on(0), on(length), on(length * 0.87), on(length * 0.955)];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [x, y] = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const off = (q: Vec, w: number) => [q[0] - y * w, q[1] + x * w];
    const bar = (from: Vec, to: Vec, w: number, fill: string) => this.put("polygon", { points: this.flat([off(from, w), off(to, w), off(to, -w), off(from, -w)]), fill, opacity });
    bar(a, n, 6, C.pencil);
    bar(a, n, 2, "#ffd38a");
    this.put("polygon", { points: this.flat([off(n, 6), b, off(n, -6)]), fill: "#f7dfbd", opacity });
    return this.put("polygon", { points: this.flat([off(t, 2.2), b, off(t, -2.2)]), fill: C.ink, opacity });
  }

  /** The mark of a right angle between the pencil at `p` and the direction `u` on the table. */
  right(p: Vec, u: Vec, colour: string = C.ok, r = 0.42): this {
    const e = unit(u);
    const q = (m: number, h: number) => [p[0] + e[0] * r * m, p[1] + e[1] * r * m, p[2] + r * h];
    return this.path([q(0, 1), q(1, 1), q(1, 0)], colour);
  }

  table(w = 3, d = 2.1, legs = true): this {
    const corners = [[-w, -d], [w, -d], [w, d], [-w, d]];
    if (legs) for (const [a, b] of corners) this.line([a * 0.93, b * 0.93, -0.05], [a * 0.93, b * 0.93, -2], C.leg, 7);
    return this.poly(corners.map(([a, b]) => [a, b, 0]));
  }
}
