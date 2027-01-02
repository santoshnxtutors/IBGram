import type { SceneName } from "@/lib/resources/deep-pages";

import { add, Board, C, type Look, near, RAD, rollA, rollB, spinH, type Turn, type Vec } from "./board";
import type { Scene, State } from "./types";

/**
 * The pictures of 3.17, all of one plane: x + 2y + 2z = 6, with the normal vector n = (1, 2, 2), 3 long.
 * b = (2, −1, 0) is √5 long, c = (0, 1, −1) is √2 long, and A is (2, 1, 1).
 */
export const num = (v: number) => String(+v.toFixed(2) || 0).replace("-", "−");
export const point = (p: Vec) => `(${p.map(num).join(", ")})`;
const valueAt = ([x, y, z]: Vec) => x + 2 * y + 2 * z;
const plain = { it: false } as const;
const O: Vec = [0, 0, 0];

/* ── A point and two directions ───────────────────────────────────── */

/** b and c as they lie on the table: true lengths, true angle (108.4°), and b × c points up. */
export const B: Vec = [Math.sqrt(5), 0, 0];
export const cAngle = Math.acos(-1 / Math.sqrt(10));
export const cAt = (angle: number): Vec => [Math.SQRT2 * Math.cos(angle), -Math.SQRT2 * Math.sin(angle), 0];
const CC = cAt(cAngle);
const A1: Vec = [-0.9, 0, 0];
/** The point of space that l steps of b and m steps of c lead to. */
export const reach = (l: number, m: number): Vec => [2 + 2 * l, 1 - l + m, 1 - m];
const WIDE: Look = { S: 39, cy: 165, tilt: 52, yaw: -0.22 };
const street = (g: Board) => g.line(add(A1, B, -1.35), add(A1, B, 2.25), C.pale, 1.5, "4 5");

/** The walk so far, from the numbers they had: a step straight back takes the last one away. */
function walked(seen: readonly State[]): [number, number][] {
  let way: [number, number][] = [];
  seen.forEach((s, i) => {
    if (!i) return;
    const [x, y] = [s.l - seen[i - 1].l, s.m - seen[i - 1].m];
    const last = way.at(-1);
    if (!s.l && !s.m) way = [];
    else if (last && last[0] === -x && last[1] === -y) way.pop();
    else if (x || y) way.push([x, y]);
  });
  return way;
}

const TARGETS = [[1, 1], [-1, 1], [0.5, 0.5]];
const onTarget = (s: State) => s.l === TARGETS[s.t][0] && s.m === TARGETS[s.t][1];

