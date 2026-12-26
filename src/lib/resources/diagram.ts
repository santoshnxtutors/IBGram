import { evaluate, parse, type Node } from "@/lib/studio/maths";

import { normaliseMaths } from "./marking";

/**
 * Diagrams in question text: a fenced block on its own lines,
 *
 *     ```diagram
 *     { "kind": "network", "alt": "…", … }
 *     ```
 *
 * turned into an SVG string. Three kinds: "network" (graph theory), "plane"
 * (coordinate geometry, function graphs, statistics charts, and plain
 * geometry figures with axes off) and "tree" (probability trees).
 *
 * Pure and deterministic: no DOM, no randomness, no server-only imports, so
 * the importer CLI, the server renderer and a client preview all draw the same
 * picture. Nothing the author writes reaches the SVG unescaped: every label is
 * plain text (a few maths touches: single letters italic, `x_1` and `x^2` as
 * sub/superscripts), functions go through the Studio's tree-walking parser,
 * never `eval`, and every number is checked finite and bounded before use.
 */

/* ------------------------------------------------------------------ the spec */

export type DiagramWidth = "small" | "medium" | "large";
type Pt = [number, number];
type Common = { alt: string; caption?: string; width?: DiagramWidth };

export type NetworkVertex = string | { id: string; x?: number; y?: number; label?: string };
export type NetworkEdge =
  | { from: string; to: string; weight?: number | string; directed?: boolean; label?: string }
  | [string, string]
  | [string, string, number | string];
export type NetworkSpec = Common & {
  kind: "network";
  vertices: NetworkVertex[];
  edges?: NetworkEdge[];
  directed?: boolean;
  highlight?: string[];
};

type Ticks = number | string | false;
export type PlaneElement =
  | { fn: string; domain?: Pt; label?: string; labelAt?: number; dashed?: boolean }
  | { point: Pt; label?: string; pos?: string; open?: boolean }
  | { segment: [Pt, Pt]; label?: string; dashed?: boolean }
  | { line: [Pt, Pt]; label?: string; dashed?: boolean }
  | { polygon: Pt[]; fill?: boolean; labels?: string[]; sides?: string[]; dashed?: boolean }
  | { circle: { c: Pt; r: number; label?: string; dashed?: boolean } }
  | { angle: { at: Pt; from: Pt; to: Pt; label?: string; right?: boolean } }
  | { vector: { from: Pt; to: Pt; label?: string } }
  | { asymptote: { x?: number; y?: number; label?: string } }
  | { shade: { fn: string; fn2?: string; from: number; to: number } }
  | { text: { at: Pt; value: string } }
  | { bars: { x0: number; x1: number; h: number }[] }
  | { box: { min: number; q1: number; median: number; q3: number; max: number; y?: number; outliers?: number[] } };

export type PlaneSpec = Common & {
  kind: "plane";
  xRange?: Pt;
  yRange?: Pt;
  axes?: boolean | "x" | "y";
  grid?: boolean;
  equal?: boolean;
  xLabel?: string;
  yLabel?: string;
  ticks?: Ticks | { x?: Ticks; y?: Ticks };
  elements: PlaneElement[];
};

export type TreeBranch = { label: string; p?: number | string; outcome?: string; children?: TreeBranch[] };
export type TreeSpec = Common & { kind: "tree"; branches: TreeBranch[]; outcomes?: boolean };

export type DiagramSpec = NetworkSpec | PlaneSpec | TreeSpec;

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

const WIDTHS: Record<DiagramWidth, number> = { small: 300, medium: 440, large: 600 };
const FS = 13; // base font size, user units (≈ px at full size)

export class DiagramError extends Error {}

/* ------------------------------------------------------- blocks inside text */

export type DiagramBlock = { body: string; closed: boolean };

const OPEN = /^[ \t]*```diagram[ \t]*$/;
const CLOSE = /^[ \t]*```[ \t]*$/;

/**
 * Every ```diagram block replaced by what `swap` returns. A block opens on a
 * line of its own and closes at the next ``` line; with no closing line it
 * runs to the end of the text (and `closed` is false).
 */
export function replaceDiagrams(text: string, swap: (block: DiagramBlock, index: number) => string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let index = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!OPEN.test(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !CLOSE.test(lines[end])) end += 1;
    const closed = end < lines.length;
    out.push(swap({ body: lines.slice(i + 1, end).join("\n"), closed }, index));
    index += 1;
    i = end;
  }
  return out.join("\n");
}

export function hasDiagram(text: string): boolean {
  return text.split(/\r?\n/).some((line) => OPEN.test(line));
}

/** JSON in, a checked spec or the reasons out. */
export function readDiagram(body: string): { spec: DiagramSpec } | { errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (error) {
    return { errors: [`not valid JSON (${error instanceof Error ? error.message.slice(0, 80) : "parse error"})`] };
  }
  const errors = diagramSpecErrors(raw);
  return errors.length ? { errors } : { spec: raw as DiagramSpec };
}

/** Every problem with every diagram block in a text field, for the importer and the admin computer check. */
export function diagramErrors(text: string): string[] {
  const errors: string[] = [];
  replaceDiagrams(text, (block, i) => {
    const where = `Diagram ${i + 1}`;
    if (i === DIAGRAM_LIMITS.perText) errors.push(`more than ${DIAGRAM_LIMITS.perText} diagrams in one text: split the question`);
    if (!block.closed) errors.push(`${where}: no closing \`\`\` line`);
    else {
      const read = readDiagram(block.body);
      if ("errors" in read) for (const e of read.errors) errors.push(`${where}: ${e}`);
    }
    return "";
  });
  return errors;
}

/* ---------------------------------------------------------------- validation */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= DIAGRAM_LIMITS.abs;
const isPt = (v: unknown): v is Pt => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
const isRange = (v: unknown): v is Pt => isPt(v) && v[1] - v[0] >= 1e-6;

type Say = (message: string) => void;

