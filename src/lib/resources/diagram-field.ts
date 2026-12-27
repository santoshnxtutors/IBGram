import { add, type Canvas, COMMON, type Common, DIAGRAM_LIMITS, isNum, isObj, isPt, Labels, n, poly, type Pt, type Say, textCheck, unit, unknownKeys } from "./diagram-core";

/**
 * The "field" kind: field lines of a bar magnet, two magnets, a straight wire,
 * a solenoid and a uniform field. Lines round magnets and coils are traced
 * from the field itself, so they never cross and bunch where it is strong.
 * The middle of the picture is (0, 0), y goes up; the sizes in units are
 * fixed (see the constants), so authors can mark points on the picture.
 */

type Letters = boolean | [string, string];
type Marks = { arrows?: boolean; labels?: Letters; lines?: number; points?: { at: Pt; label?: string }[] };
export type FieldSpec = Common & { kind: "field" } & Marks &
  (
    | { source: "magnet"; poles?: "NS" | "SN" }
    | { source: "magnets"; poles: ["NS" | "SN", "NS" | "SN"] }
    | { source: "wire"; current: "in" | "out" | "up" | "down" }
    | { source: "solenoid"; current: "up" | "down"; turns?: number; showPoles?: boolean }
    | { source: "uniform"; direction: "right" | "left" | "up" | "down" | "in" | "out"; between?: "poles" | "plates" }
  );
type Of<S extends FieldSpec["source"]> = Extract<FieldSpec, { source: S }>;

/** The fields each source takes, and how many lines it may have: [fewest, most, usual]. */
const SOURCES: Record<FieldSpec["source"], { fields: string[]; lines: [number, number, number] }> = {
  magnet: { fields: ["poles"], lines: [6, 24, 14] },
  magnets: { fields: ["poles"], lines: [6, 20, 12] },
  wire: { fields: ["current"], lines: [2, 6, 4] },
  solenoid: { fields: ["current", "turns", "showPoles"], lines: [2, 7, 5] },
  uniform: { fields: ["direction", "between"], lines: [3, 10, 5] },
};
const MAX_POINTS = 8;

/* ------------------------------------------------------------------- checks */