const directions = {
  "plane-walk": {
    start: { l: 0, m: 0 },
    act: (s, does) => {
      if (does === "home") return s.l || s.m ? { ...s, l: 0, m: 0 } : null;
      const key = does[1] === "b" ? "l" : "m";
      const to = s[key] + (does[0] === "+" ? 1 : -1);
      return Math.abs(to) > 1 ? null : { ...s, [key]: to };
    },
    values: (s) => ({ steps: `${num(s.l)}, ${num(s.m)}`, at: point(reach(s.l, s.m)), value: num(valueAt(reach(s.l, s.m))) }),
    found: (seen) => seen.length > 2,
    draw: (_, seen) => {
      const g = new Board(WIDE).table(4.3, 2.5);
      const way = walked(seen);
      let p = A1;
      if (!way.length) g.arrow(A1, add(A1, B), C.pale, 3).arrow(A1, add(A1, CC), C.paleLilac, 3).text(add(A1, B, 0.6), 0, -10, "b", C.blue, plain).text(add(A1, CC, 0.7), 8, 0, "c", C.lilac, plain);
      for (const [x, y] of way) {
        const q = add(add(p, B, x), CC, y);
        g.arrow(p, q, x ? C.blue : C.lilac);
        p = q;
      }
      return g.dot(A1).text(A1, -8, 24, "A").dot(p, C.ok, 8);
    },
  },
  "plane-address": {
    start: { t: 0 },
    values: (s) => ({ l: num(s.l), m: num(s.m), goal: point(reach(TARGETS[s.t][0], TARGETS[s.t][1])), at: point(reach(s.l, s.m)) }),
    say: (s) => (onTarget(s) ? "there" : "way"),
    draw: (s) => {
      const k = add(A1, B, s.l);
      const R = add(k, CC, s.m);
      const T = add(add(A1, B, TARGETS[s.t][0]), CC, TARGETS[s.t][1]);
      const colour = onTarget(s) ? C.ok : C.red;
      return street(new Board(WIDE).table(4.3, 2.5)).dot(T, C.pencil, 13).arrow(A1, k, C.blue).arrow(k, R, C.lilac).dot(A1).text(A1, -8, -12, "A").dot(R, colour, 7).text(R, 11, 18, "R", colour);
    },
  },
  "plane-shrink": {
    values: (s) => ({ angle: `${Math.round((cAngle * (1 - s.t / 12)) / RAD)}°` }),
    say: (s) => (s.t === 12 ? "line" : s.t > 7 ? "thin" : "wide"),
    found: (seen) => seen.some((s) => s.t === 12),
    draw: (s) => {
      const flat = s.t === 12;
      const c = cAt(cAngle * (1 - s.t / 12));
      const k = (x: number, y: number) => add(add(O, B, x), c, y);
      const g = new Board({ S: 42, cy: 165, tilt: 52, yaw: -0.22 }).table(4.2, 2.4).poly([k(-1, -1), k(1, -1), k(1, 1), k(-1, 1)], C.blue, 0.35, C.blue, flat ? 6 : 2);
      if (flat) g.arrow(O, c, C.lilac, 7).arrow(O, B, C.blue, 3);
      else g.arrow(O, B, C.blue).arrow(O, c, C.lilac);
      return g.text(B, 6, 18, "b", C.blue, plain).text(c, -8, -10, "c", C.lilac, plain).dot(O);
    },
  },
  "plane-address-why": {
    draw: (s) => {
      const k = add(A1, B, 1.5);
      const R = add(k, CC);
      const g = street(new Board(WIDE).table(4.3, 2.5)).line(add(k, CC, -1.3), add(k, CC, 1.5), C.paleLilac, 1.5, "4 5");
      if (s.n > 0) g.arrow(A1, k, C.blue).arrow(k, R, C.lilac);
      return g.dot(A1).text(A1, -8, -12, "A").dot(R, C.ok, 7).text(R, 12, 6, "R", C.ok);
    },
  },
  "plane-freedom": {
    say: (s) => ["one", "two", "three"][s.n - 1],
    draw: ({ n }) => {
      const at: Vec = [-1.6, 0.4, 0];
      const [b, c, u]: Vec[] = [[2.9, 0, 0], [0, -2, 0], [0, 0, 2.1]];
      const q = (x: number, y: number, z: number) => add(add(add(at, b, x), c, y), u, z);
      const g = new Board({ S: 44, cy: 190 });
      if (n === 1) g.line(add(at, b, -0.35), add(at, b, 1.4), C.edge, 6);
      if (n > 1) g.poly([q(0, 0, 0), q(1, 0, 0), q(1, 1, 0), q(0, 1, 0)]);
      if (n > 2) g.poly([q(0, 1, 0), q(1, 1, 0), q(1, 1, 1), q(0, 1, 1)], C.top, 0.3).poly([q(0, 0, 0), q(0, 1, 0), q(0, 1, 1), q(0, 0, 1)], C.top, 0.35).poly([q(0, 0, 1), q(1, 0, 1), q(1, 1, 1), q(0, 1, 1)], C.top, 0.3);
      g.arrow(at, add(at, b, 0.6), C.blue);
      if (n > 1) g.arrow(at, add(at, c, 0.75), C.lilac);
      if (n > 2) g.arrow(at, add(at, u, 0.75), C.pencil);
      return g.dot(at).text(at, -22, 14, "A");
    },
  },
} satisfies Partial<Record<SceneName, Scene>>;

/* ── The normal vector ────────────────────────────────────────────── */

/** Two directions of the plane at 90° to each other, 1 long, that turn anticlockwise about n. */
const E1 = [0, 1, -1].map((v) => v / Math.SQRT2);
const E2 = [-4, 1, 1].map((v) => v / (3 * Math.SQRT2));
/** The arrow on the table at angle t on the board, as a vector of space; 2 long. */
export const onTable = (t: number): Vec => E1.map((x, i) => 2 * (x * Math.cos(t) - E2[i] * Math.sin(t)));
const different = (seen: readonly State[], key: string) => new Set(seen.map((s) => s[key])).size;