function textCheck(v: unknown, name: string, max: number, say: Say, required = false): void {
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

function unknownKeys(o: Record<string, unknown>, allowed: string[], name: string, say: Say): void {
  for (const key of Object.keys(o)) if (!allowed.includes(key)) say(`${name}: unknown field "${key}"`);
}

function fnCheck(v: unknown, name: string, say: Say): void {
  if (typeof v !== "string" || !v.trim()) return say(`${name} must be an expression in x`);
  if (v.length > DIAGRAM_LIMITS.fn) return say(`${name} is over ${DIAGRAM_LIMITS.fn} characters`);
  try {
    parse(fnSource(v));
  } catch (error) {
    say(`${name} "${v.slice(0, 40)}" does not parse: ${error instanceof Error ? error.message.slice(0, 100) : ""}`);
  }
}

const COMMON = ["kind", "alt", "caption", "width"];

/** Short, specific reasons a spec cannot be drawn; empty when it can. At most 12. */
export function diagramSpecErrors(raw: unknown): string[] {
  const errors: string[] = [];
  const say: Say = (m) => {
    if (errors.length < 12) errors.push(m);
  };
  if (!isObj(raw)) return ["the diagram must be a JSON object { … }"];
  const kind = raw.kind;
  if (kind !== "network" && kind !== "plane" && kind !== "tree") {
    say(`kind must be "network", "plane" or "tree"`);
    return errors;
  }
  textCheck(raw.alt, "alt", DIAGRAM_LIMITS.alt, (m) => say(m === "alt is required" ? "alt is required: describe the diagram in words" : m), true);
  textCheck(raw.caption, "caption", DIAGRAM_LIMITS.caption, say);
  if (raw.width !== undefined && !(typeof raw.width === "string" && Object.hasOwn(WIDTHS, raw.width))) say(`width is "small", "medium" or "large"`);
  if (kind === "network") networkErrors(raw, say);
  else if (kind === "plane") planeErrors(raw, say);
  else treeErrors(raw, say);
  return errors;
}

const VERTEX_ID = /^[A-Za-z0-9_'′]{1,12}$/;

function networkErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "vertices", "edges", "directed", "highlight"], "network", say);
  if (raw.directed !== undefined && typeof raw.directed !== "boolean") say("directed is true or false");
  const vertices = raw.vertices;
  if (!Array.isArray(vertices) || vertices.length === 0) return say("vertices: list at least one vertex");
  if (vertices.length > DIAGRAM_LIMITS.vertices) return say(`more than ${DIAGRAM_LIMITS.vertices} vertices`);
  const ids = new Set<string>();
  let placed = 0;
  vertices.forEach((v, i) => {
    const name = `vertex ${i + 1}`;
    const id = typeof v === "string" ? v : isObj(v) ? v.id : undefined;
    if (typeof id !== "string" || !VERTEX_ID.test(id)) return say(`${name}: id is 1–12 letters or digits (no spaces or hyphens)`);
    if (ids.has(id)) say(`vertex "${id}" is listed twice`);
    ids.add(id);
    if (isObj(v)) {
      unknownKeys(v, ["id", "x", "y", "label"], `vertex "${id}"`, say);
      textCheck(v.label, `vertex "${id}" label`, DIAGRAM_LIMITS.label, say);
      const has = v.x !== undefined || v.y !== undefined;
      if (has && !(isNum(v.x) && isNum(v.y))) say(`vertex "${id}": x and y must both be numbers`);
      if (has) placed += 1;
    }
  });
  if (placed > 0 && placed < vertices.length) say("give x and y for every vertex, or for none (circle layout)");

  const edges = raw.edges ?? [];
  if (!Array.isArray(edges)) return say("edges must be a list");
  if (edges.length > DIAGRAM_LIMITS.edges) return say(`more than ${DIAGRAM_LIMITS.edges} edges`);
  const pairs = new Map<string, number>();
  const loops = new Map<string, number>();
  edges.forEach((e, i) => {
    const name = `edge ${i + 1}`;
    const edge = readEdge(e);
    if (!edge) return say(`${name}: write {"from": "A", "to": "B"} or ["A", "B", 5]`);
    if (isObj(e)) unknownKeys(e, ["from", "to", "weight", "directed", "label"], name, say);
    for (const end of [edge.from, edge.to]) if (!ids.has(end)) say(`${name}: no vertex "${String(end).slice(0, 12)}"`);
    if (edge.weight !== undefined && !isNum(edge.weight) && !(typeof edge.weight === "string" && edge.weight.length <= 12 && !edge.weight.includes("$"))) {
      say(`${name}: weight is a number or short text`);
    }
    textCheck(edge.label, `${name} label`, DIAGRAM_LIMITS.label, say);
    if (edge.directed !== undefined && typeof edge.directed !== "boolean") say(`${name}: directed is true or false`);
    if (edge.from === edge.to) {
      const n = (loops.get(edge.from) ?? 0) + 1;
      loops.set(edge.from, n);
      if (n === 3) say(`vertex "${edge.from}" has more than 2 loops`);
    } else {
      const key = pairKey(edge.from, edge.to);
      const n = (pairs.get(key) ?? 0) + 1;
      pairs.set(key, n);
      if (n === DIAGRAM_LIMITS.parallel + 1) say(`more than ${DIAGRAM_LIMITS.parallel} edges between ${edge.from} and ${edge.to}`);
    }
  });
  if (raw.highlight !== undefined) {
    if (!Array.isArray(raw.highlight)) return say('highlight is a list like ["A-B", "B-C"]');
    for (const h of raw.highlight) {
      const ends = typeof h === "string" ? h.split("-") : [];
      if (ends.length !== 2) say(`highlight "${String(h).slice(0, 20)}": write it as "A-B"`);
      else if (!pairs.has(pairKey(ends[0], ends[1])) && !(ends[0] === ends[1] && loops.has(ends[0]))) say(`highlight "${h}": there is no edge ${h}`);
    }
  }
}

type Edge = { from: string; to: string; weight?: number | string; directed?: boolean; label?: string };

function readEdge(e: unknown): Edge | null {
  if (Array.isArray(e)) {
    if ((e.length !== 2 && e.length !== 3) || typeof e[0] !== "string" || typeof e[1] !== "string") return null;
    return { from: e[0], to: e[1], weight: e[2] as number | string | undefined };
  }
  if (isObj(e) && typeof e.from === "string" && typeof e.to === "string") return e as unknown as Edge;
  return null;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

const ELEMENTS: Record<string, string[]> = {
  fn: ["domain", "label", "labelAt", "dashed"],
  point: ["label", "pos", "open"],
  segment: ["label", "dashed"],
  line: ["label", "dashed"],
  polygon: ["fill", "labels", "sides", "dashed"],
  circle: [],
  angle: [],
  vector: [],
  asymptote: [],
  shade: [],
  text: [],
  bars: [],
  box: [],
};
const POSITIONS = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function ticksCheck(v: unknown, name: string, say: Say): void {
  if (v === undefined || v === false) return;
  const step = tickStep(v as Ticks);
  if (step === null || !(step > 0)) say(`${name} is a positive step like 1, 0.5 or "pi/2", or false`);
}

function planeErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "xRange", "yRange", "axes", "grid", "equal", "xLabel", "yLabel", "ticks", "elements"], "plane", say);
  for (const r of ["xRange", "yRange"] as const) {
    if (raw[r] === undefined) continue;
    if (!isPt(raw[r])) say(`${r} is [low, high] with numbers`);
    else if (!isRange(raw[r])) say(`${r} is reversed or empty: write [low, high]`);
  }
  if (raw.axes !== undefined && typeof raw.axes !== "boolean" && raw.axes !== "x" && raw.axes !== "y") say('axes is true, false, "x" or "y"');
  for (const b of ["grid", "equal"]) if (raw[b] !== undefined && typeof raw[b] !== "boolean") say(`${b} is true or false`);
  textCheck(raw.xLabel, "xLabel", 24, say);
  textCheck(raw.yLabel, "yLabel", 24, say);
  if (isObj(raw.ticks)) {
    unknownKeys(raw.ticks, ["x", "y"], "ticks", say);
    ticksCheck(raw.ticks.x, "ticks.x", say);
    ticksCheck(raw.ticks.y, "ticks.y", say);
  } else ticksCheck(raw.ticks, "ticks", say);

  const elements = raw.elements;
  if (!Array.isArray(elements) || elements.length === 0) return say("elements: list at least one element");
  let count = 0;
  let curves = 0;
  let needsRanges = false;
  elements.forEach((el, i) => {
    if (!isObj(el)) return say(`element ${i + 1} must be an object`);
    const kinds = Object.keys(el).filter((k) => Object.hasOwn(ELEMENTS, k));
    if (kinds.length !== 1) {
      return say(
        kinds.length === 0
          ? `element ${i + 1}: unknown element (use ${Object.keys(ELEMENTS).join(", ")})`
          : `element ${i + 1}: one of ${kinds.join(", ")} per element`,
      );
    }
    const kind = kinds[0];
    const name = `element ${i + 1} (${kind})`;
    const s: Say = (m) => say(`${name}: ${m}`);
    unknownKeys(el, [kind, ...ELEMENTS[kind]], name, say);
    count += kind === "bars" && Array.isArray(el.bars) ? el.bars.length : 1;
    if (kind === "fn" || kind === "line" || kind === "shade" || kind === "asymptote") needsRanges = true;
    if (kind === "fn" || kind === "shade") curves += 1;
    elementErrors(kind, el, s);
  });
  if (count > DIAGRAM_LIMITS.elements) say(`more than ${DIAGRAM_LIMITS.elements} elements`);
  if (curves > DIAGRAM_LIMITS.curves) say(`more than ${DIAGRAM_LIMITS.curves} fn and shade elements`);
  if (needsRanges && (!isRange(raw.xRange) || !isRange(raw.yRange))) say("fn, line, shade and asymptote need xRange and yRange");
  const tickCount = (r: unknown, t: unknown) => {
    const step = tickStep(t as Ticks);
    return isRange(r) && step ? (r[1] - r[0]) / step : 0;
  };
  const tx = isObj(raw.ticks) ? raw.ticks.x : raw.ticks;
  const ty = isObj(raw.ticks) ? raw.ticks.y : raw.ticks;
  if (tickCount(raw.xRange, tx) > 60 || tickCount(raw.yRange, ty) > 60) say("ticks are too close: more than 60 on an axis");
}

