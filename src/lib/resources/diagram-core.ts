/**
 * What every diagram kind shares (see `./diagram`): limits, input checks, and
 * the SVG canvas with its label rules. The kinds themselves are drawn in
 * `./diagram` (network, plane, tree) and in one `./diagram-*` file per science
 * kind. Nothing here knows about a kind.
 */

export type DiagramWidth = "small" | "medium" | "large";
export type Pt = [number, number];
export type Common = { alt: string; caption?: string; width?: DiagramWidth };

export const DIAGRAM_LIMITS = {
  vertices: 60,
  edges: 300,
  elements: 300,
  /** fn and shade elements in one plane: each is sampled, so they cost the most. */
  curves: 12,
  /** diagrams in one piece of text (a stem, a part, a solution). */
  perText: 4,
  leaves: 40,
  depth: 4,
  children: 6,
  parallel: 4,
  polygon: 40,
  alt: 400,
  caption: 200,
  label: 40,
  text: 80,
  fn: 200,
  abs: 1e6,
} as const;

export const WIDTHS: Record<DiagramWidth, number> = { small: 300, medium: 440, large: 600 };
export const FS = 13; // base font size, user units (≈ px at full size)

export class DiagramError extends Error {}

/* ---------------------------------------------------------------- validation */

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= DIAGRAM_LIMITS.abs;
export const isPt = (v: unknown): v is Pt => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
export const isRange = (v: unknown): v is Pt => isPt(v) && v[1] - v[0] >= 1e-6;

export type Say = (message: string) => void;

export function textCheck(v: unknown, name: string, max: number, say: Say, required = false): void {
  if (v === undefined || v === null) {
    if (required) say(`${name} is required`);
    return;
  }
  if (typeof v !== "string") return say(`${name} must be text`);
  if (required && !v.trim()) return say(`${name} is empty`);
  if (v.length > max) say(`${name} is over ${max} characters`);
  if (v.includes("$")) say(`${name} is plain text: no $…$ (write θ, x^2, x_1)`);
  if (/[\u0000-\u0008\u000b-\u001f]/.test(v)) say(`${name} has control characters`);
}

export function unknownKeys(o: Record<string, unknown>, allowed: string[], name: string, say: Say): void {
  for (const key of Object.keys(o)) if (!allowed.includes(key)) say(`${name}: unknown field "${key}"`);
}

export const COMMON = ["kind", "alt", "caption", "width"];

export const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];

/* -------------------------------------------------------------- SVG building */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** Two decimals, never -0, never NaN in the output. */
export function n(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) || r === 0 ? "0" : String(r);
}

type Seg = { text: string; italic: boolean; script: "" | "sub" | "sup" };

/** "x_1^2 + θ" as runs: single letters italic, _ and ^ as sub/superscripts ({…} for more than one run). */
function labelRuns(text: string): Seg[] {
  const runs: Seg[] = [];
  const plain = (s: string, script: Seg["script"]) => {
    // π stays upright (a constant); other single letters, Latin or Greek, are italic variables.
    // A single letter that is a unit stays upright: "°C", "1.8 m", "time / s", "V / V", "time (s)".
    for (const m of s.matchAll(/[A-Za-zα-ορ-ωϑϕ]+|[^A-Za-zα-ορ-ωϑϕ]+/g)) {
      const t = m[0];
      const at = m.index ?? 0;
      const before = s.slice(0, at);
      const after = s.slice(at + t.length);
      const abbreviation = /^\.[a-z]\./.test(after) || (/[a-z]\.$/.test(before) && after.startsWith(".")); // "d.c.", "a.c."
      const unit = abbreviation || /°\s*$|\d\s+$|\/\s*$/.test(before) || (/(^|\s)\($/.test(before) && /^\)/.test(after));
      runs.push({ text: t, italic: /^[A-Za-zα-ορ-ωϑϕ]$/.test(t) && !unit, script });
    }
  };
  let i = 0;
  let buf = "";
  while (i < text.length) {
    const c = text[i];
    if ((c === "_" || c === "^") && i + 1 < text.length) {
      let body = "";
      let j = i + 1;
      if (text[j] === "{") {
        const close = text.indexOf("}", j);
        if (close > j) {
          body = text.slice(j + 1, close);
          j = close + 1;
        }
      } else {
        const m = (c === "^" ? /^-?[A-Za-z0-9.]+|^[^\s]/ : /^[A-Za-z0-9]+/).exec(text.slice(j));
        if (m) {
          body = m[0];
          j += m[0].length;
        }
      }
      if (body) {
        plain(buf, "");
        buf = "";
        plain(body, c === "_" ? "sub" : "sup");
        i = j;
        continue;
      }
    }
    buf += c;
    i += 1;
  }
  plain(buf, "");
  return runs;
}