const normal = {
  "plane-tilt": {
    values: (s) => ({ tilt: `${Math.abs(s.t)}°` }),
    found: (seen) => seen.some((s) => Math.abs(s.t) >= 20),
    draw: (s) => new Board({ cy: 215, turn: rollB(-s.t * RAD) }).table(2.7, 1.8, false).right(O, [1, 0, 0]).arrow(O, [1.9, 0, 0], C.ok).pencil(O).dot(O).text([0, 0, 3], 14, 6, "n", C.ink, plain),
  },
  "plane-spin": {
    values: (s) => ({ arrow: point(onTable(s.t * RAD)), value: num(valueAt(onTable(s.t * RAD))) }),
    found: (seen) => different(seen, "t") > 6,
    draw: (s) => {
      const t = s.t * RAD;
      const q = [2 * Math.cos(t), 2 * Math.sin(t), 0];
      const g = new Board().table(3, 2.5).path(Array.from({ length: 49 }, (_, i) => [2 * Math.cos((i * Math.PI) / 24), 2 * Math.sin((i * Math.PI) / 24), 0]), "#5fa9d4", 1.5);
      // An arrow at the back goes behind the pencil.
      if (q[0] * Math.sin(-0.3) + q[1] * Math.cos(-0.3) < 0) g.right(O, q).arrow(O, q, C.ok).pencil(O);
      else g.pencil(O).right(O, q).arrow(O, q, C.ok);
      return g.dot(O).text([0, 0, 3], -26, 16, "n", C.ink, plain);
    },
  },
  "plane-hold": {
    say: (s) => (s.pencil ? "pencil" : "arrow"),
    found: (seen) => [0, 1].every((p) => seen.some((s) => s.pencil === p && s.t !== 0)),
    draw: (s) => {
      const g = new Board({ cy: 205, turn: s.pencil ? spinH(s.t * RAD) : rollA(s.t * RAD) }).table(2.8, 1.9, false).pencil(O, 3, s.pencil ? 1 : 0.35);
      if (s.pencil) g.right(O, [1, 0, 0]);
      else g.line([-2.8, 0, 0], [2.8, 0, 0], C.red, 1.5, "4 5").arrow(O, [2.2, 0, 0], C.red, 6);
      return g.dot(O).text([0, 0, 3], 14, 6, "n", s.pencil ? C.ink : C.soft, plain);
    },
  },
  "plane-shadow": {
    values: (s) => ({ length: num(Math.hypot(2, s.s)) }),
    found: (seen) => different(seen, "s") > 3,
    draw: ({ s }) => {
      // The plane is 6 ÷ 3 = 2 units from the origin.
      const [low, R]: Vec[] = [[0, 0, -2], [s, 0, 0]];
      return new Board({ S: 52, cy: 165 }).pencil(low).line(low, O, C.ok, 8).arrow(low, R, C.red).table(2.9, 1.7, false).line(R, O, C.soft, 2, "5 5").pencil(O, 1).dot(O, C.ok).dot(R, C.red, 7).text(R, s < 0 ? -24 : 12, -8, "R", C.red).dot(low).text(low, -24, 14, "O").text([0, 0, -1], s < 0 ? 12 : -22, 4, "2", C.ok, plain);
    },
  },
  "plane-stack": {
    draw: () => {
      const g = new Board({ S: 44, cy: 268 }).pencil([0, 0, -0.4], 4.6);
      [3, 6, 9].forEach((d, k) => {
        const [h, ours] = [k * 1.5, d === 6];
        g.poly([[-2.5, -1.4, h], [2.5, -1.4, h], [2.5, 1.4, h], [-2.5, 1.4, h]], ours ? C.ok : C.top, ours ? 0.35 : 0.5, ours ? C.ok : C.edge).right([0, 0, h], [1, 0, 0], C.ink, 0.3).text([2.5, 0, h], 14, 4, `d = ${d}`, ours ? C.ok : C.soft, { it: false, size: 16 });
      });
      return g;
    },
  },
} satisfies Partial<Record<SceneName, Scene>>;

/* ── The equation: x to the front, y to the right, z up ───────────── */

const space = (look: Look = {}) => new Board({ yaw: 0.45, tilt: 22, S: 44, cx: 235, cy: 185, turn: ([x, y, z]) => [y, x, z], ...look });
const axes = (g: Board, x = 7, y = 4.3, z = 3.9) => g.arrow(O, [x, 0, 0], C.soft, 2).arrow(O, [0, y, 0], C.soft, 2).arrow(O, [0, 0, z], C.soft, 2).text([x, 0, 0], -18, 8, "x", C.soft).text([0, y, 0], 8, 6, "y", C.soft).text([0, 0, z], 10, 8, "z", C.soft);
const CORNERS: Vec[] = [[6, 0, 0], [0, 3, 0], [0, 0, 3]];
const [X6, Y3, Z3] = CORNERS;
const N: Vec = [1 / 3, 2 / 3, 2 / 3];