function elementErrors(kind: string, el: Record<string, unknown>, say: Say): void {
  const label = (v: unknown, name = "label") => textCheck(v, name, DIAGRAM_LIMITS.label, say);
  const bool = (v: unknown, name: string) => v !== undefined && typeof v !== "boolean" && say(`${name} is true or false`);
  const pt = (v: unknown, name: string) => !isPt(v) && say(`${name} is [x, y] with numbers`);
  const inner = (allowed: string[]): Record<string, unknown> | null => {
    const o = el[kind];
    if (!isObj(o)) {
      say(`write {"${kind}": {${allowed.slice(0, 3).map((a) => `"${a}": …`).join(", ")}}}`);
      return null;
    }
    unknownKeys(o, allowed, kind, say);
    return o;
  };
  switch (kind) {
    case "fn": {
      fnCheck(el.fn, "fn", say);
      if (el.domain !== undefined && !isRange(el.domain)) say("domain is [low, high]");
      if (el.labelAt !== undefined && !isNum(el.labelAt)) say("labelAt is an x value");
      label(el.label);
      bool(el.dashed, "dashed");
      return;
    }
    case "point":
      pt(el.point, "point");
      label(el.label);
      bool(el.open, "open");
      if (el.pos !== undefined && !POSITIONS.includes(el.pos as string)) say(`pos is one of ${POSITIONS.join(", ")}`);
      return;
    case "segment":
    case "line": {
      const v = el[kind];
      if (!Array.isArray(v) || v.length !== 2 || !isPt(v[0]) || !isPt(v[1])) say(`${kind} is [[x1, y1], [x2, y2]]`);
      else if (v[0][0] === v[1][0] && v[0][1] === v[1][1]) say("the two points are the same");
      label(el.label);
      bool(el.dashed, "dashed");
      return;
    }
    case "polygon": {
      const v = el.polygon;
      if (!Array.isArray(v) || v.length < 3 || v.length > DIAGRAM_LIMITS.polygon || !v.every(isPt)) {
        say(`polygon is 3–${DIAGRAM_LIMITS.polygon} points [[x, y], …]`);
        return;
      }
      for (const key of ["labels", "sides"] as const) {
        const list = el[key];
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.length > v.length) say(`${key} is a list of up to ${v.length} labels ("" to skip one)`);
        else list.forEach((l, i) => textCheck(l, `${key}[${i}]`, DIAGRAM_LIMITS.label, say));
      }
      bool(el.fill, "fill");
      bool(el.dashed, "dashed");
      return;
    }
    case "circle": {
      const o = inner(["c", "r", "label", "dashed"]);
      if (!o) return;
      pt(o.c, "c");
      if (!isNum(o.r) || o.r <= 0) say("r is a positive number");
      label(o.label);
      bool(o.dashed, "dashed");
      return;
    }
    case "angle": {
      const o = inner(["at", "from", "to", "label", "right"]);
      if (!o) return;
      pt(o.at, "at");
      pt(o.from, "from");
      pt(o.to, "to");
      if (isPt(o.at) && ((isPt(o.from) && same(o.from, o.at)) || (isPt(o.to) && same(o.to, o.at)))) say("from and to must differ from at");
      label(o.label);
      bool(o.right, "right");
      return;
    }
    case "vector": {
      const o = inner(["from", "to", "label"]);
      if (!o) return;
      pt(o.from, "from");
      pt(o.to, "to");
      if (isPt(o.from) && isPt(o.to) && same(o.from, o.to)) say("from and to are the same point");
      label(o.label);
      return;
    }
    case "asymptote": {
      const o = inner(["x", "y", "label"]);
      if (!o) return;
      if ((o.x === undefined) === (o.y === undefined)) say('write {"x": 2} or {"y": 0}');
      else if (!isNum(o.x ?? o.y)) say("the value must be a number");
      label(o.label);
      return;
    }
    case "shade": {
      const o = inner(["fn", "fn2", "from", "to"]);
      if (!o) return;
      fnCheck(o.fn, "fn", say);
      if (o.fn2 !== undefined) fnCheck(o.fn2, "fn2", say);
      if (!isNum(o.from) || !isNum(o.to)) say("from and to are numbers");
      else if (o.to <= o.from) say("from must be less than to");
      return;
    }
    case "text": {
      const o = inner(["at", "value"]);
      if (!o) return;
      pt(o.at, "at");
      textCheck(o.value, "value", DIAGRAM_LIMITS.text, say, true);
      return;
    }
    case "bars": {
      const v = el.bars;
      if (!Array.isArray(v) || v.length === 0) return say('bars is a list like [{"x0": 0, "x1": 10, "h": 4}]');
      v.forEach((b, i) => {
        if (!isObj(b) || !isNum(b.x0) || !isNum(b.x1) || !isNum(b.h)) say(`bar ${i + 1}: x0, x1 and h are numbers`);
        else if (b.x1 <= b.x0) say(`bar ${i + 1}: x0 must be less than x1`);
        else if (b.h < 0) say(`bar ${i + 1}: h is negative`);
        if (isObj(b)) unknownKeys(b, ["x0", "x1", "h"], `bar ${i + 1}`, say);
      });
      return;
    }
    case "box": {
      const o = inner(["min", "q1", "median", "q3", "max", "y", "outliers"]);
      if (!o) return;
      const five = [o.min, o.q1, o.median, o.q3, o.max];
      if (!five.every(isNum)) say("min, q1, median, q3 and max are numbers");
      else if (!(five as number[]).every((v, i, all) => i === 0 || all[i - 1] <= v)) say("needs min ≤ q1 ≤ median ≤ q3 ≤ max");
      if (o.y !== undefined && !isNum(o.y)) say("y is a number");
      if (o.outliers !== undefined && (!Array.isArray(o.outliers) || o.outliers.length > 20 || !o.outliers.every(isNum))) say("outliers is a list of up to 20 numbers");
    }
  }
}

