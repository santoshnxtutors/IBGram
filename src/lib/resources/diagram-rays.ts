import {
  add,
  type Canvas,
  COMMON,
  COMPASS,
  type Common,
  DIAGRAM_LIMITS,
  drawAngle,
  isNum,
  isObj,
  isPt,
  isRange,
  Labels,
  n,
  poly,
  POSITIONS,
  type Pt,
  same,
  type Say,
  type Spot,
  textCheck,
  unit,
  unknownKeys,
} from "./diagram-core";

/**
 * The "rays" kind: ray and wave pictures. The author gives every point; no
 * angle, image or refracted ray is ever worked out here, so a figure cannot
 * give away more than the author drew. Positions use maths axes (y goes up),
 * with one unit the same length both ways.
 */

type Side = "above" | "below" | "left" | "right";
type Labelled = { label?: string };
type Straight = { from: Pt; to: Pt; count: number; length: number };
type Circular = { at: Pt; r: number[]; from?: number; to?: number };

export type RaysElement =
  | ({ ray: Pt[]; dashed?: boolean; arrows?: boolean; labels?: string[] } & Labelled)
  | ({ mirror: [Pt, Pt]; back?: Side } & Labelled)
  | { lens: { at: Pt; type: "converging" | "diverging"; height: number; style?: "shape" | "arrows"; label?: string } }
  | ({ axis: [Pt, Pt]; dashed?: boolean } & Labelled)
  | ({ point: Pt; pos?: string } & Labelled)
  | ({ block: Pt[] } & Labelled)
  | ({ prism: [Pt, Pt, Pt] } & Labelled)
  | { boundary: [Pt, Pt]; labels?: string[] }
  | ({ normal: [Pt, Pt] } & Labelled)
  | { angle: { at: Pt; from: Pt; to: Pt; label?: string; right?: boolean } }
  | ({ object: [Pt, Pt]; dashed?: boolean } & Labelled)
  | ({ image: [Pt, Pt]; dashed?: boolean } & Labelled)
  | { wavefronts: [Pt, Pt][] | Straight | Circular }
  | ({ wall: [Pt, Pt] } & Labelled)
  | ({ distance: [Pt, Pt] } & Labelled)
  | { text: { at: Pt; value: string } };

export type RaysSpec = Common & { kind: "rays"; elements: RaysElement[]; grid?: boolean | number; xRange?: Pt; yRange?: Pt };

const LIMITS = { elements: 80, ray: 12, fronts: 30, grid: 60 };

/** The fields each element takes beside its own. */
const ELEMENTS: Record<string, string[]> = {
  ray: ["label", "labels", "dashed", "arrows"],
  mirror: ["label", "back"],
  lens: [],
  axis: ["label", "dashed"],
  point: ["label", "pos"],
  block: ["label"],
  prism: ["label"],
  boundary: ["labels"],
  normal: ["label"],
  angle: [],
  object: ["label", "dashed"],
  image: ["label", "dashed"],
  wavefronts: [],
  wall: ["label"],
  distance: ["label"],
  text: [],
};

/* ------------------------------------------------------------------- checks */

const isLine = (v: unknown): v is [Pt, Pt] => Array.isArray(v) && v.length === 2 && isPt(v[0]) && isPt(v[1]) && !same(v[0], v[1]);