export function textWidth(text: string, fs = FS): number {
  return labelRuns(text).reduce((w, r) => w + [...r.text].length * (r.script ? 0.42 : 0.58) * fs, 0);
}

function spans(text: string, fs: number): string {
  let out = "";
  let shift = 0;
  for (const run of labelRuns(text)) {
    const target = run.script === "sub" ? 0.3 * fs : run.script === "sup" ? -0.42 * fs : 0;
    const attrs =
      (target !== shift ? ` dy="${n(target - shift)}"` : "") +
      (run.script ? ` font-size="${n(fs * 0.72)}"` : "") +
      (run.italic ? ' font-style="italic"' : "");
    shift = target;
    out += attrs ? `<tspan${attrs}>${esc(run.text)}</tspan>` : esc(run.text);
  }
  return out;
}

type Anchor = "start" | "middle" | "end";
export type StrokeOpts = { width?: number; dashed?: boolean; opacity?: number; fill?: string; fillOpacity?: number; cls?: string };

/** A paper-coloured edge round the letters. */
const CLEAR = 'stroke-width="2" style="stroke:var(--ac-surface,#fff);paint-order:stroke"';

/** left, top, right, bottom */
export type Box = [number, number, number, number];

/** Collects SVG parts and the box they cover, so the viewBox always fits every label. */
export class Canvas {
  private parts: string[] = [];
  private x0 = Infinity;
  private y0 = Infinity;
  private x1 = -Infinity;
  private y1 = -Infinity;
  /** The box of every label drawn so far, for `Labels`. */
  readonly texts: Box[] = [];

  include(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.x0 = Math.min(this.x0, x);
    this.y0 = Math.min(this.y0, y);
    this.x1 = Math.max(this.x1, x);
    this.y1 = Math.max(this.y1, y);
  }

  private stroke(o: StrokeOpts): string {
    return (
      (o.width !== undefined ? ` stroke-width="${n(o.width)}"` : "") +
      (o.dashed ? ' stroke-dasharray="6 4"' : "") +
      (o.opacity !== undefined ? ` stroke-opacity="${n(o.opacity)}"` : "") +
      (o.fill ? ` fill="${o.fill}"` : "") +
      (o.fillOpacity !== undefined ? ` fill-opacity="${n(o.fillOpacity)}"` : "") +
      (o.cls ? ` class="${o.cls}"` : "")
    );
  }

  line(a: Pt, b: Pt, o: StrokeOpts = {}): void {
    this.include(...a);
    this.include(...b);
    this.parts.push(`<line x1="${n(a[0])}" y1="${n(a[1])}" x2="${n(b[0])}" y2="${n(b[1])}"${this.stroke(o)}/>`);
  }

  path(d: string, covers: Pt[], o: StrokeOpts = {}): void {
    if (!d) return;
    for (const p of covers) this.include(...p);
    this.parts.push(`<path d="${d}"${this.stroke(o)}/>`);
  }

  circle(c: Pt, r: number, o: StrokeOpts = {}, style = ""): void {
    this.include(c[0] - r, c[1] - r);
    this.include(c[0] + r, c[1] + r);
    this.parts.push(`<circle cx="${n(c[0])}" cy="${n(c[1])}" r="${n(r)}"${this.stroke(o)}${style ? ` style="${style}"` : ""}/>`);
  }

  ellipse(c: Pt, rx: number, ry: number, o: StrokeOpts = {}): void {
    this.include(c[0] - rx, c[1] - ry);
    this.include(c[0] + rx, c[1] + ry);
    this.parts.push(`<ellipse cx="${n(c[0])}" cy="${n(c[1])}" rx="${n(rx)}" ry="${n(ry)}"${this.stroke(o)}/>`);
  }