/** Every basket that costs exactly 6. */
export const BASKETS: Vec[] = [0, 1, 2, 3].flatMap((y) => [0, 1, 2, 3].filter((z) => y + z <= 3).map((z) => [6 - 2 * y - 2 * z, y, z]));
const basket = (s: State): Vec => [s.x, s.y, s.z];
const foundBaskets = (seen: readonly State[]) => BASKETS.filter((p) => seen.some((s) => s.all || String(basket(s)) === String(p)));

/** One letter left out: the equation, the letter, and a piece of the plane. */
const MISSING: { equation: string; letter: string; corners: Vec[] }[] = [
  { equation: "2y + 2z = 6", letter: "x", corners: [Y3, Z3, [6.4, 0, 3], [6.4, 3, 0]] },
  { equation: "x + 2z = 6", letter: "y", corners: [X6, Z3, [0, 4, 3], [6, 4, 0]] },
  { equation: "x + 2y = 6", letter: "z", corners: [X6, Y3, [0, 3, 3.6], [6, 0, 3.6]] },
];

const cartesian = {
  "plane-shop": {
    start: { all: 0 },
    act: (s, does) => (does === "all" && !s.all ? { ...s, all: 1 } : null),
    values: (s, seen) => {
      const cost = valueAt(basket(s));
      return { items: basket(s).map((n, i) => ["🍎", "🍌", "🍪"][i].repeat(n)).join(" ") || "–", cost: num(cost), left: num(6 - cost), over: num(cost - 6), found: num(foundBaskets(seen).length), total: num(BASKETS.length) };
    },
    say: (s) => (valueAt(basket(s)) === 6 ? "right" : valueAt(basket(s)) < 6 ? "less" : "more"),
    found: (seen) => foundBaskets(seen).length > 3,
    draw: (s, seen) => {
      const g = axes(space());
      const found = foundBaskets(seen);
      if (found.length > 3) g.poly(CORNERS, C.top, 0.45);
      for (const p of found) g.dot(p, C.ok, 8);
      return valueAt(basket(s)) === 6 ? g : g.dot(basket(s), C.red, 7);
    },
  },
  "plane-intercepts": {
    draw: ({ n }) => {
      const g = axes(space());
      const open = CORNERS.slice(0, n);
      if (n >= 3) g.poly(open);
      else if (n === 2) g.line(X6, Y3, C.edge);
      open.forEach((p, i) => g.dot(p, C.ok, 7).text(p, [12, -2, -22][i], [14, 26, 4][i], ["6", "3", "3"][i], C.ok, plain));
      return g;
    },
  },
  "plane-change": {
    values: (s) => ({ d: num(s.d), a: num(s.a), equation: `${s.a === 1 ? "" : num(s.a)}x + 2y + 2z = ${num(s.d)}` }),
    say: (s) => (s.d !== 6 && s.a === 1 ? "slide" : s.a !== 1 && s.d === 6 ? "tilt" : s.a !== 1 ? "both" : "same"),
    found: (seen) => seen.some((s) => s.d !== 6) && seen.some((s) => s.a !== 1),
    draw: ({ a, d }) => axes(space({ cy: 182, S: 40 }), 8.3, 4.7, 4.4).poly(CORNERS, C.top, 0.12, C.soft, 1.5, "5 5").poly([[d / a, 0, 0], [0, d / 2, 0], [0, 0, d / 2]], C.top, 0.7),
  },
  "plane-missing": {
    values: (s) => ({ equation: MISSING[s.i].equation, letter: MISSING[s.i].letter }),
    say: (s) => (s.i === 2 ? "wall" : "free"),
    draw: (s) => axes(space({ S: 42 })).poly(MISSING[s.i].corners),
  },
  "plane-coefficients": {
    draw: ({ n }) => {
      const [p, q]: Vec[] = [[-1.1, 0.9, 0], [1.7, -0.5, 0]];
      const g = new Board().table();
      if (n >= 3) g.arrow(p, q, C.ok, 4, 6);
      g.dot(p, C.red, 6).text(p, -24, 6, "P", C.red).dot(q, C.red, 6).text(q, 12, 6, "Q", C.red);
      return n >= 4 ? g.pencil(p).right(p, add(q, p, -1)).text([p[0], p[1], 3], -26, 14, "n", C.ink, plain) : g;
    },
  },
  "plane-label": {
    draw: () => {
      const t: Vec = [2, 1, 1];
      return axes(space()).poly(CORNERS).pencil(t, 2.2, 1, N).dot(t).text(add(t, N, 2.2), 10, 0, "n = (1, 2, 2)", C.ink, { it: false, size: 16 });
    },
  },
} satisfies Partial<Record<SceneName, Scene>>;