export function raysErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "elements", "grid", "xRange", "yRange"], "rays", say);
  for (const r of ["xRange", "yRange"] as const) if (raw[r] !== undefined && !isRange(raw[r])) say(`${r} is [low, high] with numbers`);
  if (raw.grid !== undefined && typeof raw.grid !== "boolean" && !(isNum(raw.grid) && raw.grid > 0)) say("grid is true, false or the size of a square");
  const elements = raw.elements;
  if (!Array.isArray(elements) || elements.length === 0) return say("elements: list at least one element");
  if (elements.length > LIMITS.elements) return say(`more than ${LIMITS.elements} elements`);
  let ok = true;
  const fail: Say = (m) => {
    ok = false;
    say(m);
  };
  elements.forEach((el, i) => {
    if (!isObj(el)) return fail(`element ${i + 1} must be an object`);
    const kinds = Object.keys(el).filter((k) => Object.hasOwn(ELEMENTS, k));
    if (kinds.length === 0) return fail(`element ${i + 1}: unknown element (use ${Object.keys(ELEMENTS).join(", ")})`);
    if (kinds.length > 1) return fail(`element ${i + 1}: one of ${kinds.join(", ")} per element`);
    const name = `element ${i + 1} (${kinds[0]})`;
    unknownKeys(el, [kinds[0], ...ELEMENTS[kinds[0]]], name, fail);
    elementErrors(kinds[0], el, (m) => fail(`${name}: ${m}`));
  });
  if (!ok || !raw.grid) return;
  const step = raw.grid === true ? 1 : (raw.grid as number);
  const [x0, x1, y0, y1] = extent(raw as unknown as RaysSpec);
  if ((x1 - x0) / step > LIMITS.grid || (y1 - y0) / step > LIMITS.grid) say(`grid squares are too small: more than ${LIMITS.grid} across`);
}

function elementErrors(kind: string, el: Record<string, unknown>, say: Say): void {
  const label = (v: unknown, name = "label") => textCheck(v, name, DIAGRAM_LIMITS.label, say);
  const labelList = (v: unknown, max: number) => {
    if (v === undefined) return;
    if (!Array.isArray(v) || v.length > max) say(`labels is a list of up to ${max} labels ("" to skip one)`);
    else v.forEach((l, i) => label(l, `labels[${i}]`));
  };
  const bool = (name: string) => el[name] !== undefined && typeof el[name] !== "boolean" && say(`${name} is true or false`);
  const v = el[kind];
  label(el.label);
  bool("dashed");
  switch (kind) {
    case "ray":
      if (!Array.isArray(v) || v.length < 2 || v.length > LIMITS.ray || !v.every(isPt)) return say(`ray is 2–${LIMITS.ray} points [[x, y], …] in the order the light travels`);
      if (v.some((p, i) => i > 0 && same(p, v[i - 1]))) say("two points next to each other are the same");
      bool("arrows");
      if (el.label !== undefined && el.labels !== undefined) say("use label or labels, not both");
      return labelList(el.labels, v.length - 1);
    case "mirror":
      if (!isLine(v)) break;
      if (el.back !== undefined) {
        const sides = v[0][0] === v[1][0] ? ["left", "right"] : v[0][1] === v[1][1] ? ["above", "below"] : ["above", "below", "left", "right"];
        if (!sides.includes(el.back as string)) say(`back is ${sides.map((s) => `"${s}"`).join(" or ")} here`);
      }
      return;
    case "axis":
    case "normal":
    case "object":
    case "image":
    case "wall":
    case "distance":
    case "boundary":
      if (!isLine(v)) break;
      return labelList(el.labels, 2);
    case "point":
      if (!isPt(v)) say("point is [x, y] with numbers");
      if (el.pos !== undefined && !POSITIONS.includes(el.pos as string)) say(`pos is one of ${POSITIONS.join(", ")}`);
      return;
    case "block":
      if (!Array.isArray(v) || (v.length !== 2 && v.length !== 4) || !v.every(isPt)) return say("block is two opposite corners [[x, y], [x, y]], or four corners in order");
      if (v.length === 2 && (v[0][0] === v[1][0] || v[0][1] === v[1][1])) say("the two corners must be opposite: different x and different y");
      return;
    case "prism":
      if (!Array.isArray(v) || v.length !== 3 || !v.every(isPt)) say("prism is three corners [[x, y], [x, y], [x, y]]");
      return;
    case "lens":
      if (!isObj(v)) return say('write {"lens": {"at": [0, 0], "type": "converging", "height": 4}}');
      unknownKeys(v, ["at", "type", "height", "style", "label"], "lens", say);
      if (!isPt(v.at)) say("at is [x, y] with numbers");
      if (v.type !== "converging" && v.type !== "diverging") say('type is "converging" or "diverging"');
      if (!isNum(v.height) || v.height <= 0) say("height is a positive number");
      if (v.style !== undefined && v.style !== "shape" && v.style !== "arrows") say('style is "shape" or "arrows"');
      return label(v.label);
    case "angle":
      if (!isObj(v)) return say('write {"angle": {"at": [0, 0], "from": [1, 0], "to": [1, 1], "label": "30°"}}');
      unknownKeys(v, ["at", "from", "to", "label", "right"], "angle", say);
      for (const p of ["at", "from", "to"]) if (!isPt(v[p])) say(`${p} is [x, y] with numbers`);
      if (isPt(v.at) && ((isPt(v.from) && same(v.from, v.at)) || (isPt(v.to) && same(v.to, v.at)))) say("from and to must differ from at");
      if (v.right !== undefined && typeof v.right !== "boolean") say("right is true or false");
      return label(v.label);
    case "wavefronts":
      return wavefrontErrors(v, say);
    case "text":
      if (!isObj(v)) return say('write {"text": {"at": [0, 0], "value": "air"}}');
      unknownKeys(v, ["at", "value"], "text", say);
      if (!isPt(v.at)) say("at is [x, y] with numbers");
      return textCheck(v.value, "value", DIAGRAM_LIMITS.text, say, true);
  }
  say(`${kind} is [[x1, y1], [x2, y2]]: two different points`);
}