  /** Text centred vertically on y. `clear`: a paper-coloured edge, so lines behind it do not touch the letters. */
  text(x: number, y: number, label: string, anchor: Anchor = "middle", fs = FS, clear = false): void {
    if (!label) return;
    const w = textWidth(label, fs);
    const left = anchor === "start" ? x : anchor === "middle" ? x - w / 2 : x - w;
    this.include(left, y - fs * 0.7);
    this.include(left + w, y + fs * 0.7);
    this.texts.push([left, y - fs * 0.6, left + w, y + fs * 0.6]);
    const size = fs !== FS ? ` font-size="${n(fs)}"` : "";
    const a = anchor !== "start" ? ` text-anchor="${anchor}"` : "";
    this.parts.push(`<text x="${n(x)}" y="${n(y + fs * 0.35)}"${a}${size} fill="currentColor" ${clear ? CLEAR : 'stroke="none"'}>${spans(label, fs)}</text>`);
  }

  /** An upright sign or letter that belongs to a symbol (the A of an ammeter, a pole's N), never an italic variable. */
  letter(x: number, y: number, sign: string, fs = FS, clear = false): void {
    const w = [...sign].length * 0.62 * fs;
    this.include(x - w / 2, y - fs * 0.6);
    this.include(x + w / 2, y + fs * 0.6);
    this.texts.push([x - w / 2, y - fs * 0.5, x + w / 2, y + fs * 0.5]);
    this.parts.push(`<text x="${n(x)}" y="${n(y + fs * 0.35)}" text-anchor="middle"${fs !== FS ? ` font-size="${n(fs)}"` : ""} fill="currentColor" ${clear ? CLEAR : 'stroke="none"'}>${esc(sign)}</text>`);
  }

  /**
   * A label beside a point, pushed along `dir` (unit) until its box clears
   * the point by `gap`: a weight never sits on its edge.
   */
  labelAt(p: Pt, dir: Pt, label: string, gap = 4, fs = FS): void {
    const w = textWidth(label, fs);
    const d = gap + Math.abs(dir[0]) * (w / 2) + Math.abs(dir[1]) * (fs * 0.55);
    this.text(p[0] + dir[0] * d, p[1] + dir[1] * d, label, "middle", fs);
  }

  arrowHead(tip: Pt, from: Pt, size = 9): void {
    const d = unit([tip[0] - from[0], tip[1] - from[1]]);
    const back: Pt = [tip[0] - d[0] * size, tip[1] - d[1] * size];
    const half = size * 0.45;
    const a: Pt = [back[0] - d[1] * half, back[1] + d[0] * half];
    const b: Pt = [back[0] + d[1] * half, back[1] - d[0] * half];
    this.path(`M${n(tip[0])} ${n(tip[1])}L${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}Z`, [tip, a, b], { fill: "currentColor", width: 1 });
  }

  /** The alt text is an aria-label, not a <title>: browsers show a title as a tooltip, and it can hold values the student must read. */
  svg(alt: string, maxWidth: number): string {
    if (!Number.isFinite(this.x0)) {
      this.include(0, 0);
      this.include(100, 60);
    }
    const m = 6;
    const x = this.x0 - m;
    const y = this.y0 - m;
    const w = Math.min(1600, this.x1 - this.x0 + 2 * m);
    const h = Math.min(1600, this.y1 - this.y0 + 2 * m);
    const max = Math.round(Math.min(w, maxWidth + 120));
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}" width="100%" style="max-width:${max}px" ` +
      `role="img" aria-label="${esc(alt)}" font-size="${FS}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">` +
      `${this.parts.join("")}</svg>`
    );
  }
}

export const unit = (v: Pt): Pt => {
  const len = Math.hypot(v[0], v[1]);
  return len > 1e-9 ? [v[0] / len, v[1] / len] : [0, -1];
};
export const rotate = (v: Pt, a: number): Pt => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];
export const add = (a: Pt, b: Pt, k = 1): Pt => [a[0] + b[0] * k, a[1] + b[1] * k];
export const poly = (pts: Pt[], close = false) => (pts.length ? pts.map((p, i) => `${i ? "L" : "M"}${n(p[0])} ${n(p[1])}`).join("") + (close ? "Z" : "") : "");

