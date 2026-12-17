import { evaluate, parse, type Node } from "@/lib/studio/maths";

import {
  RUNGS,
  UNLOCK_AT,
  type Answers,
  type Part,
  type PartResult,
  type Question,
  type QuestionResult,
  type SchemeItem,
  type Tally,
  type Ticks,
} from "./types";

/**
 * Marking, pure. Every mark a student is shown comes from here, run on the
 * server against the stored question; the browser sends only what was typed
 * and which scheme lines were ticked.
 *
 * Expressions go through the Studio's parser (a tree walker, never `eval`),
 * so a typed answer cannot run code.
 */

/** What students actually type, made readable by the parser. */
export function normaliseMaths(input: string): string {
  return input
    .replace(/[−‒–—]/g, "-")
    .replace(/[×·⋅]/g, "*")
    .replace(/÷/g, "/")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    // Bracketed so a letter after it stays a product: "πr²" is pi times r², not "pir".
    .replace(/π/g, "(pi)")
    .replace(/\*\*/g, "^")
    // A space before every root keeps "n√13" a product, not the word "nsqrt".
    .replace(/√\s*\(/g, " sqrt(")
    .replace(/√\s*([0-9.]+)/g, " sqrt($1)")
    // "√k": a root of one letter.
    .replace(/√\s*([a-zA-Z])(?![a-zA-Z])/g, " sqrt($1)")
    // "sqrt3", "105sqrt3" (no word boundary after a digit)
    .replace(/sqrt\s*([0-9.]+)/gi, "sqrt($1)")
    // Typed in letters: "nsqrt(13)", "2sqrt(x)".
    .replace(/([a-zA-Z0-9)])sqrt\(/g, "$1 sqrt(")
    .replace(/\s+/g, " ")
    .trim();
}

function hasVar(node: Node): boolean {
  switch (node.type) {
    case "var":
      return true;
    case "num":
      return false;
    case "neg":
    case "call":
      return hasVar(node.arg);
    case "op":
      return hasVar(node.left) || hasVar(node.right);
  }
}

/** A constant expression's value, or null. */
export function valueOf(text: string): number | null {
  if (!text.trim()) return null;
  try {
    const tree = parse(text);
    if (hasVar(tree)) return null;
    const value = evaluate(tree, 0);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** "4 s", "12 cm^2", "5 m/s" -> the number. Never strips pi or e. */
function withoutUnit(text: string): string {
  return text.replace(/\s*[a-z]+\^?\d?(?:\s*\/\s*[a-z]+\^?\d?)?\s*$/i, (unit) =>
    /^(?:pi|e)$/i.test(unit.trim()) ? unit : "",
  );
}

/** "2 ± √3", "(8 ± √20)/2" -> both readings, the ± swapped in place so brackets keep their meaning. */
function plusMinus(piece: string): string[] {
  const pm = /±|\+\/-|\+-/g;
  if (!pm.test(piece)) return [piece];
  return [piece.replace(pm, "+"), piece.replace(pm, "-")];
}

/** "4 3/5" is a mixed number, not 4 × 3/5 (which is how the parser reads a space). */
function mixedNumber(piece: string): number | null {
  const match = /^(-?)(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(piece);
  if (!match || Number(match[4]) === 0) return null;
  return (match[1] ? -1 : 1) * (Number(match[2]) + Number(match[3]) / Number(match[4]));
}

/**
 * Every number in an answer such as "x = 5 or x = -8", "−1/2 and 2",
 * "(2, 3)", "4 s", "2 ± √3". Null when any piece is not a number: a
 * half-read answer must not score.
 */
export function parseNumbers(raw: string): number[] | null {
  let text = normaliseMaths(raw).toLowerCase();
  text = text
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    // Standard form as typed: "7.5e7", "7.5 x 10^7" (the parser would read e and x as letters).
    .replace(/(\d)e([+-]?\d+)/g, "$1*10^($2)")
    .replace(/(\d)\s*x\s*10\s*\^/g, "$1*10^");
  const paren = /^\s*\((.*)\)\s*$/.exec(text);
  if (paren && paren[1].includes(",")) text = paren[1];

  const pieces = text
    .split(/\s*(?:,|;|\bor\b|\band\b|&|\n)\s*/)
    .map((piece) => piece.trim())
    .filter(Boolean)
    .flatMap(plusMinus);
  if (pieces.length === 0 || pieces.length > 12) return null;

  const out: number[] = [];
  for (const raw of pieces) {
    const piece = raw
      .replace(/^(?:[a-z]\s*=\s*)+/, "")
      .replace(/[%°$£€₹]|\b(?:aed|usd|inr|sar|gbp|eur|rs)\b/g, "")
      .trim();
    const value = mixedNumber(piece) ?? valueOf(piece) ?? valueOf(withoutUnit(piece));
    if (value === null) return null;
    out.push(value);
  }
  return out;
}

/** Exact for whole numbers, half a unit in the third significant figure otherwise. */
export function toleranceFor(expected: number): number {
  // Whole numbers are exact, give or take floating point: 4.6 × 10^8 evaluates to 459999999.99999994.
  if (Number.isInteger(expected) || expected === 0) return Math.max(1e-9, Math.abs(expected) * 1e-12);
  // A hair over half a unit: 17.25 to 3 s.f. is 17.3, exactly 0.05 away, and
  // floating point must not turn that into a wrong answer.
  return 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(expected))) - 2) * (1 + 1e-9);
}

export function markNum(part: Part, given: string): { got: number; correct: boolean; note: string | null } {
  const expected = part.answer ?? [];
  const values = parseNumbers(given);
  if (!values || expected.length === 0) {
    return { got: 0, correct: false, note: given.trim() ? "We could not read that as a number." : null };
  }
  const close = (value: number, target: number) =>
    Math.abs(value - target) <= (part.tolerance ?? toleranceFor(target));

  let matched = 0;
  let extras = 0;
  if (part.ordered) {
    expected.forEach((target, i) => {
      if (i < values.length && close(values[i], target)) matched += 1;
    });
    extras = Math.max(0, values.length - expected.length);
  } else {
    const left = [...expected];
    for (const value of values) {
      const i = left.findIndex((target) => close(value, target));
      if (i >= 0) {
        left.splice(i, 1);
        matched += 1;
      } else {
        extras += 1;
      }
    }
  }

  const got = Math.max(0, Math.min(part.marks, Math.floor((part.marks * matched) / expected.length) - extras));
  const correct = matched === expected.length && extras === 0;
  const note =
    correct || matched === 0
      ? null
      : extras > 0
        ? "That answer has a value that does not fit. Each extra value costs a mark."
        : `${matched} of ${expected.length} values found.`;
  return { got, correct, note };
}

export function markMcq(part: Part, given: string): { got: number; correct: boolean; note: null } {
  const correct = given.trim() !== "" && Number(given) === part.correct;
  return { got: correct ? part.marks : 0, correct, note: null };
}

/** Any lone letter but e is the variable: a student solving for t types t. */
export function asExpression(input: string): string {
  return normaliseMaths(input)
    .toLowerCase()
    .replace(/^\s*(?:[a-z]\s*\(\s*[a-z]\s*\)|[a-z])\s*=\s*/, "")
    // A lone letter, even before a bracket ("n(n+3)"); function names are longer than one letter.
    .replace(/(?<![a-z])[a-df-z](?![a-z])/g, "x");
}

const isConstant = (node: Node) => {
  const a = evaluate(node, 1.3);
  return Number.isFinite(a) && a === evaluate(node, -2.7);
};

function factorsOf(node: Node): Node[] {
  if (node.type === "neg") return factorsOf(node.arg);
  if (node.type === "op" && node.op === "*") return [...factorsOf(node.left), ...factorsOf(node.right)];
  return [node];
}

/**
 * Written as a product: two factors that vary with x ("(x-2)(x-3)", "x(x+5)"),
 * one scaled by a number other than ±1 ("2(x+2)"), or a bracket raised to a
 * power ("(x-3)^2"). "1*(x^2-5x+6)" is the unfactorised expression in disguise.
 */
function isProduct(node: Node): boolean {
  const factors = factorsOf(node);
  const varying = factors.filter((f) => !isConstant(f));
  if (varying.length >= 2) return true;
  if (varying.length === 0) return false;
  const scale = factors.filter(isConstant).reduce((product, f) => product * evaluate(f, 0), 1);
  if (Math.abs(Math.abs(scale) - 1) > 1e-9) return true;
  const only = varying[0];
  return only.type === "op" && only.op === "^" && only.left.type === "op" && isConstant(only.right) && evaluate(only.right, 0) >= 2;
}

function isSum(node: Node): boolean {
  return node.type === "op" && (node.op === "+" || node.op === "-");
}

function hasBracketedSum(node: Node): boolean {
  if (node.type === "op") {
    if ((node.op === "*" && (isSum(node.left) || isSum(node.right))) || (node.op === "^" && isSum(node.left))) {
      return true;
    }
    return hasBracketedSum(node.left) || hasBracketedSum(node.right);
  }
  if (node.type === "neg" || node.type === "call") return hasBracketedSum(node.arg);
  return false;
}

const SAMPLES = [-2.7, -1.3, -0.4, 0.6, 1.7, 2.9, 4.1];

export function markExpr(part: Part, given: string): { got: number; correct: boolean; note: string | null } {
  if (!given.trim() || !part.expr) return { got: 0, correct: false, note: null };
  let student: Node;
  let expected: Node;
  try {
    student = parse(asExpression(given));
    expected = parse(asExpression(part.expr));
  } catch {
    return { got: 0, correct: false, note: "We could not read that expression. Check the brackets." };
  }

  let compared = 0;
  for (const x of SAMPLES) {
    const a = evaluate(student, x);
    const b = evaluate(expected, x);
    if (!Number.isFinite(a) && !Number.isFinite(b)) continue;
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { got: 0, correct: false, note: null };
    if (Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(b))) return { got: 0, correct: false, note: null };
    compared += 1;
  }
  if (compared < 4) return { got: 0, correct: false, note: null };

  if (part.form === "factorised" && !isProduct(student)) {
    return { got: 0, correct: false, note: "Equivalent, but not written as a product of factors." };
  }
  if (part.form === "expanded" && hasBracketedSum(student)) {
    return { got: 0, correct: false, note: "Equivalent, but the brackets are not multiplied out." };
  }
  return { got: part.marks, correct: true, note: null };
}