function wavefrontErrors(v: unknown, say: Say): void {
  if (Array.isArray(v)) {
    if (v.length === 0 || v.length > LIMITS.fronts) return say(`list 1–${LIMITS.fronts} wavefronts`);
    v.forEach((line, i) => !isLine(line) && say(`wavefront ${i + 1} is [[x1, y1], [x2, y2]]: two different points`));
    return;
  }
  if (!isObj(v)) return say("write a list of lines, {from, to, count, length} for straight wavefronts, or {at, r} for circular ones");
  if ("at" in v) {
    unknownKeys(v, ["at", "r", "from", "to"], "wavefronts", say);
    if (!isPt(v.at)) say("at is [x, y] with numbers");
    if (!Array.isArray(v.r) || v.r.length === 0 || v.r.length > LIMITS.fronts || !v.r.every((r) => isNum(r) && r > 0)) say(`r is a list of 1–${LIMITS.fronts} positive radii`);
    if ((v.from === undefined) !== (v.to === undefined)) return say("give both from and to (degrees), or neither for full circles");
    if (v.from === undefined) return;
    if (!isNum(v.from) || !isNum(v.to)) return say("from and to are angles in degrees");
    if (v.to <= v.from || v.to - v.from >= 360) say("from must be less than to, by less than 360 degrees");
    return;
  }
  unknownKeys(v, ["from", "to", "count", "length"], "wavefronts", say);
  if (!isPt(v.from) || !isPt(v.to) || same(v.from, v.to)) say("from and to are two different points on the line of travel");
  if (!isNum(v.count) || !Number.isInteger(v.count) || v.count < 2 || v.count > LIMITS.fronts) say(`count is a whole number from 2 to ${LIMITS.fronts}`);
  if (!isNum(v.length) || v.length <= 0) say("length is a positive number");
}

/* ------------------------------------------------------------------ drawing */

const isCircular = (w: [Pt, Pt][] | Straight | Circular): w is Circular => !Array.isArray(w) && "at" in w;