/* ── Three points ─────────────────────────────────────────────────── */

const LEGS: Vec[] = [[-1.6, 1.1, 0], [1.6, 1.1, 0], [0, -1.4, 0]];
const NAMES = ["A", "B", "C"];
const SEAT: Vec[] = [[-2.3, -1.9, 0], [2.3, -1.9, 0], [2.3, 1.7, 0], [-2.3, 1.7, 0]];

/** A seat on its first `n` legs. */
function seat(n: number, turn: Turn, pencil = false): Board {
  const g = new Board({ S: 48, cy: 170 });
  const legs = LEGS.slice(0, n);
  for (const p of legs) g.line([p[0], p[1], -2.4], p, C.leg, 8);
  g.poly(SEAT.map(turn));
  if (pencil) g.pencil([-0.9, -0.5, 0], 2.4);
  legs.forEach((p, i) => g.dot(p, C.ink, 6).text(p, 9, -8, NAMES[i]));
  return g;
}
const still: Turn = (p) => p;
/** How far C is from the line AB; 0 when it stands on it. */
const offLine = (s: State) => 2.5 * (1 - s.t / 10);

const threePoints = {
  "plane-stool": {
    say: (s) => ["one", "two", "three"][s.legs - 1],
    found: (seen) => seen.some((s) => s.legs === 3 && s.t) && seen.some((s) => s.legs < 3 && s.t),
    draw: (s) => {
      const t = s.t * RAD;
      return seat(s.legs, s.legs === 1 ? near(LEGS[0], (p) => rollB(t)(rollA(t * 0.8)(p))) : s.legs === 2 ? near(LEGS[0], rollA(t)) : still);
    },
  },
  "plane-row": {
    values: (s) => ({ length: num(3.2 * offLine(s)) }),
    say: (s) => (s.t === 10 ? "many" : "one"),
    found: (seen) => seen.some((s) => s.t === 10),
    draw: (s) => {
      const flat = s.t === 10;
      const c: Vec = [0.4, 1.1 - offLine(s), 0];
      const g = new Board({ S: 48, cy: 185 });
      for (const t of flat ? [-36, -18, 0, 18, 36] : [0]) g.poly([[-2.4, -1.9, 0], [2.4, -1.9, 0], [2.4, 1.6, 0], [-2.4, 1.6, 0]].map(near(LEGS[0], rollA(t * RAD))), C.top, flat ? 0.3 : 0.72);
      g.line([-2.4, 1.1, 0], [2.4, 1.1, 0], C.soft, 1.5, "5 5").arrow(LEGS[0], LEGS[1], C.blue).arrow(LEGS[0], c, C.lilac, flat ? 7 : 4);
      [LEGS[0], LEGS[1], c].forEach((p, i) => {
        const colour = i === 2 && flat ? C.red : C.ink;
        g.dot(p, colour, 6).text(p, i === 0 ? -22 : 9, i === 2 ? -10 : 20, NAMES[i], colour);
      });
      return g;
    },
  },
  "plane-abc": {
    draw: ({ n }) => {
      const g = axes(space());
      if (n >= 3) g.poly(CORNERS);
      if (n >= 1) g.arrow(X6, Y3, C.blue).arrow(X6, Z3, C.lilac);
      if (n >= 2) g.pencil(X6, 3, 1, N);
      CORNERS.forEach((p, i) => g.dot(p, C.ink, 6).text(p, i === 1 ? 0 : -24, i === 1 ? 26 : 4, NAMES[i]));
      return g;
    },
  },
  "plane-product": {
    draw: ({ n }) => {
      const [at, u, w]: Vec[] = [[-0.8, 0.5, 0], [2.4, 0.9, 0], [0.1, -1.9, 0]];
      const g = new Board({ yaw: -0.75 }).table();
      /** Every direction at 90° to one arrow: the spokes of a wheel round its axle. */
      const wheel = (d: Vec, colour: string) => {
        const L = Math.hypot(d[0], d[1]);
        const spoke = (t: number, r: number) => add(at, [(-d[1] / L) * Math.cos(t), (d[0] / L) * Math.cos(t), Math.sin(t)], r);
        for (let i = 0; i < 8; i += 1) g.line(spoke((i * Math.PI) / 8, -1.5), spoke((i * Math.PI) / 8, 1.5), colour, 2);
        g.path(Array.from({ length: 41 }, (_, i) => spoke((i * Math.PI) / 20, 1.5)), colour, 2);
      };
      if (n >= 2) wheel(u, "#6f94dd");
      if (n >= 3) wheel(w, "#a98be0");
      g.arrow(at, add(at, u), C.blue).arrow(at, add(at, w), C.lilac).text(add(at, u), 10, 6, "B").text(add(at, w), 8, -6, "C");
      if (n === 1 || n >= 3) g.pencil(at);
      return g.dot(at).text(at, -24, 18, "A");
    },
  },
  "plane-tripod": { draw: () => seat(3, still, true) },
} satisfies Partial<Record<SceneName, Scene>>;