/** "M1 Substitutes x = 3" -> { code: "M1", marks: 1, text }. "AG" lines carry no marks. */
export function schemeItems(scheme: string[] | undefined): SchemeItem[] {
  return (scheme ?? []).map((line) => {
    const match = /^\s*([A-Z])(\d)\s+([\s\S]*)$/.exec(line);
    if (match) return { code: `${match[1]}${match[2]}`, marks: Number(match[2]), text: match[3].trim() };
    const given = /^\s*AG\s+([\s\S]*)$/.exec(line);
    return { code: "AG", marks: 0, text: (given ? given[1] : line).trim() };
  });
}

/**
 * One part, marked, with the student's own ticks applied.
 *
 * A self-marked part scores what was ticked. An auto-marked part that missed
 * full marks may claim its method (M) lines, never its answer (A) lines, and
 * never all the marks: the answer was wrong.
 */
export function markPart(part: Part, given: string, ticked: number[] = []): PartResult {
  const auto =
    part.kind === "num"
      ? markNum(part, given)
      : part.kind === "mcq"
        ? markMcq(part, given)
        : part.kind === "expr"
          ? markExpr(part, given)
          : { got: 0, correct: false, note: null };

  const scheme = schemeItems(part.scheme);
  // Method marks need an attempt: a blank box cannot claim working it does not show.
  const attempted = given.trim() !== "";
  const claimable = scheme.map((item) =>
    part.kind === "self" ? item.marks > 0 : attempted && !auto.correct && item.code.startsWith("M"),
  );
  const ticks = [...new Set(ticked)].filter((i) => Number.isInteger(i) && claimable[i]);
  const claimed = ticks.reduce((sum, i) => sum + scheme[i].marks, 0);

  const got =
    part.kind === "self"
      ? Math.min(part.marks, claimed)
      : auto.correct
        ? auto.got
        : Math.max(auto.got, Math.min(part.marks - 1, claimed));

  return {
    label: part.label,
    kind: part.kind,
    criterion: part.criterion ?? null,
    got,
    max: part.marks,
    correct: auto.correct,
    given: given.slice(0, 400),
    note: auto.note,
    expected: expectedText(part),
    solution: part.solution ?? "",
    scheme,
    claimable,
  };
}