/** Straight wavefronts as lines: given one by one, or evenly spaced and square to the line of travel. */
function frontLines(w: [Pt, Pt][] | Straight): [Pt, Pt][] {
  if (Array.isArray(w)) return w;
  const d = unit([w.to[0] - w.from[0], w.to[1] - w.from[1]]);
  const across: Pt = [-d[1], d[0]];
  return Array.from({ length: w.count }, (_, i) => {
    const t = i / (w.count - 1);
    const p: Pt = [w.from[0] + (w.to[0] - w.from[0]) * t, w.from[1] + (w.to[1] - w.from[1]) * t];
    return [add(p, across, w.length / 2), add(p, across, -w.length / 2)];
  });
}

const onCircle = (at: Pt, r: number, degrees: number): Pt => [at[0] + r * Math.cos((degrees * Math.PI) / 180), at[1] + r * Math.sin((degrees * Math.PI) / 180)];

/** Four corners of a block given by two opposite ones. */
const corners = (b: Pt[]): Pt[] => (b.length === 4 ? b : [b[0], [b[1][0], b[0][1]], b[1], [b[0][0], b[1][1]]]);

/** Every point the elements reach, in the author's units. */
function pointsOf(el: RaysElement): Pt[] {
  if ("ray" in el) return el.ray;
  if ("mirror" in el) return el.mirror;
  if ("lens" in el) return [add(el.lens.at, [0, el.lens.height / 2]), add(el.lens.at, [0, -el.lens.height / 2])];
  if ("axis" in el) return el.axis;
  if ("point" in el) return [el.point];
  if ("block" in el) return corners(el.block);
  if ("prism" in el) return el.prism;
  if ("boundary" in el) return el.boundary;
  if ("normal" in el) return el.normal;
  if ("angle" in el) return [el.angle.at];
  if ("object" in el) return el.object;
  if ("image" in el) return el.image;
  if ("wall" in el) return el.wall;
  if ("distance" in el) return el.distance;
  if ("text" in el) return [el.text.at];
  const w = el.wavefronts;
  if (!isCircular(w)) return frontLines(w).flat();
  const from = w.from ?? 0;
  const to = w.to ?? 360;
  const turns = Array.from({ length: 25 }, (_, i) => from + ((to - from) * i) / 24);
  return w.r.flatMap((r) => turns.map((a) => onCircle(w.at, r, a)));
}

/** [x0, x1, y0, y1]: the elements, stretched to xRange / yRange where given and out to whole grid squares. */
function extent(spec: RaysSpec): [number, number, number, number] {
  const all = spec.elements.flatMap(pointsOf);
  const xs = [...all.map((p) => p[0]), ...(spec.xRange ?? [])];
  const ys = [...all.map((p) => p[1]), ...(spec.yRange ?? [])];
  const box: [number, number, number, number] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (!spec.grid) return box;
  const step = spec.grid === true ? 1 : spec.grid;
  const down = (v: number) => Math.floor(v / step + 1e-9) * step;
  const up = (v: number) => Math.ceil(v / step - 1e-9) * step;
  return [down(box[0]), up(box[1]), down(box[2]), up(box[3])];
}

const BESIDE: Pt[] = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
  [0.7071, -0.7071],
  [-0.7071, -0.7071],
  [0.7071, 0.7071],
  [-0.7071, 0.7071],
];
const VIEW: Record<Side, Pt> = { above: [0, -1], below: [0, 1], left: [-1, 0], right: [1, 0] };

/** Places beside a line, on either side, the middle first. */
function alongLine(a: Pt, b: Pt, steps = [0.5, 0.35, 0.65, 0.2, 0.8], gap = 5): Spot[] {
  const d = unit([b[0] - a[0], b[1] - a[1]]);
  let normal: Pt = [d[1], -d[0]];
  if (normal[1] > 0 || (normal[1] === 0 && normal[0] < 0)) normal = [-normal[0], -normal[1]];
  return steps.flatMap((t) => {
    const at: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return [
      { at, dir: normal, gap },
      { at, dir: [-normal[0], -normal[1]] as Pt, gap },
    ];
  });
}