export function fieldErrors(raw: Record<string, unknown>, say: Say): void {
  const source = raw.source;
  if (typeof source !== "string" || !Object.hasOwn(SOURCES, source)) return say(`source is one of ${Object.keys(SOURCES).map((s) => `"${s}"`).join(", ")}`);
  const { fields, lines } = SOURCES[source as FieldSpec["source"]];
  unknownKeys(raw, [...COMMON, "source", "arrows", "labels", "lines", "points", ...fields], `field (${source})`, say);
  if (raw.arrows !== undefined && typeof raw.arrows !== "boolean") say("arrows is true or false");
  const letters = raw.labels;
  if (Array.isArray(letters)) {
    if (letters.length !== 2) say('labels is true, false or two names like ["X", "Y"]');
    else letters.forEach((l, i) => textCheck(l, `labels[${i}]`, 8, say, true));
    if (source === "wire") say("labels is true or false for a wire");
  } else if (letters !== undefined && typeof letters !== "boolean") say('labels is true, false or two names like ["X", "Y"]');
  if (raw.lines !== undefined && !(isNum(raw.lines) && Number.isInteger(raw.lines) && raw.lines >= lines[0] && raw.lines <= lines[1])) say(`lines is a whole number from ${lines[0]} to ${lines[1]} here`);
  if (raw.points !== undefined) {
    if (!Array.isArray(raw.points) || raw.points.length > MAX_POINTS) say(`points is a list of up to ${MAX_POINTS} like {"at": [0, 2], "label": "P"}`);
    else raw.points.forEach((p, i) => {
      const name = `point ${i + 1}`;
      if (!isObj(p)) return say(`${name}: write {"at": [0, 2], "label": "P"}`);
      unknownKeys(p, ["at", "label"], name, say);
      if (!isPt(p.at)) say(`${name}: at is [x, y] with numbers`);
      else if (Math.abs(p.at[0]) > 7 || Math.abs(p.at[1]) > 5) say(`${name}: outside the picture (x from -7 to 7, y from -5 to 5)`);
      textCheck(p.label, `${name} label`, DIAGRAM_LIMITS.label, say);
    });
  }

  const pole = (v: unknown) => v === "NS" || v === "SN";
  const oneOf = (name: string, allowed: string[]) => !allowed.includes(raw[name] as string) && say(`${name} is ${allowed.map((a) => `"${a}"`).join(", ").replace(/, ([^,]*)$/, " or $1")}`);
  if (source === "magnet" && raw.poles !== undefined && !pole(raw.poles)) say('poles is "NS" or "SN": the left end, then the right end');
  if (source === "magnets" && !(Array.isArray(raw.poles) && raw.poles.length === 2 && raw.poles.every(pole))) say('poles is ["NS", "NS"] (attracting) or ["NS", "SN"] (repelling): each magnet from left to right');
  if (source === "wire") oneOf("current", ["in", "out", "up", "down"]);
  if (source === "solenoid") {
    oneOf("current", ["up", "down"]);
    if (raw.turns !== undefined && !(isNum(raw.turns) && Number.isInteger(raw.turns) && raw.turns >= 4 && raw.turns <= 14)) say("turns is a whole number from 4 to 14");
    if (raw.showPoles !== undefined && typeof raw.showPoles !== "boolean") say("showPoles is true or false");
  }
  if (source === "uniform") {
    oneOf("direction", ["right", "left", "up", "down", "in", "out"]);
    if (raw.between === undefined) return;
    oneOf("between", ["poles", "plates"]);
    if (raw.direction === "in" || raw.direction === "out") say("between is for a field across the page, not into or out of it");
  }
}

/* ------------------------------------------------------------------ drawing */

type Frame = { x: number; y: number };
type Ctx = { c: Canvas; labels: Labels; S: (p: Pt) => Pt; u: number; arrows: boolean; count: number };

export function drawField(spec: FieldSpec, W: number, c: Canvas): void {
  // Units across: the frame of each source.
  const across = spec.source === "magnets" ? 13 : spec.source === "wire" ? 9 : spec.source === "uniform" ? 10 : 12;
  const u = W / across;
  const S = (p: Pt): Pt => [p[0] * u, -p[1] * u];
  const labels = new Labels(c);
  const ctx: Ctx = { c, labels, S, u, arrows: spec.arrows ?? true, count: spec.lines ?? SOURCES[spec.source].lines[2] };
  if (spec.source === "magnet") drawMagnet(spec, ctx);
  else if (spec.source === "magnets") drawMagnets(spec, ctx);
  else if (spec.source === "wire") drawWire(spec, ctx);
  else if (spec.source === "solenoid") drawSolenoid(spec, ctx);
  else drawUniform(spec, ctx);

  for (const p of spec.points ?? []) {
    const at = S(p.at);
    c.circle(at, 2.8, { fill: "currentColor", width: 0 });
    labels.block([at[0] - 3, at[1] - 3, at[0] + 3, at[1] + 3]);
    const spots = [[1, 0], [0, -1], [-1, 0], [0, 1], [0.7071, -0.7071], [-0.7071, -0.7071], [0.7071, 0.7071], [-0.7071, 0.7071]] as Pt[];
    labels.put(p.label, spots.map((dir) => ({ at, dir, gap: 6 })));
  }
  labels.flush();
}

/* ------------------------------------------------------- tracing field lines */

const outside = (p: Pt, f: Frame) => Math.abs(p[0]) > f.x || Math.abs(p[1]) > f.y;