/* ── A line in the plane: a door on its hinge ─────────────────────── */

const TOUCH = 50;
const DOOR = 2.75;
const HIGH = 3;
const P: Vec = [2.2 * Math.cos(TOUCH * RAD), 2.2 * Math.sin(TOUCH * RAD), 1.2];

function doorAt(angles: readonly number[], withP = true): Board {
  const g = new Board({ S: 62, cx: 205, cy: 262, tilt: 27 });
  const fan = angles.length > 1;
  const hit = !fan && angles[0] === TOUCH;
  const drawP = () => withP && g.line([P[0], P[1], 0], P, C.soft, 2, "4 4").dot(P, hit ? C.ok : C.red, 8).text(P, 12, 6, "P", hit ? C.ok : C.red);
  g.path(Array.from({ length: 35 }, (_, i) => [DOOR * Math.cos(i * 5 * RAD), DOOR * Math.sin(i * 5 * RAD), 0]), "#9ccbe6", 2);
  // P stands in front of the door or behind it.
  if (angles[0] > TOUCH) drawP();
  for (const d of angles) {
    const [a, b] = [DOOR * Math.cos(d * RAD), DOOR * Math.sin(d * RAD)];
    g.poly([O, [a, b, 0], [a, b, HIGH], [0, 0, HIGH]], hit ? C.ok : C.top, fan ? 0.4 : 0.66, hit ? C.ok : C.edge);
  }
  if (angles[0] <= TOUCH) drawP();
  return g.line(O, [0, 0, HIGH], C.blue, 7).text([0, 0, HIGH], -22, 4, "L", C.blue);
}

const lineIn = {
  "plane-door": {
    say: (s) => (s.t === TOUCH ? "touch" : Math.abs(s.t - TOUCH) <= 15 ? "near" : "far"),
    found: (seen) => seen.some((s) => s.t === TOUCH),
    draw: (s) => doorAt([s.t]),
  },
  "plane-line-point": {
    // d is √2 long, AP is √18 long, and they are at 90°.
    draw: ({ n }) => {
      const [at, d]: Vec[] = [[-2, 0.6, 0], [0, -Math.SQRT2, 0]];
      const to = add(at, [Math.sqrt(18), 0, 0]);
      const g = new Board({ tilt: 38, S: 48, yaw: -0.4 }).table().line(add(at, d, -0.9), add(at, d, 1.85), C.blue).text(add(at, d, 1.85), 8, -4, "L", C.blue);
      if (n >= 1) g.arrow(at, add(at, d), C.blue, 6);
      if (n >= 2) g.arrow(at, to, C.lilac, 4, 6);
      if (n >= 3) g.pencil(at);
      return g.dot(at).text(at, -24, 16, "A").dot(to, C.red, 7).text(to, 12, 6, "P", C.red);
    },
  },
  "plane-lie": {
    say: (s) => (s.stand ? "stand" : "lie"),
    found: (seen) => different(seen, "stand") === 2,
    draw: (s) => {
      const g = new Board({ cy: 200 });
      if (s.stand) return g.line(O, [0, 0, -2.4], C.blue, 5).table(3, 2.1, false).line(O, [0, 0, 3.4], C.blue, 5).right(O, [1, 0, 0]).arrow(O, [0, 0, 2], C.pencil, 8).text([0, 0, 3.4], 12, 10, "L", C.blue).text([0, 0, 1.6], 14, 6, "d", C.ink, plain);
      return g.table().line([-3.8, 0.4, 0], [3.8, -0.4, 0], C.blue, 5).arrow([-1, 0.105, 0], [1.2, -0.126, 0], C.pencil, 8).text([3.8, -0.4, 0], 6, 6, "L", C.blue).text(O, 0, 28, "d", C.ink, plain);
    },
  },
  "plane-hinge": {
    draw: ({ n }) => {
      const [low, high]: Vec[] = [[0, 0, 0.7], [0, 0, 2.3]];
      const g = doorAt([TOUCH]);
      if (n >= 2) g.arrow(low, P, C.lilac, 4, 8);
      if (n >= 3) g.arrow(high, P, C.pencil, 4, 8).dot(high).text(high, -22, 6, "B");
      return g.arrow(low, [0, 0, 1.6], C.ink).dot(low).text(low, -24, 6, "A").text([0, 0, 1.4], -22, 0, "d", C.ink, plain);
    },
  },
  "plane-book": { draw: () => doorAt([10, 40, 70, 100, 130, 160], false) },
} satisfies Partial<Record<SceneName, Scene>>;