function expectedText(part: Part): string | null {
  if (part.display) return part.display;
  if (part.kind === "num") {
    // 2.5 stays 2.5; 2.3094010767… reads "≈ 2.31" (the exact form is in the worked solution).
    const short = (v: number) => Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;
    return (part.answer ?? []).map((v) => (short(v) ? String(Number(v.toFixed(4))) : `≈ ${Number(v.toPrecision(3))}`)).join(", ");
  }
  if (part.kind === "mcq") return part.options?.[part.correct ?? -1] ?? null;
  if (part.kind === "expr") return part.expr ?? null;
  return null;
}

export function markQuestion(q: Question, answers: Record<string, string> = {}, ticks: Record<string, number[]> = {}): QuestionResult {
  const parts = q.parts.map((part) => markPart(part, String(answers[part.label] ?? ""), ticks[part.label] ?? []));
  return {
    id: q.id,
    code: q.code,
    got: parts.reduce((sum, p) => sum + p.got, 0),
    max: parts.reduce((sum, p) => sum + p.max, 0),
    parts,
  };
}

/**
 * A whole sitting, marked. `byCriterion` keys each part by its criterion,
 * else its question's topic (skill), else its section — so an MYP rung
 * reports A–D and a mock or practice test reports its topics.
 */
export function markSet(questions: Question[], answers: Answers = {}, ticks: Ticks = {}) {
  const results = questions.map((q) => markQuestion(q, answers[q.id], ticks[q.id]));
  const byCriterion: Tally = {};
  questions.forEach((q, i) => {
    results[i].parts.forEach((part) => {
      const key = part.criterion ?? q.skill ?? q.section ?? "All";
      const row = (byCriterion[key] ??= { got: 0, max: 0 });
      row.got += part.got;
      row.max += part.max;
    });
  });
  return {
    results,
    score: results.reduce((sum, r) => sum + r.got, 0),
    max: results.reduce((sum, r) => sum + r.max, 0),
    byCriterion,
  };
}