const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];

function treeErrors(raw: Record<string, unknown>, say: Say): void {
  unknownKeys(raw, [...COMMON, "branches", "outcomes"], "tree", say);
  if (raw.outcomes !== undefined && typeof raw.outcomes !== "boolean") say("outcomes is true or false");
  let leaves = 0;
  const walk = (list: unknown, depth: number, where: string): void => {
    if (!Array.isArray(list) || list.length === 0) return say(`${where}: list at least one branch`);
    if (list.length > DIAGRAM_LIMITS.children) say(`${where}: more than ${DIAGRAM_LIMITS.children} branches`);
    if (depth > DIAGRAM_LIMITS.depth) return say(`more than ${DIAGRAM_LIMITS.depth} stages`);
    list.forEach((b, i) => {
      const name = `${where === "branches" ? "branch" : `${where} › branch`} ${i + 1}`;
      if (!isObj(b)) return say(`${name} must be an object`);
      unknownKeys(b, ["label", "p", "outcome", "children"], name, say);
      textCheck(b.label, `${name} label`, 24, say, true);
      if (b.p !== undefined && !(isNum(b.p) && b.p >= 0 && b.p <= 1) && typeof b.p !== "string") {
        say(`${name}: p is a number 0–1 or short text like "1/4"`);
      }
      if (typeof b.p === "string") textCheck(b.p, `${name} p`, 16, say);
      textCheck(b.outcome, `${name} outcome`, DIAGRAM_LIMITS.label, say);
      if (b.children !== undefined) {
        if (b.outcome !== undefined) say(`${name}: outcome goes on a leaf (a branch with no children)`);
        walk(b.children, depth + 1, name);
      } else leaves += 1;
    });
  };
  walk(raw.branches, 1, "branches");
  if (leaves > DIAGRAM_LIMITS.leaves) say(`more than ${DIAGRAM_LIMITS.leaves} leaves`);
}

/* -------------------------------------------------------------- SVG building */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** Two decimals, never -0, never NaN in the output. */
function n(v: number): string {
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
      const unit = /°\s*$|\d\s+$|\/\s*$/.test(before) || (/(^|\s)\($/.test(before) && /^\)/.test(after));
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

function textWidth(text: string, fs = FS): number {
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
type StrokeOpts = { width?: number; dashed?: boolean; opacity?: number; fill?: string; fillOpacity?: number; cls?: string };

/** Collects SVG parts and the box they cover, so the viewBox always fits every label. */
class Canvas {
  private parts: string[] = [];
  private x0 = Infinity;
  private y0 = Infinity;
  private x1 = -Infinity;
  private y1 = -Infinity;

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
    const size = fs !== FS ? ` font-size="${n(fs)}"` : "";
    const a = anchor !== "start" ? ` text-anchor="${anchor}"` : "";
    this.parts.push(`<text x="${n(x)}" y="${n(y + fs * 0.35)}"${a}${size} fill="currentColor" ${clear ? 'stroke-width="2" style="stroke:var(--ac-surface,#fff);paint-order:stroke"' : 'stroke="none"'}>${spans(label, fs)}</text>`);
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
      `role="img" font-size="${FS}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">` +
      `<title>${esc(alt)}</title>${this.parts.join("")}</svg>`
    );
  }
}

const unit = (v: Pt): Pt => {
  const len = Math.hypot(v[0], v[1]);
  return len > 1e-9 ? [v[0] / len, v[1] / len] : [0, -1];
};
const rotate = (v: Pt, a: number): Pt => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];
const add = (a: Pt, b: Pt, k = 1): Pt => [a[0] + b[0] * k, a[1] + b[1] * k];
const poly = (pts: Pt[], close = false) => (pts.length ? pts.map((p, i) => `${i ? "L" : "M"}${n(p[0])} ${n(p[1])}`).join("") + (close ? "Z" : "") : "");

/* ------------------------------------------------------------------ render */

/** The SVG for a spec. Throws `DiagramError` (with the first reason) when the spec is not valid. */
export function renderDiagram(spec: unknown): string {
  const errors = diagramSpecErrors(spec);
  if (errors.length) throw new DiagramError(errors[0]);
  const s = spec as DiagramSpec;
  const width = WIDTHS[s.width ?? "medium"];
  const canvas = new Canvas();
  if (s.kind === "network") drawNetwork(s, width, canvas);
  else if (s.kind === "plane") drawPlane(s, width, canvas);
  else drawTree(s, width, canvas);
  return canvas.svg(s.alt.trim(), width);
}

/* ------------------------------------------------------------- network */