/* ── Is the point in the plane? ───────────────────────────────────── */

/** How far P is from A along the table. */
const OFF = Math.sqrt(8);
export const angleAt = (h: number) => Math.atan2(OFF, h);

/** The table, the pencil at A, and the arrow from A to a point h units above the plane (below it when h < 0). */
function arrowTo(h: number, yaw: number, showH = false): Board {
  const g = new Board({ yaw });
  const at: Vec = [-OFF / 2, 0, 0];
  const foot = add(at, [OFF, 0, 0]);
  const to = add(foot, [0, 0, h]);
  const flat = Math.abs(h) < 1e-9;
  const colour = flat ? C.ok : C.red;
  const angle = angleAt(h);
  const arrow = () => g.arrow(at, to, colour, 4, 7);
  const corner = () => (flat ? g.right(at, [1, 0, 0], C.ok, 0.5) : g.path(Array.from({ length: 25 }, (_, i) => add(at, [Math.sin((angle * i) / 24), 0, Math.cos((angle * i) / 24)], 0.75)), colour));
  const drop = () => {
    if (flat) return;
    g.line(foot, to, C.soft, 2, "5 5");
    if (showH) g.text([foot[0], 0, h / 2], 10, 6, "h", C.soft);
  };
  const dot = () => g.dot(to, colour, 7).text(to, 11, h < 0 ? 20 : -8, "P", colour);
  // What is under the table is drawn first, and seen through it.
  if (h < 0) {
    drop();
    arrow();
    dot();
  }
  g.table();
  corner();
  if (h >= 0) {
    drop();
    arrow();
  }
  g.pencil(at);
  if (h >= 0) dot();
  return g.dot(at, C.ink, 4.5).text(at, -24, 14, "A").text(add(at, [0, 0, 3]), -26, 16, "n", C.ink, plain);
}

const STARTS: { name: string; at: string; then: string }[] = [
  { name: "A", at: "(2, 1, 1)", then: "(2⅓, 1⅔, 1⅔)" },
  { name: "B", at: "(6, 0, 0)", then: "(6⅓, ⅔, ⅔)" },
  { name: "C", at: "(2, 3, −1)", then: "(2⅓, 3⅔, −⅓)" },
];

const typed = (s: State): Vec => [s.x, s.y, s.z];
const isZero = (v: number) => Math.abs(v) < 1e-9;
/** How far from the plane, in words: every 3 of the value is 1 unit. */
export function unitsAway(value: number): string {
  const gap = Math.abs(value - 6) / 3;
  if (isZero(gap - 1 / 3)) return "⅓ of a unit";
  if (isZero(gap - 2 / 3)) return "⅔ of a unit";
  return isZero(gap - Math.round(gap)) ? `${num(gap)} ${Math.round(gap) === 1 ? "unit" : "units"}` : `about ${num(gap)} units`;
}