export const COMPASS: Record<string, Pt> = {
  n: [0, -1],
  s: [0, 1],
  e: [1, 0],
  w: [-1, 0],
  ne: [0.7071, -0.7071],
  nw: [-0.7071, -0.7071],
  se: [0.7071, 0.7071],
  sw: [-0.7071, 0.7071],
};
export const POSITIONS = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/** Where a label may go: beside `at`, pushed along `dir` until it clears it by `gap`. A zero `dir` centres it on `at`. */
export type Spot = { at: Pt; dir: Pt; gap?: number };

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** True when segment ab passes through the box. */
function crosses(a: Pt, b: Pt, box: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [a[0] - b[0], a[0] - box[0]],
    [b[0] - a[0], box[2] - a[0]],
    [a[1] - b[1], a[1] - box[1]],
    [b[1] - a[1], box[3] - a[1]],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Labels that keep off the drawing: the kinds say what is drawn where, then
 * each label takes the first of its spots that touches nothing, or the one
 * that touches least. Labels are drawn last, in the order they were asked for.
 */
export class Labels {
  private boxes: Box[] = [];
  private lines: [Pt, Pt][] = [];
  private waiting: { text: string; spots: Spot[]; fs: number; upright: boolean }[] = [];

  constructor(private canvas: Canvas) {}

  /** Something labels must stay off: a symbol, an arrow head. */
  block(box: Box): void {
    this.boxes.push(box);
  }

  /** A line labels should stay off. */
  line(a: Pt, b: Pt): void {
    this.lines.push([a, b]);
  }

  put(text: string | undefined, spots: Spot[], fs = FS, upright = false): void {
    if (text?.trim()) this.waiting.push({ text, spots, fs, upright });
  }

  flush(): void {
    for (const { text, spots, fs, upright } of this.waiting) {
      const w = textWidth(text, fs);
      const h = fs * 1.2;
      let best: { x: number; y: number; cost: number } | null = null;
      for (const { at, dir, gap = 5 } of spots) {
        const push = dir[0] === 0 && dir[1] === 0 ? 0 : gap + Math.abs(dir[0]) * (w / 2) + Math.abs(dir[1]) * (h / 2);
        const [x, y] = add(at, dir, push);
        const box: Box = [x - w / 2 - 1, y - h / 2, x + w / 2 + 1, y + h / 2];
        const cost =
          4 * this.canvas.texts.filter((b) => overlaps(box, b)).length +
          3 * this.boxes.filter((b) => overlaps(box, b)).length +
          this.lines.filter(([a, b]) => crosses(a, b, box)).length;
        if (!best || cost < best.cost) best = { x, y, cost };
        if (cost === 0) break;
      }
      if (best && upright) this.canvas.letter(best.x, best.y, text, fs, true);
      else if (best) this.canvas.text(best.x, best.y, text, "middle", fs, true);
    }
    this.waiting = [];
  }
}

/** An angle at `o` between the directions of `pf` and `pt` (screen points): an arc, or the square mark, with its label on the bisector. */
export function drawAngle(c: Canvas, o: Pt, pf: Pt, pt: Pt, label?: string, right?: boolean): void {
  const u = unit([pf[0] - o[0], pf[1] - o[1]]);
  const v = unit([pt[0] - o[0], pt[1] - o[1]]);
  const arm = Math.min(Math.hypot(pf[0] - o[0], pf[1] - o[1]), Math.hypot(pt[0] - o[0], pt[1] - o[1]));
  let bis = unit([u[0] + v[0], u[1] + v[1]]);
  if (Math.hypot(u[0] + v[0], u[1] + v[1]) < 1e-6) bis = [u[1], -u[0]];
  let rad: number;
  if (right) {
    const s = Math.max(5, Math.min(11, arm * 0.3));
    const p1 = add(o, u, s);
    const p3 = add(o, v, s);
    c.path(poly([p1, add(p1, v, s), p3]), [p1, p3], { width: 1.2 });
    rad = s * 1.45;
  } else {
    rad = Math.max(9, Math.min(22, arm * 0.35));
    const s = add(o, u, rad);
    const e = add(o, v, rad);
    const turn = u[0] * v[1] - u[1] * v[0];
    c.path(`M${n(s[0])} ${n(s[1])}A${n(rad)} ${n(rad)} 0 0 ${turn > 0 ? 1 : 0} ${n(e[0])} ${n(e[1])}`, [s, e, add(o, bis, rad)], { width: 1.2 });
  }
  if (label) {
    // A narrow angle pushes its label out along the bisector until it clears both arms.
    const half = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]))) / 2;
    const clear = (textWidth(label) / 2 + 4) / Math.max(0.05, Math.sin(half));
    const reach = Math.min(Math.max(rad + 3, clear - FS * 0.55), Math.max(rad + 3, arm * 0.8));
    c.labelAt(add(o, bis, reach), bis, label, 3);
  }
}