/** Points along the field from `p` (against it when `way` is -1), until `stop` or the edge of the frame. */
function trace(field: (p: Pt) => Pt, start: Pt, way: 1 | -1, frame: Frame, stop: (p: Pt) => boolean): { pts: Pt[]; left: boolean } {
  const STEP = 0.05;
  const pts: Pt[] = [start];
  let p = start;
  for (let i = 0; i < 1200; i += 1) {
    const d1 = unit(field(p));
    const d2 = unit(field(add(p, d1, (way * STEP) / 2)));
    p = add(p, d2, way * STEP);
    if (outside(p, frame)) return { pts, left: true };
    pts.push(p);
    if (stop(p)) return { pts, left: false };
  }
  return { pts: [], left: false };
}

/** The same line with only the points it needs: within `tol` of every point left out (Douglas–Peucker). */
function thin(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let far = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p = pts[i];
    const d = long < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / long;
    if (d > far) {
      far = d;
      at = i;
    }
  }
  if (far <= tol) return [a, b];
  return [...thin(pts.slice(0, at + 1), tol), ...thin(pts.slice(at), tol).slice(1)];
}

/** One field line (points in the direction of the field) with an arrow part of the way along. */
function fieldLine(pts: Pt[], x: Ctx, arrowAt: number | null = 0.5): void {
  if (pts.length < 2) return;
  const line = thin(pts.map(x.S), 0.15);
  x.c.path(poly(line), line, { width: 1.3 });
  for (let i = 1; i < line.length; i += 1) x.labels.line(line[i - 1], line[i]);
  if (!x.arrows || arrowAt === null) return;
  const i = Math.max(1, Math.min(pts.length - 1, Math.round(pts.length * arrowAt)));
  head(x, pts[i], [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
}

/** An arrow head centred on `at` (units), pointing along `dir` (units, y up). */
function head(x: Ctx, at: Pt, dir: Pt, size = 9): void {
  if (!x.arrows) return;
  const p = x.S(at);
  const d = unit([dir[0], -dir[1]]);
  const tip = add(p, d, size / 2);
  x.c.arrowHead(tip, p, size);
  x.labels.block([p[0] - 5, p[1] - 5, p[0] + 5, p[1] + 5]);
}

/* ------------------------------------------------------------------ magnets */

type Bar = { x0: number; x1: number; half: number; poles: "NS" | "SN" };
/** How far inside its end each pole sits. */
const INSET = 0.45;

/** Lines of bar magnets along the x-axis. Each pole acts as a point source or sink; the lower half mirrors the upper. */
function magnetLines(bars: Bar[], frame: Frame, x: Ctx): void {
  const poles = bars.flatMap((b) => [
    { x: b.x0 + INSET, q: b.poles === "NS" ? 1 : -1 },
    { x: b.x1 - INSET, q: b.poles === "NS" ? -1 : 1 },
  ]);
  const field = (p: Pt): Pt => {
    let fx = 0;
    let fy = 0;
    for (const s of poles) {
      const dx = p[0] - s.x;
      const r3 = (dx * dx + p[1] * p[1]) ** 1.5 + 1e-9;
      fx += (s.q * dx) / r3;
      fy += (s.q * p[1]) / r3;
    }
    return [fx, fy];
  };
  const inBar = (p: Pt) => bars.some((b) => p[0] > b.x0 && p[0] < b.x1 && Math.abs(p[1]) < b.half);
  const count = x.count + (x.count % 2);
  for (const s of poles) {
    for (let i = 0; i <= count / 2; i += 1) {
      const a = (2 * Math.PI * i) / count;
      const axis = i === 0 || i === count / 2;
      const start: Pt = [s.x + 0.08 * Math.cos(a), axis ? 0 : 0.08 * Math.sin(a)];
      // From N poles along the field; from S poles backwards, for the lines that come in from outside the picture.
      const { pts, left } = trace(field, start, s.q > 0 ? 1 : -1, frame, (p) => poles.some((o) => o.q !== s.q && Math.hypot(p[0] - o.x, p[1]) < 0.09));
      if (s.q < 0 && !left) continue;
      if (s.q < 0) pts.reverse();
      const piece = longestOutside(pts, inBar);
      if (piece.length < 6) continue;
      fieldLine(piece, x);
      if (!axis) fieldLine(piece.map((p): Pt => [p[0], -p[1]]), x);
    }
  }
}

/** The longest stretch of a line outside the magnets, cut at their edges. */
function longestOutside(pts: Pt[], inBar: (p: Pt) => boolean): Pt[] {
  let best: Pt[] = [];
  let cur: Pt[] = [];
  const edge = (a: Pt, b: Pt): Pt => {
    let [lo, hi] = [a, b];
    for (let i = 0; i < 12; i += 1) {
      const mid: Pt = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
      if (inBar(mid) === inBar(a)) lo = mid;
      else hi = mid;
    }
    return hi;
  };
  pts.forEach((p, i) => {
    const was = i > 0 && inBar(pts[i - 1]);
    if (inBar(p)) {
      if (cur.length) cur.push(edge(pts[i - 1], p));
      if (cur.length > best.length) best = cur;
      cur = [];
    } else {
      if (was) cur.push(edge(pts[i - 1], p));
      cur.push(p);
    }
  });
  return cur.length > best.length ? cur : best;
}

function drawBar(b: Bar, letters: [string, string] | null, x: Ctx): void {
  const [l, t] = x.S([b.x0, b.half]);
  const [r, f] = x.S([b.x1, -b.half]);
  const mid = (l + r) / 2;
  const pts: Pt[] = [[l, t], [r, t], [r, f], [l, f]];
  x.c.path(poly(pts, true), pts, { fill: "currentColor", fillOpacity: 0.1, width: 1.8 });
  x.c.line([mid, t], [mid, f], { width: 1 });
  if (!letters) return;
  x.c.letter(l + (r - l) / 4, (t + f) / 2, letters[0], 16);
  x.c.letter(r - (r - l) / 4, (t + f) / 2, letters[1], 16);
}

const lettersOf = (labels: Letters | undefined, own: [string, string]): [string, string] | null => (Array.isArray(labels) ? labels : labels === false ? null : own);
const poleNames = (p: "NS" | "SN"): [string, string] => (p === "NS" ? ["N", "S"] : ["S", "N"]);

/** Bar magnet: 4 units long, 1.1 high, in a 12 by 7.4 picture. */
function drawMagnet(spec: Of<"magnet">, x: Ctx): void {
  const bar: Bar = { x0: -2, x1: 2, half: 0.55, poles: spec.poles ?? "NS" };
  magnetLines([bar], { x: 6, y: 3.7 }, x);
  drawBar(bar, lettersOf(spec.labels, poleNames(bar.poles)), x);
}

/** Two magnets 3 long with a gap of 2, in a 13 by 7.4 picture. Named poles are the two that face each other. */
function drawMagnets(spec: Of<"magnets">, x: Ctx): void {
  const bars: Bar[] = [
    { x0: -4, x1: -1, half: 0.5, poles: spec.poles[0] },
    { x0: 1, x1: 4, half: 0.5, poles: spec.poles[1] },
  ];
  magnetLines(bars, { x: 6.5, y: 3.7 }, x);
  const named = Array.isArray(spec.labels) ? spec.labels : null;
  drawBar(bars[0], named ? ["", named[0]] : lettersOf(spec.labels, poleNames(bars[0].poles)), x);
  drawBar(bars[1], named ? [named[1], ""] : lettersOf(spec.labels, poleNames(bars[1].poles)), x);
}

/* ------------------------------------------------------------ straight wire */

/** Seen from the end (current in or out) as circles up to radius 3.2, or from the side (current up or down) as loops round the wire. */
function drawWire(spec: Of<"wire">, x: Ctx): void {
  const { c, S, u, labels } = x;
  const shown = spec.labels !== false;
  const radii = (first: number, last: number) => Array.from({ length: x.count }, (_, k) => first * (last / first) ** (k / (x.count - 1)));
  const ring = (rx: number, ry: number) => {
    for (let k = 0; k < 24; k += 1) {
      const at = (j: number): Pt => S([rx * Math.cos((j * Math.PI) / 12), ry * Math.sin((j * Math.PI) / 12)]);
      labels.line(at(k), at(k + 1));
    }
  };

  if (spec.current === "in" || spec.current === "out") {
    // Out of the page: the field goes round anticlockwise.
    const way = spec.current === "out" ? 1 : -1;
    for (const r of radii(0.85, 3.2)) {
      c.circle(S([0, 0]), r * u, { width: 1.3 });
      ring(r, r);
      head(x, [0, r], [-way, 0]);
      head(x, [0, -r], [way, 0]);
    }
    const s = 9;
    c.circle([0, 0], s, { width: 1.8 });
    labels.block([-s, -s, s, s]);
    if (!shown) return;
    if (spec.current === "out") c.circle([0, 0], 2.8, { fill: "currentColor", width: 0 });
    else {
      const k = s * Math.SQRT1_2;
      c.path(`M${n(-k)} ${n(-k)}L${n(k)} ${n(k)}M${n(-k)} ${n(k)}L${n(k)} ${n(-k)}`, []);
    }
    return;
  }

  // Seen from the side and a little from above: the near half of each loop is the lower one, and passes in front of the wire.
  const way = spec.current === "up" ? 1 : -1;
  const FLAT = 0.34;
  const loops = radii(1, 3.6);
  const top = 2.9;
  let y = top;
  for (const r of [...loops].reverse().map((v) => -v * FLAT).sort((a, b) => b - a)) {
    c.line(S([0, y]), add(S([0, r]), [0, -4]), { width: 2.4 });
    y = r - 4 / u;
  }
  c.line(S([0, y]), S([0, -top]), { width: 2.4 });
  labels.line(S([0, top]), S([0, -top]));
  for (const r of loops) {
    const gap = Math.asin(Math.min(0.9, 5 / (r * u)));
    const right = S([r * Math.sin(gap), r * FLAT * Math.cos(gap)]);
    const left = S([-r * Math.sin(gap), r * FLAT * Math.cos(gap)]);
    c.path(`M${n(right[0])} ${n(right[1])}A${n(r * u)} ${n(r * FLAT * u)} 0 1 1 ${n(left[0])} ${n(left[1])}`, [S([-r, r * FLAT]), S([r, -r * FLAT])], { width: 1.3 });
    ring(r, r * FLAT);
    // Current up: the near side of each loop goes to the right.
    for (const a of [-0.3 * Math.PI, 0.7 * Math.PI]) head(x, [r * Math.cos(a), r * FLAT * Math.sin(a)], [-Math.sin(a) * way, FLAT * Math.cos(a) * way], 8);
  }
  if (!shown) return;
  const tip = S([0, top - 0.45 + (way > 0 ? 0.15 : -0.15)]);
  c.arrowHead(tip, add(tip, [0, way]), 12);
  labels.put("I", [{ at: S([0, top - 0.45]), dir: [1, 0], gap: 9 }]);
}

/* ----------------------------------------------------------------- solenoid */

/** Coil 5 units long and 2 high, in a 12 by 7.4 picture. `current` is its direction on the near side of the turns. */
function drawSolenoid(spec: Of<"solenoid">, x: Ctx): void {
  const { c, S } = x;
  const L = 2.5;
  const R = 1;
  const frame: Frame = { x: 6, y: 3.7 };
  // Current down on the near side: the field inside points to the right, so the right-hand end is N.
  const way = spec.current === "down" ? 1 : -1;
  // Nested blocks of magnetised space, so the field fades towards the windings and lines bend smoothly:
  // each has a sheet of N on its right-hand face, S on its left, and the magnetisation inside.
  const SHELLS = Array.from({ length: 14 }, (_, i) => R * (0.82 + (0.18 * i) / 13));
  const sheet = (p: Pt, at: number, half: number): Pt => {
    const dx = p[0] - at;
    const [a, b] = [p[1] + half, p[1] - half];
    return [(Math.atan2(a, Math.abs(dx)) - Math.atan2(b, Math.abs(dx))) * Math.sign(dx), 0.5 * Math.log((dx * dx + a * a + 1e-9) / (dx * dx + b * b + 1e-9))];
  };
  const field = (p: Pt): Pt => {
    let sum: Pt = [0, 0];
    for (const half of SHELLS) {
      sum = add(add(sum, sheet(p, L, half)), sheet(p, -L, half), -1);
      if (Math.abs(p[0]) < L && Math.abs(p[1]) < half) sum[0] += 2 * Math.PI;
    }
    return sum;
  };
  const mirrorX = (p: Pt): Pt => [-p[0], p[1]];
  const flipY = (p: Pt): Pt => [p[0], -p[1]];
  const rows = x.count;
  for (let i = 0; i < Math.ceil(rows / 2); i += 1) {
    const y = 0.6 * (1 - (2 * i) / (rows - 1));
    const half = y < 1e-9 ? { pts: [[0, 0], [frame.x, 0]] as Pt[], left: true } : trace(field, [0, y], 1, frame, (p) => p[0] <= 0 && p[1] > R);
    // Left to right through the coil: the mirrored half first, then this one.
    const whole = [...half.pts.slice(1).reverse().map(mirrorX), ...half.pts];
    for (const pts of y < 1e-9 ? [whole] : [whole, whole.map(flipY)]) {
      fieldLine(way > 0 ? pts : [...pts].reverse(), x, null);
      const up = pts === whole ? 1 : -1;
      if (y < 1e-9) for (const at of [-4.6, 4.6]) head(x, [at, 0], [way, 0]);
      else if (half.left) {
        const k = Math.round(half.pts.length * 0.75);
        const [p, q] = [half.pts[k - 1], half.pts[k]];
        const d: Pt = [q[0] - p[0], q[1] - p[1]];
        head(x, [q[0], up * q[1]], [way * d[0], way * up * d[1]]);
        head(x, [-q[0], up * q[1]], [way * d[0], -way * up * d[1]]);
      } else head(x, [0, up * half.pts[half.pts.length - 1][1]], [-way, 0]);
    }
  }

  const turns = spec.turns ?? 8;
  const pitch = (2 * L) / turns;
  for (let i = 0; i < turns; i += 1) {
    const x0 = -L + pitch * (i + 0.1);
    const top = S([x0, R]);
    const foot = S([x0 + pitch * 0.45, -R]);
    const next = S([x0 + pitch, R]);
    const bulge = Math.min(0.2, pitch * 0.4) * x.u;
    const front = (t: number): Pt => {
      const [a, b] = [add(top, [bulge, (foot[1] - top[1]) * 0.25]), add(foot, [bulge, (top[1] - foot[1]) * 0.25])];
      const s = 1 - t;
      return [0, 1].map((k) => s ** 3 * top[k] + 3 * s * s * t * a[k] + 3 * s * t * t * b[k] + t ** 3 * foot[k]) as Pt;
    };
    if (i < turns - 1) c.path(`M${n(foot[0])} ${n(foot[1])}L${n(next[0])} ${n(next[1])}`, [], { width: 1.2, opacity: 0.35 });
    const pts = Array.from({ length: 13 }, (_, k) => front(k / 12));
    c.path(poly(pts), pts, { width: 2.4 });
    for (let k = 1; k < pts.length; k += 4) x.labels.line(pts[k - 1], pts[Math.min(12, k + 3)]);
    if (spec.labels !== false && i % 2 === 0) {
      // Between the field lines through the coil, so the two kinds of arrow stay apart.
      const at = front(0.5 + 0.37 / Math.max(2, rows - 1));
      c.arrowHead(add(at, [0, way * 5]), add(at, [0, -way * 5]), 10);
    }
    if (i === 0) c.line(top, add(top, [0, -0.55 * x.u]), { width: 2.4 });
    if (i === turns - 1) c.line(foot, add(foot, [0, 0.55 * x.u]), { width: 2.4 });
  }
  const ends = Array.isArray(spec.labels) ? spec.labels : spec.showPoles ? (way > 0 ? ["S", "N"] : ["N", "S"]) : null;
  if (!ends) return;
  // Close to the coil's ends, wherever the field lines leave room.
  ends.forEach((sign, i) => {
    const spots = [0.45, 0.7, 1, 1.4, 1.8].flatMap((out) => [0.3, -0.3, 0.5, -0.5, R + 0.4].map((y) => ({ at: S([(i ? 1 : -1) * (L + out), y]), dir: [0, 0] as Pt })));
    x.labels.put(sign, spots, 16, true);
  });
}

/* ------------------------------------------------------------ uniform field */

/** Even, parallel lines 6 units long over a height of 4 (or that turned upright), or crosses and dots for a field into or out of the page. */
function drawUniform(spec: Of<"uniform">, x: Ctx): void {
  const { c, S } = x;
  if (spec.direction === "in" || spec.direction === "out") {
    const cols = Math.round(x.count * 1.5);
    const gap = 4.6 / Math.max(3, x.count - 1);
    for (let i = 0; i < x.count; i += 1) for (let j = 0; j < cols; j += 1) {
      const p = S([(j - (cols - 1) / 2) * gap, (i - (x.count - 1) / 2) * gap]);
      if (spec.direction === "out") c.circle(p, 2.6, { fill: "currentColor", width: 0 });
      else c.path(`M${n(p[0] - 5)} ${n(p[1] - 5)}L${n(p[0] + 5)} ${n(p[1] + 5)}M${n(p[0] - 5)} ${n(p[1] + 5)}L${n(p[0] + 5)} ${n(p[1] - 5)}`, [add(p, [-5, -5]), add(p, [5, 5])]);
      x.labels.block([p[0] - 5, p[1] - 5, p[0] + 5, p[1] + 5]);
    }
    return;
  }
  const flat = spec.direction === "right" || spec.direction === "left";
  const forward = spec.direction === "right" || spec.direction === "up";
  const [long, wide] = flat ? [3, 2] : [2, 3];
  // `along` runs with the lines, `side` across them.
  const P = (along: number, side: number): Pt => (flat ? [along, side] : [side, along]);
  for (let i = 0; i < x.count; i += 1) {
    const side = -wide + ((2 * wide) * i) / (x.count - 1);
    const ends = [P(-long, side), P(long, side)];
    if (!forward) ends.reverse();
    const line = ends.map(S) as [Pt, Pt];
    c.line(line[0], line[1], { width: 1.3 });
    x.labels.line(line[0], line[1]);
    head(x, P(0, side), P(forward ? 1 : -1, 0));
  }
  if (!spec.between) return;
  const plates = spec.between === "plates";
  // The field leaves the N pole, or the positive plate.
  const own: [string, string] = plates ? ["+", "−"] : ["N", "S"];
  const letters = Array.isArray(spec.labels) ? spec.labels : lettersOf(spec.labels, forward ? own : [own[1], own[0]]);
  const deep = plates ? 0.14 : flat ? 1.5 : 1;
  for (const [i, end] of [-1, 1].entries()) {
    const a = S(P(end * long, -wide - 0.35));
    const b = S(P(end * (long + deep), wide + 0.35));
    const pts: Pt[] = [a, [a[0], b[1]], b, [b[0], a[1]]];
    c.path(poly(pts, true), pts, { fill: "currentColor", fillOpacity: plates ? 0.6 : 0.1, width: 1.5 });
    if (!letters) continue;
    if (plates && !Array.isArray(spec.labels)) for (const side of [-0.8, -0.4, 0, 0.4, 0.8]) c.letter(...S(P(end * (long + deep + 0.3), side * wide)), letters[i], 14);
    else c.letter(...S(P(end * (long + (plates ? 0.55 : deep / 2)), 0)), letters[i], 16);
  }
}