const pointIn = {
  "plane-height": {
    start: { round: 0 },
    act: (s, does) => ({ ...s, round: s.round + (does === "left" ? -1 : 1) }),
    values: (s) => ({ angle: `${Math.round(angleAt(s.h) / RAD)}°`, value: num(6 + 3 * s.h) }),
    say: (s) => (s.h === 0 ? "in" : s.h > 0 ? "above" : "under"),
    found: (seen) => seen.some((s) => s.h === 0),
    draw: (s) => arrowTo(s.h, -0.3 + 0.3 * s.round),
  },
  "plane-unit": {
    start: { A: 0, B: 0, C: 0 },
    act: (s, does) => (s[does] ? null : { ...s, [does]: 1 }),
    values: (s) => Object.fromEntries(STARTS.map((p) => [p.name, s[p.name] ? `${p.then}: 9` : `${p.at}: 6`])),
    say: (s) => (STARTS.every((p) => s[p.name]) ? "all" : "some"),
    found: (seen) => STARTS.every((p) => seen.at(-1)?.[p.name]),
    draw: (s) => {
      // Flat on the paper: the plane seen from its edge, 92 px for 1 unit.
      const g = new Board();
      const [Y, U] = [246, 92];
      const words = (x: number, y: number, t: string, fill: string, fontSize: number, textAnchor = "start") => g.put("text", { x, y, fill, fontSize, fontWeight: 700, textAnchor }, t);
      const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, strokeWidth: number) => g.put("line", { x1, y1, x2, y2, stroke, strokeWidth, strokeLinecap: "round" });
      line(52, Y, 462, Y, C.edge, 7);
      words(460, Y + 62, "the plane, seen from its edge", C.soft, 15, "end");
      line(28, Y, 28, Y - 2 * U, C.soft, 2);
      words(8, Y - 2 * U - 16, "units from the plane", C.soft, 14);
      for (const k of [0, 1, 2]) {
        line(22, Y - k * U, 34, Y - k * U, C.soft, 2);
        words(12, Y - k * U + 5, String(k), C.soft, 15, "middle");
      }
      STARTS.forEach((p, i) => {
        const [x, up] = [112 + i * 138, s[p.name]];
        const y = Y - up * U;
        if (up) line(x, Y - 6, x, y + 12, C.pencil, 5);
        words(x + 14, y - (up ? 6 : 13), up ? "9" : "6", up ? C.red : C.ok, 24);
        words(x, Y + 28, `${p.name} ${p.at}`, C.ink, 16, "middle");
        g.put("circle", { cx: x, cy: y, r: 9, fill: up ? C.red : C.ok, stroke: "#fff", strokeWidth: 2.5 });
      });
      return g;
    },
  },
  "plane-proof": {
    // The questions are about a point that may be off the plane, then in it, then h units above it.
    draw: ({ k }) => arrowTo(k === 0 || k === 6 ? 1.2 : 0, -0.3, k === 6),
  },
  "plane-lift": {
    values: (s) => {
      const value = valueAt(typed(s));
      return { value: num(value), gap: num(Math.abs(value - 6)), away: unitsAway(value) };
    },
    say: (s) => {
      const value = valueAt(typed(s));
      return isZero(value - 6) ? "ours" : value > 22 ? "high" : value < -1.2 ? "low" : value > 6 ? "above" : "below";
    },
    glide: (s) => valueAt(typed(s)),
    draw: (s, _, value) => {
      // 14 px for 1 of the value, so 42 px is 1 unit.
      const g = new Board();
      const Y = (n: number) => 330 - n * 14;
      const X = 118;
      const roof = Y(21) - 20;
      const words = (x: number, y: number, t: string, fill: string, fontSize: number, fontWeight: number, textAnchor = "start") => g.put("text", { x, y, fill, fontSize, fontWeight, textAnchor }, t);
      g.put("rect", { x: X, y: roof, width: 246, height: Y(0) - Y(21) + 28, rx: 8, fill: "#fff", fillOpacity: 0.62, stroke: "#a9d3ec" });
      for (let f = 0; f <= 21; f += 3) {
        const ours = f === 6;
        g.put("line", { x1: X, x2: X + 246, y1: Y(f), y2: Y(f), stroke: ours ? C.ok : C.top, strokeWidth: ours ? 6 : 3 });
        words(X - 12, Y(f) + 6, String(f), ours ? C.ok : C.soft, 17, ours ? 800 : 600, "end");
      }
      words(X + 16, Y(6) - 9, "our plane", C.ok, 15, 700);
      g.put("path", { d: `M386 ${Y(12)}h10M391 ${Y(12)}V${Y(15)}M386 ${Y(15)}h10`, stroke: C.soft, strokeWidth: 2, fill: "none" });
      words(402, Y(13.5) + 5, "1 unit", C.soft, 15, 400);
      const at = Y(Math.max(-1.2, Math.min(22, value)));
      g.put("line", { x1: 306, x2: 306, y1: roof, y2: at, stroke: C.soft, strokeWidth: 2 });
      return g.put("circle", { cx: 306, cy: at, r: 11, fill: isZero(value - 6) ? C.ok : C.red, stroke: "#fff", strokeWidth: 3 });
    },
  },
} satisfies Partial<Record<SceneName, Scene>>;

export const PLANES = { ...directions, ...normal, ...cartesian, ...threePoints, ...lineIn, ...pointIn };