export function drawRays(spec: RaysSpec, W: number, c: Canvas): void {
  const [x0, x1, y0, y1] = extent(spec);
  const k = Math.min(x1 > x0 ? W / (x1 - x0) : Infinity, y1 > y0 ? (W * 0.9) / (y1 - y0) : Infinity);
  const scale = Number.isFinite(k) ? k : 1;
  const S = (p: Pt): Pt => [(p[0] - x0) * scale, (y1 - p[1]) * scale];
  const labels = new Labels(c);
  const line = (a: Pt, b: Pt, o: Parameters<Canvas["line"]>[2] = {}) => {
    c.line(a, b, o);
    labels.line(a, b);
  };
  const each = <K extends string>(key: K, draw: (el: Extract<RaysElement, Record<K, unknown>>) => void) => {
    for (const el of spec.elements) if (key in el) draw(el as Extract<RaysElement, Record<K, unknown>>);
  };

  if (spec.grid) {
    const step = spec.grid === true ? 1 : spec.grid;
    let d = "";
    for (let i = 0; x0 + i * step <= x1 + step * 1e-6; i += 1) d += `M${n(i * step * scale)} 0V${n((y1 - y0) * scale)}`;
    for (let i = 0; y0 + i * step <= y1 + step * 1e-6; i += 1) d += `M0 ${n(i * step * scale)}H${n((x1 - x0) * scale)}`;
    c.path(d, [], { width: 1, opacity: 0.2 });
  }
  if (spec.grid || spec.xRange || spec.yRange) {
    c.include(0, 0);
    c.include((x1 - x0) * scale, (y1 - y0) * scale);
  }

  // Glass first, so rays run over it.
  each("block", (el) => {
    const pts = corners(el.block).map(S);
    c.path(poly(pts, true), pts, { fill: "currentColor", fillOpacity: 0.07 });
    solid(pts, el.label);
  });
  each("prism", (el) => {
    const pts = el.prism.map(S);
    c.path(poly(pts, true), pts, { fill: "currentColor", fillOpacity: 0.07 });
    solid(pts, el.label);
  });
  function solid(pts: Pt[], label?: string): void {
    pts.forEach((p, i) => labels.line(p, pts[(i + 1) % pts.length]));
    const mid: Pt = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    const inside = pts.map((p) => ({ at: add(p, [mid[0] - p[0], mid[1] - p[1]], 0.45), dir: [0, 0] as Pt }));
    labels.put(label, [{ at: mid, dir: [0, 0] }, ...inside, ...pts.flatMap((p, i) => alongLine(p, pts[(i + 1) % pts.length], [0.5]))]);
  }
  each("lens", (el) => drawLens(el.lens));
  function drawLens(lens: { at: Pt; type: string; height: number; style?: string; label?: string }): void {
    const top = S(add(lens.at, [0, lens.height / 2]));
    const foot = S(add(lens.at, [0, -lens.height / 2]));
    const x = top[0];
    const h = foot[1] - top[1];
    const thin = lens.type === "diverging";
    if (lens.style === "arrows") {
      c.line(top, foot, { width: 1.8 });
      const s = 7;
      // Heads point out of a converging lens and into a diverging one.
      for (const [y, out] of [[top[1], -1], [foot[1], 1]]) {
        const back = y - out * s * (thin ? -1 : 1);
        c.path(poly([[x - s, back], [x, y], [x + s, back]]), [[x - s, back], [x + s, y]], { width: 1.8 });
      }
    } else {
      const t = Math.max(6, Math.min(16, h * 0.08));
      const mid = (top[1] + foot[1]) / 2;
      const d = thin
        ? `M${n(x - t)} ${n(top[1])}H${n(x + t)}Q${n(x - t * 0.5)} ${n(mid)} ${n(x + t)} ${n(foot[1])}H${n(x - t)}Q${n(x + t * 0.5)} ${n(mid)} ${n(x - t)} ${n(top[1])}Z`
        : `M${n(x)} ${n(top[1])}Q${n(x + 2 * t)} ${n(mid)} ${n(x)} ${n(foot[1])}Q${n(x - 2 * t)} ${n(mid)} ${n(x)} ${n(top[1])}Z`;
      c.path(d, [[x - t, top[1]], [x + t, foot[1]]], { fill: "currentColor", fillOpacity: 0.07 });
    }
    labels.block([x - 8, top[1], x + 8, foot[1]]);
    labels.put(lens.label, [
      { at: top, dir: [0, -1], gap: 11 },
      { at: foot, dir: [0, 1], gap: 11 },
    ]);
  }

  each("axis", (el) => {
    const [a, b] = el.axis.map(S) as [Pt, Pt];
    line(a, b, { width: 1, dashed: el.dashed });
    labels.put(el.label, alongLine(a, b, [0.9, 0.12, 0.8, 0.22, 0.5]));
  });
  each("boundary", (el) => {
    const [a, b] = el.boundary.map(S) as [Pt, Pt];
    line(a, b, { width: 1.8 });
    const spots = alongLine(a, b, [0.88, 0.12, 0.75, 0.25], 8);
    // The first label is above the boundary (right of an upright one), the second on the other side.
    labels.put(el.labels?.[0], spots.filter((_, i) => i % 2 === 0));
    labels.put(el.labels?.[1], spots.filter((_, i) => i % 2 === 1));
  });
  each("normal", (el) => {
    const [a, b] = el.normal.map(S) as [Pt, Pt];
    line(a, b, { width: 1.2, dashed: true });
    const [high, low] = a[1] <= b[1] ? [a, b] : [b, a];
    labels.put(el.label, [{ at: high, dir: [0, -1], gap: 3 }, { at: low, dir: [0, 1], gap: 3 }, ...alongLine(a, b, [0.1, 0.9])]);
  });
  each("wall", (el) => {
    const [a, b] = el.wall.map(S) as [Pt, Pt];
    line(a, b, { width: 5 });
    const d = unit([b[0] - a[0], b[1] - a[1]]);
    labels.put(el.label, [...alongLine(a, b, [0.5, 0.2, 0.8], 8), { at: a, dir: [-d[0], -d[1]], gap: 6 }, { at: b, dir: d, gap: 6 }]);
  });
  each("mirror", (el) => {
    const [a, b] = el.mirror.map(S) as [Pt, Pt];
    line(a, b, { width: 2.2 });
    const d = unit([b[0] - a[0], b[1] - a[1]]);
    let back: Pt = [d[1], -d[0]];
    const towards = VIEW[el.back ?? (Math.abs(d[0]) < 1e-9 ? "right" : "below")];
    if (back[0] * towards[0] + back[1] * towards[1] < 0) back = [-back[0], -back[1]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const marks = Math.max(2, Math.round(long / 9));
    let hatch = "";
    const covers: Pt[] = [];
    for (let i = 0; i < marks; i += 1) {
      const p = add(a, d, ((i + 0.5) * long) / marks);
      const q = add(add(p, back, 7), d, -5);
      hatch += poly([p, q]);
      covers.push(q);
    }
    c.path(hatch, covers, { width: 1 });
    const behind = add(a, back, 7);
    labels.line(behind, add(b, back, 7));
    labels.put(
      el.label,
      [0.5, 0.2, 0.8].map((t) => ({ at: add(behind, d, t * long), dir: back, gap: 6 })),
    );
  });

  each("wavefronts", (el) => {
    const w = el.wavefronts;
    if (!isCircular(w)) {
      for (const [a, b] of frontLines(w)) line(S(a), S(b), { width: 1.3 });
      return;
    }
    const o = S(w.at);
    for (const r of w.r) {
      const covers = pointsOf({ wavefronts: { ...w, r: [r] } }).map(S);
      for (let i = 1; i < covers.length; i += 1) labels.line(covers[i - 1], covers[i]);
      if (w.from === undefined || w.to === undefined) c.circle(o, r * scale, { width: 1.3 });
      else {
        const s = covers[0];
        const e = covers[covers.length - 1];
        c.path(`M${n(s[0])} ${n(s[1])}A${n(r * scale)} ${n(r * scale)} 0 ${w.to - w.from > 180 ? 1 : 0} 0 ${n(e[0])} ${n(e[1])}`, covers, { width: 1.3 });
      }
    }
  });
  each("distance", (el) => {
    const [a, b] = el.distance.map(S) as [Pt, Pt];
    const d = unit([b[0] - a[0], b[1] - a[1]]);
    line(add(a, d, 4), add(b, d, -4), { width: 1 });
    c.arrowHead(a, b, 7);
    c.arrowHead(b, a, 7);
    labels.put(el.label, alongLine(a, b, [0.5, 0.3, 0.7]));
  });

  const marked = spec.elements.flatMap((el) => ("point" in el ? [S(el.point)] : []));
  each("ray", (el) => {
    const pts = el.ray.map(S);
    const arrows = el.arrows ?? !el.dashed;
    c.path(poly(pts), pts, { width: 1.5, dashed: el.dashed });
    pts.slice(1).forEach((q, i) => {
      const p = pts[i];
      labels.line(p, q);
      const long = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (arrows && long > 14) {
        const d = unit([q[0] - p[0], q[1] - p[1]]);
        // A little past the middle, unless a marked point (a focal point) is there.
        const spots = [0.55, 0.4, 0.7].map((t) => add(p, d, long * t + 4));
        const tip = spots.find((s) => marked.every((m) => Math.hypot(m[0] - s[0] + d[0] * 5, m[1] - s[1] + d[1] * 5) > 14)) ?? spots[0];
        c.arrowHead(tip, p, 9);
        labels.block([tip[0] - 6, tip[1] - 6, tip[0] + 6, tip[1] + 6]);
      }
    });
    (el.labels ?? [el.label ?? ""]).forEach((text, i) => labels.put(text, alongLine(pts[i], pts[i + 1], [0.35, 0.5, 0.2, 0.7, 0.85])));
  });

  for (const el of spec.elements) {
    const arrow = "object" in el ? el.object : "image" in el ? el.image : null;
    if (!arrow) continue;
    const { dashed, label } = el as { dashed?: boolean; label?: string };
    const [foot, tip] = arrow.map(S) as [Pt, Pt];
    const d = unit([tip[0] - foot[0], tip[1] - foot[1]]);
    line(foot, add(tip, d, -6), { width: 2.4, dashed });
    c.arrowHead(tip, foot, 11);
    labels.block([tip[0] - 5, tip[1] - 5, tip[0] + 5, tip[1] + 5]);
    const side = alongLine(foot, tip, [0.5, 0.25, 0.75], 7);
    labels.put(label, [{ at: tip, dir: d, gap: 4 }, { at: foot, dir: [-d[0], -d[1]], gap: 5 }, ...side]);
  }

  each("angle", (el) => {
    const { at, from, to, label, right } = el.angle;
    drawAngle(c, S(at), S(from), S(to), label, right);
  });
  each("point", (el) => {
    const p = S(el.point);
    c.circle(p, 2.8, { fill: "currentColor", width: 0 });
    labels.block([p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3]);
    labels.put(el.label, (el.pos ? [COMPASS[el.pos]] : [[0, 1] as Pt, ...BESIDE]).map((dir) => ({ at: p, dir, gap: 6 })));
  });
  each("text", (el) => {
    const p = S(el.text.at);
    c.text(p[0], p[1], el.text.value, "middle", undefined, true);
  });
  labels.flush();
}