/** Level 1–4 per criterion, aligned to the MYP bands 1–2, 3–4, 5–6, 7–8. */
export function levelFor(got: number, max: number): { level: 1 | 2 | 3 | 4; band: string } | null {
  if (max <= 0) return null;
  const share = got / max;
  const level = share < 0.25 ? 1 : share < 0.5 ? 2 : share < 0.75 ? 3 : 4;
  return { level, band: ["1–2", "3–4", "5–6", "7–8"][level - 1] };
}

export type RungState = { rung: number; name: string; best: number | null; open: boolean; passed: boolean };

/** Ladder state from saved sittings alone: rung n opens when rung n−1 reached 80%. */
export function ladderState(attempts: { rung: number | null; score: number; max: number }[]): RungState[] {
  const best = new Map<number, number>();
  for (const a of attempts) {
    if (!a.rung || a.max <= 0) continue;
    best.set(a.rung, Math.max(best.get(a.rung) ?? 0, a.score / a.max));
  }
  return RUNGS.map(({ rung, name }) => {
    const mine = best.get(rung) ?? null;
    const before = rung === 1 ? 1 : (best.get(rung - 1) ?? 0);
    return { rung, name, best: mine, open: before >= UNLOCK_AT, passed: (mine ?? 0) >= UNLOCK_AT };
  });
}

/** Mastered: 80% of the marks, with every question tried. */
export function masteryOf(rows: { best: number; max: number }[], questionCount: number) {
  const got = rows.reduce((sum, r) => sum + r.best, 0);
  const max = rows.reduce((sum, r) => sum + r.max, 0);
  const share = max > 0 ? got / max : 0;
  return { share, tried: rows.length, mastered: rows.length >= questionCount && questionCount > 0 && share >= UNLOCK_AT };
}

/** Sum two tallies, for criterion levels across many sittings. */
export function addTally(into: Tally, more: unknown): Tally {
  if (!more || typeof more !== "object") return into;
  for (const [key, value] of Object.entries(more as Record<string, unknown>)) {
    const v = value as { got?: unknown; max?: unknown };
    if (typeof v?.got !== "number" || typeof v?.max !== "number") continue;
    const row = (into[key] ??= { got: 0, max: 0 });
    row.got += v.got;
    row.max += v.max;
  }
  return into;
}