function drawNetwork(spec: NetworkSpec, W: number, c: Canvas): void {
  const verts = spec.vertices.map((v) => (typeof v === "string" ? { id: v, label: v } : { id: v.id, label: v.label ?? v.id, x: v.x, y: v.y }));
  const compact = verts.every((v) => [...v.label].length <= 3);
  const r = compact ? 13 : 3.5;
  const pos = new Map<string, Pt>();

  if (verts.every((v) => v.x !== undefined && v.y !== undefined)) {
    const xs = verts.map((v) => v.x as number);
    const ys = verts.map((v) => v.y as number);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const dx = maxX - minX;
    const dy = maxY - minY;
    const k = Math.min(dx > 0 ? W / dx : Infinity, dy > 0 ? (W * 0.8) / dy : Infinity);
    const scale = Number.isFinite(k) ? k : 1;
    for (const v of verts) pos.set(v.id, [((v.x as number) - minX) * scale, (maxY - (v.y as number)) * scale]);
  } else {
    const count = verts.length;
    const R = count === 1 ? 0 : Math.min(W / 2 - 20, Math.max(95, count * 16));
    verts.forEach((v, i) => {
      const a = count === 2 ? Math.PI * (1 - i) : -Math.PI / 2 + (2 * Math.PI * i) / count;
      pos.set(v.id, [R + R * Math.cos(a), R + R * Math.sin(a)]);
    });
  }
  const all = [...pos.values()];
  const centre: Pt = [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length];
  const outward = (p: Pt): Pt => unit([p[0] - centre[0], p[1] - centre[1]]);

  const edges = (spec.edges ?? []).map((e) => readEdge(e) as Edge);
  const highlight = new Set((spec.highlight ?? []).map((h) => {
    const [a, b] = h.split("-");
    return pairKey(a, b);
  }));
  const groups = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const e of edges) groups.set(pairKey(e.from, e.to), (groups.get(pairKey(e.from, e.to)) ?? 0) + 1);

  for (const e of edges) {
    const key = pairKey(e.from, e.to);
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    const total = groups.get(key) ?? 1;
    const directed = e.directed ?? spec.directed ?? false;
    const stroke: StrokeOpts = highlight.has(key) ? { width: 3.4 } : {};
    const text = [e.label, e.weight === undefined ? undefined : typeof e.weight === "number" ? n(e.weight) : e.weight].filter(Boolean).join(" ");
    const P = pos.get(e.from) as Pt;
    const Q = pos.get(e.to) as Pt;

    if (e.from === e.to) {
      // A loop: an arc on a small circle outside the vertex, turned away from the middle of the network.
      const base = compact ? outward(P) : rotate(outward(P), Math.PI / 2);
      const dir = unit(rotate(base, (k - (total - 1) / 2) * 0.9));
      const rr = 11;
      const D = Math.max(r, 3) + rr * 0.7;
      const C = add(P, dir, D);
      const a = (D * D + r * r - rr * rr) / (2 * D);
      const h = Math.sqrt(Math.max(0, r * r - a * a));
      const perp: Pt = [-dir[1], dir[0]];
      const s = add(add(P, dir, a), perp, h);
      const t = add(add(P, dir, a), perp, -h);
      const as = Math.atan2(s[1] - C[1], s[0] - C[0]);
      const at = Math.atan2(t[1] - C[1], t[0] - C[0]);
      const delta = (((at - as) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const sweep = delta > Math.PI ? 1 : 0;
      c.path(`M${n(s[0])} ${n(s[1])}A${rr} ${rr} 0 1 ${sweep} ${n(t[0])} ${n(t[1])}`, [add(C, [rr, rr]), add(C, [-rr, -rr])], stroke);
      if (directed) {
        const radial = unit([t[0] - C[0], t[1] - C[1]]);
        const tangent: Pt = sweep ? [-radial[1], radial[0]] : [radial[1], -radial[0]];
        c.arrowHead(t, add(t, tangent, -5), 7);
      }
      if (text) c.labelAt(add(C, dir, rr), dir, text, 3);
      continue;
    }

    const along = unit([Q[0] - P[0], Q[1] - P[1]]);
    // Normal measured against a fixed order of the pair, so parallel edges fan out the same way whichever end they start from.
    const canon = e.from < e.to ? along : ([-along[0], -along[1]] as Pt);
    let normal: Pt = [-canon[1], canon[0]];
    const offset = (k - (total - 1) / 2) * 26;
    const mid: Pt = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
    const ctrl = add(mid, normal, offset * 2);
    const curved = Math.abs(offset) > 0.01;
    const trimStart = compact ? r + 1 : directed ? 2 : 0;
    const trimEnd = compact ? r + 1 : directed ? 5 : 0;
    const start = add(P, unit(curved ? [ctrl[0] - P[0], ctrl[1] - P[1]] : along), trimStart);
    const endDir = unit(curved ? [Q[0] - ctrl[0], Q[1] - ctrl[1]] : along);
    const end = add(Q, endDir, -trimEnd);
    const lineEnd = directed ? add(end, endDir, -4) : end;
    if (curved) c.path(`M${n(start[0])} ${n(start[1])}Q${n(ctrl[0])} ${n(ctrl[1])} ${n(lineEnd[0])} ${n(lineEnd[1])}`, [start, ctrl, lineEnd], stroke);
    else c.line(start, lineEnd, stroke);
    if (directed) c.arrowHead(end, add(end, endDir, -1), 9);
    if (text) {
      const apex: Pt = curved ? add(mid, normal, offset) : mid;
      if (curved) normal = offset > 0 ? normal : [-normal[0], -normal[1]];
      else {
        const out = outward(mid);
        const dot = normal[0] * out[0] + normal[1] * out[1];
        if (dot < -1e-9 || (Math.abs(dot) <= 1e-9 && normal[1] > 0)) normal = [-normal[0], -normal[1]];
      }
      c.labelAt(apex, normal, text, 3 + (stroke.width ? 1 : 0));
    }
  }

  for (const v of verts) {
    const p = pos.get(v.id) as Pt;
    if (compact) {
      c.circle(p, r, { fill: "currentColor", fillOpacity: 0.07 });
      c.text(p[0], p[1], v.label);
    } else {
      c.circle(p, r, { fill: "currentColor" });
      c.labelAt(p, outward(p), v.label, 6);
    }
  }
}

/* --------------------------------------------------------------- plane */

function fnSource(text: string): string {
  return normaliseMaths(text.trim().replace(/^(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, ""));
}

function tickStep(t: Ticks | undefined): number | null {
  if (typeof t === "number") return Number.isFinite(t) && t > 0 ? t : null;
  if (typeof t === "string" && t.length <= 20) {
    try {
      const v = evaluate(parse(normaliseMaths(t)), 0);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  }
  return null;
}

function niceStep(span: number, target: number): number {
  const raw = span / Math.max(2, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
}

function tickText(v: number, pi: boolean): string {
  if (pi) {
    const k = v / Math.PI;
    for (let q = 1; q <= 12; q += 1) {
      const p = Math.round(k * q);
      if (Math.abs(k * q - p) < 1e-6) {
        if (p === 0) return "0";
        const num = Math.abs(p) === 1 ? "π" : `${Math.abs(p)}π`;
        return `${p < 0 ? "−" : ""}${q === 1 ? num : `${num}/${q}`}`;
      }
    }
  }
  const s = String(Number(v.toPrecision(10)));
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

type Frame = { x0: number; x1: number; y0: number; y1: number; pw: number; ph: number; sx: (x: number) => number; sy: (y: number) => number };

function bounds(spec: PlaneSpec): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const pt = (p: Pt) => {
    xs.push(p[0]);
    ys.push(p[1]);
  };
  for (const el of spec.elements) {
    if ("point" in el) pt(el.point);
    else if ("segment" in el) el.segment.forEach(pt);
    else if ("line" in el) el.line.forEach(pt);
    else if ("polygon" in el) el.polygon.forEach(pt);
    else if ("circle" in el) {
      const { c, r } = el.circle;
      pt([c[0] - r, c[1] - r]);
      pt([c[0] + r, c[1] + r]);
    } else if ("angle" in el) [el.angle.at, el.angle.from, el.angle.to].forEach(pt);
    else if ("vector" in el) [el.vector.from, el.vector.to].forEach(pt);
    else if ("text" in el) pt(el.text.at);
    else if ("bars" in el) {
      for (const b of el.bars) {
        pt([b.x0, 0]);
        pt([b.x1, b.h]);
      }
    }
    else if ("box" in el) {
      const b = el.box;
      const y = b.y ?? 1;
      pt([Math.min(b.min, ...(b.outliers ?? [])), y - 0.6]);
      pt([Math.max(b.max, ...(b.outliers ?? [])), y + 0.6]);
    }
  }
  return { xs, ys };
}

function autoRange(values: number[]): Pt {
  if (!values.length) return [-1, 1];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || Math.max(1, Math.abs(lo));
  return [lo - span * 0.08, hi + span * 0.08];
}

function frameOf(spec: PlaneSpec, W: number): Frame {
  const b = bounds(spec);
  const [x0, x1] = spec.xRange ?? autoRange(b.xs);
  const [y0, y1] = spec.yRange ?? autoRange(b.ys);
  const axes = spec.axes ?? true;
  let pw = W - (axes ? 44 : 24);
  const eq = (pw * (y1 - y0)) / (x1 - x0);
  const equal = spec.equal ?? (axes === false || (eq >= 0.4 * pw && eq <= 1.2 * pw));
  let ph: number;
  if (equal) {
    ph = eq;
    const maxH = W * 1.1;
    if (ph > maxH) {
      pw = Math.max(80, (maxH * (x1 - x0)) / (y1 - y0));
      ph = (pw * (y1 - y0)) / (x1 - x0);
    }
    ph = Math.min(Math.max(ph, 20), W * 1.6);
  } else ph = axes === "x" ? Math.min(140, Math.max(60, pw * 0.25)) : pw * 0.62;
  return {
    x0,
    x1,
    y0,
    y1,
    pw,
    ph,
    sx: (x) => ((x - x0) / (x1 - x0)) * pw,
    sy: (y) => {
      const v = ph - ((y - y0) / (y1 - y0)) * ph;
      return Math.max(-1e6, Math.min(1e6, v));
    },
  };
}

/** Liang–Barsky: the part of segment ab inside the box, or null. */
function clip(a: Pt, b: Pt, w: number, h: number): [Pt, Pt] | null {
  const m = 0.5;
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const edges: [number, number][] = [
    [-dx, a[0] + m],
    [dx, w + m - a[0]],
    [-dy, a[1] + m],
    [dy, h + m - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return null;
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/** Clipped polylines as one path: pieces that meet are joined, gaps start a new M. */
function clippedPath(lines: Pt[][], f: Frame): { d: string; pts: Pt[] } {
  let d = "";
  const pts: Pt[] = [];
  let pen: Pt | null = null;
  for (const line of lines) {
    pen = null;
    for (let i = 1; i < line.length; i += 1) {
      const seg = clip(line[i - 1], line[i], f.pw, f.ph);
      if (!seg) {
        pen = null;
        continue;
      }
      const [a, b] = seg;
      if (!pen || Math.abs(pen[0] - a[0]) > 0.01 || Math.abs(pen[1] - a[1]) > 0.01) d += `M${n(a[0])} ${n(a[1])}`;
      d += `L${n(b[0])} ${n(b[1])}`;
      pts.push(a, b);
      pen = b;
    }
  }
  return { d, pts };
}

/**
 * Screen points of y = f(x), sampled adaptively: an interval is halved while
 * its midpoint is off the chord, so curves are smooth and corners sharp. A
 * jump that survives the deepest halving (an asymptote, a step) breaks the
 * line instead of joining across it.
 */
function plot(tree: Node, a: number, b: number, f: Frame): Pt[][] {
  const val = (x: number) => {
    const y = evaluate(tree, x);
    return Number.isFinite(y) ? y : Number.NaN;
  };
  const MAX = 12;
  let budget = 6000;
  type S = { x: number; y: number; depth: number };
  const out: S[] = [];
  const off = (y: number) => (f.sy(y) < -f.ph ? -1 : f.sy(y) > 2 * f.ph ? 1 : 0);
  const refine = (p: S, q: S, depth: number) => {
    if (depth >= MAX || budget <= 0) return;
    const xm = (p.x + q.x) / 2;
    const ym = val(xm);
    budget -= 1;
    const fp = Number.isFinite(p.y);
    const fq = Number.isFinite(q.y);
    const fm = Number.isFinite(ym);
    let need: boolean;
    if (fp && fq && fm) {
      const side = off(p.y);
      if (side !== 0 && side === off(q.y) && side === off(ym)) need = false;
      else need = Math.abs(f.sy(ym) - (f.sy(p.y) + f.sy(q.y)) / 2) > 0.3;
    } else need = fp !== fq || fm !== fp;
    if (!need) return;
    const m = { x: xm, y: ym, depth: depth + 1 };
    refine(p, m, depth + 1);
    out.push(m);
    refine(m, q, depth + 1);
  };
  const N = 120;
  let prev: S | null = null;
  for (let i = 0; i <= N; i += 1) {
    const x = a + ((b - a) * i) / N;
    const s = { x, y: val(x), depth: 0 };
    if (prev) refine(prev, s, 0);
    out.push(s);
    prev = s;
  }
  const lines: Pt[][] = [];
  let cur: Pt[] = [];
  const minDx = ((b - a) / N / 2 ** MAX) * 1.5;
  for (let i = 0; i < out.length; i += 1) {
    const s = out[i];
    if (!Number.isFinite(s.y)) {
      if (cur.length > 1) lines.push(cur);
      cur = [];
      continue;
    }
    const p: Pt = [f.sx(s.x), f.sy(s.y)];
    const last = i > 0 ? out[i - 1] : null;
    if (cur.length && last && s.x - last.x <= minDx && Math.abs(p[1] - cur[cur.length - 1][1]) > 1) {
      if (cur.length > 1) lines.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length > 1) lines.push(cur);
  return lines;
}

const compileFn = (text: string): Node => parse(fnSource(text));

const COMPASS: Record<string, Pt> = {
  n: [0, -1],
  s: [0, 1],
  e: [1, 0],
  w: [-1, 0],
  ne: [0.7071, -0.7071],
  nw: [-0.7071, -0.7071],
  se: [0.7071, 0.7071],
  sw: [-0.7071, 0.7071],
};

function drawPlane(spec: PlaneSpec, W: number, c: Canvas): void {
  const f = frameOf(spec, W);
  const S = (p: Pt): Pt => [f.sx(p[0]), f.sy(p[1])];
  const axes = spec.axes ?? true;
  const showX = axes === true || axes === "x";
  const showY = axes === true || axes === "y";
  const tickSpec = (axis: "x" | "y"): Ticks | undefined => (typeof spec.ticks === "object" && spec.ticks !== null ? spec.ticks[axis] : spec.ticks);
  const ticks = (axis: "x" | "y") => {
    const t = tickSpec(axis);
    if (t === false) return { values: [] as number[], pi: false, step: 0 };
    const [lo, hi] = axis === "x" ? [f.x0, f.x1] : [f.y0, f.y1];
    const px = axis === "x" ? f.pw : f.ph;
    const step = tickStep(t) ?? niceStep(hi - lo, Math.round(px / 55));
    const values: number[] = [];
    for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9 * step && values.length < 61; k += 1) values.push(k * step);
    return { values, pi: typeof t === "string" && /pi|π/.test(t), step };
  };
  const tx = ticks("x");
  const ty = ticks("y");
  const xAxisY = f.y0 <= 0 && f.y1 >= 0 ? f.sy(0) : f.ph;
  const yAxisX = f.x0 <= 0 && f.x1 >= 0 ? f.sx(0) : 0;
  const origin = showX && showY && f.x0 <= 0 && f.x1 >= 0 && f.y0 <= 0 && f.y1 >= 0;

  if (spec.grid) {
    // Graph paper: fine squares between the numbered lines, unless the squares are units ("each grid square is 1 km").
    const fineX = fineSteps(tx, f.pw / (f.x1 - f.x0));
    const fineY = fineSteps(ty, f.ph / (f.y1 - f.y0));
    if (fineX && fineY) {
      const between = (lo: number, hi: number, step: number) => {
        const out: number[] = [];
        for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9 * step && out.length < 301; k += 1) out.push(k * step);
        return out;
      };
      const fine = [
        ...between(f.x0, f.x1, tx.step / fineX).map((v) => `M${n(f.sx(v))} 0V${n(f.ph)}`),
        ...between(f.y0, f.y1, ty.step / fineY).map((v) => `M0 ${n(f.sy(v))}H${n(f.pw)}`),
      ];
      c.path(fine.join(""), [], { width: 0.6, opacity: 0.13 });
    }
    const strong = fineX && fineY ? 0.3 : 0.2;
    for (const v of tx.values) c.line([f.sx(v), 0], [f.sx(v), f.ph], { width: 1, opacity: strong });
    for (const v of ty.values) c.line([0, f.sy(v)], [f.pw, f.sy(v)], { width: 1, opacity: strong });
  }
  c.include(0, 0);
  c.include(f.pw, f.ph);

  // Fills first, so lines and labels sit on top.
  for (const el of spec.elements) {
    if ("shade" in el) {
      const top = compileFn(el.shade.fn);
      const bottom = el.shade.fn2 ? compileFn(el.shade.fn2) : null;
      const a = Math.max(el.shade.from, f.x0);
      const b = Math.min(el.shade.to, f.x1);
      if (b <= a) continue;
      const clampY = (y: number) => Math.min(f.y1, Math.max(f.y0, y));
      let upper: Pt[] = [];
      let lower: Pt[] = [];
      const flush = () => {
        if (upper.length > 1) c.path(poly([...upper, ...lower.reverse()], true), [], { fill: "currentColor", fillOpacity: 0.18, width: 0, cls: "d-shade" });
        upper = [];
        lower = [];
      };
      for (let i = 0; i <= 240; i += 1) {
        const x = a + ((b - a) * i) / 240;
        const y1 = evaluate(top, x);
        const y2 = bottom ? evaluate(bottom, x) : 0;
        if (!Number.isFinite(y1) || !Number.isFinite(y2)) {
          flush();
          continue;
        }
        upper.push([f.sx(x), f.sy(clampY(y1))]);
        lower.push([f.sx(x), f.sy(clampY(y2))]);
      }
      flush();
    } else if ("bars" in el) {
      for (const bar of el.bars) {
        const a: Pt = S([bar.x0, Math.min(Math.max(bar.h, f.y0), f.y1)]);
        const b: Pt = S([bar.x1, Math.max(0, f.y0)]);
        c.path(poly([[a[0], b[1]], a, [b[0], a[1]], b], true), [a, b], { fill: "currentColor", fillOpacity: 0.12, width: 1.2 });
      }
    }
  }

  // The numbers on the axes are drawn last, with a clear edge, so a curve that crosses one never hides it.
  const numbers: (() => void)[] = [];
  if (showX || showY) {
    if (showX) {
      c.line([0, xAxisY], [f.pw + 8, xAxisY], { width: 1.2 });
      c.arrowHead([f.pw + 12, xAxisY], [f.pw, xAxisY], 7);
      if (spec.xLabel) c.text(f.pw + 16, xAxisY, spec.xLabel, "start");
      const every = labelEvery(tx.values.map((v) => tickText(v, tx.pi)), f.pw / Math.max(1, tx.values.length - 1));
      tx.values.forEach((v, i) => {
        const x = f.sx(v);
        c.line([x, xAxisY - 3], [x, xAxisY + 3], { width: 1 });
        if (i % every === 0 && !(Math.abs(v) < 1e-12 && origin)) numbers.push(() => c.text(x, xAxisY + 13, tickText(v, tx.pi), "middle", 11.5, true));
      });
    }
    if (showY) {
      c.line([yAxisX, f.ph], [yAxisX, -8], { width: 1.2 });
      c.arrowHead([yAxisX, -12], [yAxisX, 0], 7);
      if (spec.yLabel) c.text(yAxisX, -22, spec.yLabel, "middle");
      const every = Math.max(1, Math.ceil(16 / Math.max(1, f.ph / Math.max(1, ty.values.length - 1))));
      ty.values.forEach((v, i) => {
        const y = f.sy(v);
        c.line([yAxisX - 3, y], [yAxisX + 3, y], { width: 1 });
        // The first number below the origin gives way to the letter O.
        const underO = origin && y > xAxisY && y - xAxisY < 21;
        if (i % every === 0 && !(Math.abs(v) < 1e-12 && origin) && !underO) numbers.push(() => c.text(yAxisX - 6, y, tickText(v, ty.pi), "end", 11.5, true));
      });
    }
    if (origin) numbers.push(() => c.text(yAxisX - 5, xAxisY + 11, "O", "end", 11.5, true));
  }

  for (const el of spec.elements) {
    if ("fn" in el) {
      const [d0, d1] = el.domain ?? [f.x0, f.x1];
      const a = Math.max(d0, f.x0);
      const b = Math.min(d1, f.x1);
      if (b <= a) continue;
      const lines = plot(compileFn(el.fn), a, b, f);
      const { d, pts } = clippedPath(lines, f);
      c.path(d, pts, { width: 1.8, dashed: el.dashed });
      if (el.label && pts.length) {
        const want = f.sx(el.labelAt ?? a + (b - a) * 0.85);
        let best = pts[0];
        for (const p of pts) if (Math.abs(p[0] - want) < Math.abs(best[0] - want)) best = p;
        const dir: Pt = best[1] < 18 ? [0.6, 0.8] : [0.6, -0.8];
        c.labelAt(best, unit(dir), el.label, 5);
      }
    } else if ("point" in el) {
      const p = S(el.point);
      if (el.open) c.circle(p, 3.6, { width: 1.5, cls: "d-hole" }, "fill:var(--ac-surface,#fff)");
      else c.circle(p, 3.4, { fill: "currentColor", width: 0 });
      if (el.label) c.labelAt(p, COMPASS[el.pos ?? "ne"], el.label, 6);
    } else if ("segment" in el || "line" in el) {
      const [p, q] = ("segment" in el ? el.segment : el.line).map(S) as [Pt, Pt];
      let a = p;
      let b = q;
      if ("line" in el) {
        const d = unit([q[0] - p[0], q[1] - p[1]]);
        const far = 4 * (f.pw + f.ph);
        const seg = clip(add(p, d, -far), add(p, d, far), f.pw, f.ph);
        if (!seg) continue;
        [a, b] = seg;
      }
      c.line(a, b, { dashed: el.dashed });
      if (el.label) {
        const d = unit([b[0] - a[0], b[1] - a[1]]);
        let normal: Pt = [d[1], -d[0]];
        if (normal[1] > 0 || (normal[1] === 0 && normal[0] < 0)) normal = [-normal[0], -normal[1]];
        const at: Pt = "line" in el ? add(b, d, -Math.min(30, Math.hypot(b[0] - a[0], b[1] - a[1]) / 4)) : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        c.labelAt(at, normal, el.label, 4);
      }
    } else if ("polygon" in el) {
      const pts = el.polygon.map(S);
      const mid: Pt = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
      c.path(poly(pts, true), pts, el.fill ? { fill: "currentColor", fillOpacity: 0.1, dashed: el.dashed } : { dashed: el.dashed });
      el.labels?.forEach((l, i) => l && c.labelAt(pts[i], unit([pts[i][0] - mid[0], pts[i][1] - mid[1]]), l, 5));
      el.sides?.forEach((l, i) => {
        if (!l) return;
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const d = unit([b[0] - a[0], b[1] - a[1]]);
        let normal: Pt = [d[1], -d[0]];
        if (normal[0] * (m[0] - mid[0]) + normal[1] * (m[1] - mid[1]) < 0) normal = [-normal[0], -normal[1]];
        c.labelAt(m, normal, l, 4);
      });
    } else if ("circle" in el) {
      const { c: centre, r, label, dashed } = el.circle;
      const p = S(centre);
      const rx = Math.abs(f.sx(centre[0] + r) - p[0]);
      const ry = Math.abs(f.sy(centre[1] + r) - p[1]);
      c.ellipse(p, rx, ry, { dashed });
      if (label) c.labelAt([p[0] + rx * 0.7071, p[1] - ry * 0.7071], [0.7071, -0.7071], label, 4);
    } else if ("angle" in el) {
      const { at, from, to, label, right } = el.angle;
      const o = S(at);
      const pf = S(from);
      const pt = S(to);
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
        const at = Math.min(Math.max(rad + 3, clear - FS * 0.55), Math.max(rad + 3, arm * 0.8));
        c.labelAt(add(o, bis, at), bis, label, 3);
      }
    } else if ("vector" in el) {
      const a = S(el.vector.from);
      const b = S(el.vector.to);
      const d = unit([b[0] - a[0], b[1] - a[1]]);
      c.line(a, add(b, d, -5), { width: 1.8 });
      c.arrowHead(b, a, 10);
      if (el.vector.label) {
        let normal: Pt = [d[1], -d[0]];
        if (normal[1] > 0) normal = [-normal[0], -normal[1]];
        c.labelAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], normal, el.vector.label, 4);
      }
    } else if ("asymptote" in el) {
      const { x, y, label } = el.asymptote;
      if (x !== undefined) {
        if (x < f.x0 || x > f.x1) continue;
        c.line([f.sx(x), 0], [f.sx(x), f.ph], { dashed: true, width: 1.2 });
        if (label) c.text(f.sx(x) + 5, 8, label, "start");
      } else if (y !== undefined) {
        if (y < f.y0 || y > f.y1) continue;
        c.line([0, f.sy(y)], [f.pw, f.sy(y)], { dashed: true, width: 1.2 });
        if (label) c.text(f.pw - 2, f.sy(y) - 10, label, "end");
      }
    } else if ("text" in el) {
      const p = S(el.text.at);
      c.text(p[0], p[1], el.text.value);
    } else if ("box" in el) {
      const b = el.box;
      const cy = f.sy(b.y ?? (spec.yRange ? (f.y0 + f.y1) / 2 : 1));
      const h = 15;
      const X = f.sx;
      c.path(poly([[X(b.q1), cy - h], [X(b.q3), cy - h], [X(b.q3), cy + h], [X(b.q1), cy + h]], true), [[X(b.q1), cy - h], [X(b.q3), cy + h]], {
        fill: "currentColor",
        fillOpacity: 0.08,
      });
      c.line([X(b.median), cy - h], [X(b.median), cy + h], { width: 2 });
      c.line([X(b.min), cy], [X(b.q1), cy]);
      c.line([X(b.q3), cy], [X(b.max), cy]);
      c.line([X(b.min), cy - h * 0.6], [X(b.min), cy + h * 0.6]);
      c.line([X(b.max), cy - h * 0.6], [X(b.max), cy + h * 0.6]);
      for (const o of b.outliers ?? []) c.path(crossMark(X(o), cy), [[X(o) - 4, cy - 4], [X(o) + 4, cy + 4]], { width: 1.4 });
    }
  }
  for (const draw of numbers) draw();
}

/**
 * How many fine squares fit between two numbered grid lines: 5 for steps of 1, 10, 5…, 4 for steps of 2, 20…,
 * two when those would be too small to read. 0: none (steps of exactly 1 are unit squares; π steps stay plain).
 */
function fineSteps(t: { values: number[]; pi: boolean; step: number }, pxPerUnit: number): number {
  if (t.pi || t.step <= 0 || Math.abs(t.step - 1) < 1e-9) return 0;
  // The step's first digit decides: 5 fine squares for 10 or 5, 4 for 2 or 4, 3 for 3 or 6; 2 where those are too small.
  const tries: Record<string, number[]> = { "1": [5, 2], "5": [5, 2], "2": [4, 2], "4": [4, 2], "3": [3], "6": [3, 2] };
  const lead = String(Number(t.step.toExponential(6).split("e")[0]));
  return (tries[lead] ?? []).find((k) => (t.step * pxPerUnit) / k >= 6) ?? 0;
}

const crossMark = (x: number, y: number) => `M${n(x - 4)} ${n(y - 4)}L${n(x + 4)} ${n(y + 4)}M${n(x - 4)} ${n(y + 4)}L${n(x + 4)} ${n(y - 4)}`;

/** Label every k-th tick so tick labels never run into each other. */
function labelEvery(labels: string[], spacing: number): number {
  const widest = Math.max(0, ...labels.map((l) => textWidth(l, 11.5)));
  return Math.max(1, Math.ceil((widest + 8) / Math.max(1, spacing)));
}

/* ---------------------------------------------------------------- tree */

type Laid = { branch: TreeBranch; depth: number; y: number; children: Laid[]; path: string[] };

function drawTree(spec: TreeSpec, W: number, c: Canvas): void {
  const GAP = 34;
  let leafRow = 0;
  const labelW: number[] = [];
  let maxDepth = 0;
  const lay = (b: TreeBranch, depth: number, path: string[]): Laid => {
    maxDepth = Math.max(maxDepth, depth);
    labelW[depth] = Math.max(labelW[depth] ?? 0, textWidth(b.label));
    const here = [...path, b.label];
    if (!b.children?.length) {
      const node = { branch: b, depth, y: leafRow * GAP, children: [], path: here };
      leafRow += 1;
      return node;
    }
    const children = b.children.map((child) => lay(child, depth + 1, here));
    return { branch: b, depth, y: (children[0].y + children[children.length - 1].y) / 2, children, path: here };
  };
  const top = spec.branches.map((b) => lay(b, 1, []));
  const rootY = (top[0].y + top[top.length - 1].y) / 2;

  const outcome = (l: Laid) => l.branch.outcome ?? (spec.outcomes ? l.path.join(", ") : "");
  const leaves: Laid[] = [];
  const collect = (l: Laid): void => {
    if (l.children.length) l.children.forEach(collect);
    else leaves.push(l);
  };
  top.forEach(collect);
  const outW = Math.max(0, ...leaves.map((l) => textWidth(outcome(l))));
  const fixed = labelW.slice(1).reduce((s, w) => s + (w ?? 0) + 14, 0) + (outW ? outW + 18 : 0);
  const L = Math.max(60, Math.min(140, (W - 20 - fixed) / maxDepth));
  const ends: number[] = [];
  const starts: number[] = [0];
  for (let d = 1; d <= maxDepth; d += 1) {
    ends[d] = starts[d - 1] + L;
    starts[d] = ends[d] + (labelW[d] ?? 0) + 14;
  }
  const outX = Math.max(...leaves.map((l) => ends[l.depth] + labelW[l.depth] + 18));

  c.circle([0, rootY], 2.5, { fill: "currentColor", width: 0 });
  const draw = (l: Laid, parentY: number) => {
    const a: Pt = [starts[l.depth - 1], parentY];
    const b: Pt = [ends[l.depth], l.y];
    c.line(a, b);
    c.text(b[0] + 5, b[1], l.branch.label, "start");
    if (l.branch.p !== undefined) {
      const p = typeof l.branch.p === "number" ? String(Number(l.branch.p.toPrecision(6))) : l.branch.p;
      const d = unit([b[0] - a[0], b[1] - a[1]]);
      let normal: Pt = [d[1], -d[0]];
      const down = l.y > parentY + 1e-9;
      if ((down && normal[1] < 0) || (!down && normal[1] > 0)) normal = [-normal[0], -normal[1]];
      c.labelAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], normal, p, 3);
    }
    for (const child of l.children) draw(child, l.y);
    if (!l.children.length && outcome(l)) c.text(outX, l.y, outcome(l), "start");
  };
  for (const l of top) draw(l, rootY);
}
