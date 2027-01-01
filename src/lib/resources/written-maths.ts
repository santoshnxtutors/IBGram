import { latexOf } from "./math-preview";

/**
 * A student writes words and maths in one line: "same base: add, so x^2 × x^3 = x^5". This finds the maths, so the
 * line can be shown as it would stand on paper. What they typed is never changed, and what is not surely maths stays words.
 *
 * Display only, and pure: the writing box, My list and the tests share it.
 */
export type Piece = { text: string } | { latex: string };
type Tok = { v: string; k: "space" | "num" | "name" | "word" | "op" | "mark" };

const GREEK: Record<string, string> = { pi: "π", lambda: "λ", mu: "μ", theta: "θ", alpha: "α", beta: "β", gamma: "γ", sigma: "σ", delta: "Δ", infinity: "∞", sqrt: "√", cbrt: "∛" };
const FUNCTIONS = /^(?:a?sin|a?cos|a?tan|arcsin|arccos|arctan|sinh|cosh|tanh|sec|csc|cosec|cot|log|ln|abs)$/i;
/** Short words with no a, e, i, o, u, and units: never a product of letters. */
const SHORT_WORDS = /^(?:by|my|try|why|dry|cry|fly|sky|shy|hmm|ms|mr|mrs|dr|vs|cm|mm|km|kg|ml|hr|hrs|hl|sl|dp|myp|pm|th|st|nd|rd)$/i;
const ARTICLE = /^[aAI]$/;
const LEX = /(\s+)|(\d+(?:\.\d+)?)|([A-Za-z]+(?:['’][A-Za-z]{1,2}(?![A-Za-z(]))*)|(=>|->|<=|>=|!=|\+\/-|\+-|[-+*/^_=<>≤≥≠≈⊥∥∈±×÷·⋅√∛()|°'−⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉∩∪παβγθλμσΔ∞ℕℤℚℝ])|([\s\S])/gu;
const RELATION = /^(?:[=<>≤≥≠≈⊥∥∈]|<=|>=|!=)$/;
const JOINS = /^(?:[-+*/^_±×÷·⋅−∩∪]|\+-|\+\/-)$/;
const VALUE = /^[παβγθλμσΔ∞ℕℤℚℝ]$/;
const SUPER = /^[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]$/;
const ARROWS: Record<string, string> = { "=>": "\\Rightarrow", "->": "\\to" };

function lex(line: string): Tok[] {
  const toks: Tok[] = [];
  for (const [v, space, num, letters, op] of line.matchAll(LEX)) {
    if (space) toks.push({ v, k: "space" });
    else if (num) toks.push({ v, k: "num" });
    else if (op) toks.push({ v, k: "op" });
    else if (!letters) toks.push({ v, k: "mark" });
    else if (GREEK[v.toLowerCase()]) toks.push({ v: GREEK[v.toLowerCase()], k: "op" });
    else if (v.length === 1 || FUNCTIONS.test(v) || (v.length <= 3 && !/[aeiou'’]/i.test(v) && !SHORT_WORDS.test(v))) toks.push({ v, k: "name" });
    else toks.push({ v, k: "word" });
  }
  return toks;
}

/** What a mark or a word is depends on what stands beside it. */
function settle(toks: Tok[]): Tok[] {
  const beside = (i: number, by: 1 | -1) => toks[i + by]?.k === "space" ? toks[i + 2 * by] : toks[i + by];
  const signs = (t?: Tok) => !!t && t.k === "op" && (RELATION.test(t.v) || JOINS.test(t.v));
  return toks.map((t, i) => {
    const [before, after] = [beside(i, -1), beside(i, 1)];
    // "10 sec", "the sin of": a function with nothing after it is a word.
    if (FUNCTIONS.test(t.v) && !(after && (["num", "name"].includes(after.k) || VALUE.test(after.v) || /^[(^_√∛|]$/.test(after.v) || SUPER.test(after.v)))) return { ...t, k: "word" };
    // "AB = 5": two capitals are a length or a vector when a sign stands beside them.
    if (t.k === "word" && /^[A-Z]{2}$/.test(t.v) && (signs(before) || signs(after))) return { ...t, k: "name" };
    // "r . n": a dot with space on both sides is a product.
    if (t.v === "." && toks[i - 1]?.k === "space" && toks[i + 1]?.k === "space" && before?.k === "name" && after?.k === "name") return { v: "·", k: "op" };
    if (t.v === "_" && (toks[i - 1]?.k === "space" || toks[i + 1]?.k === "space")) return { ...t, k: "mark" };
    if (t.v === "!" && ["num", "name"].includes(toks[i - 1]?.k) && signs(after)) return { ...t, k: "op" };
    return t;
  });
}

const written = (toks: readonly Tok[]) => toks.map((t) => t.v).join("");

/** One run with no word in it. It is maths when something happens in it, or when it is a letter that is not a word. */
function readRun(toks: Tok[], ends: boolean): Piece[] {
  const first = toks.findIndex((t) => t.k !== "space");
  if (first < 0) return [{ text: written(toks) }];
  let last = toks.findLastIndex((t) => t.k !== "space") + 1;
  const around = (inside: Piece[]): Piece[] => [{ text: written(toks.slice(0, first)) }, ...inside, { text: written(toks.slice(last)) }];
  const cut = (at: number): Piece[] => [...readRun(toks.slice(0, at), false), { text: toks[at].v }, ...readRun(toks.slice(at + 1), ends)];

  // A bracket with no partner is a bracket of the sentence. At the end of the line it may still be closed.
  const open: number[] = [];
  for (const [i, t] of toks.entries()) {
    if (t.v === "(") open.push(i);
    else if (t.v === ")" && open.pop() === undefined) return cut(i);
    else if (t.v === "," && !open.length) return cut(i);
  }
  if (open.length && !ends) return cut(open[0]);

  // "I call x a letter": a and I are words when they stand alone with no sign beside them.
  const alone = (i: number, by: 1 | -1) => !toks[i + by] || (toks[i + by].k === "space" && toks[i + 2 * by]?.k !== "op");
  const article = toks.findIndex((t, i) => ARTICLE.test(t.v) && alone(i, -1) && alone(i, 1));
  if (article >= 0) return cut(article);
  // A dash that opens a line is a dash.
  if (/^[+*/^×÷·⋅]$/.test(toks[first].v) || (/^[-−]$/.test(toks[first].v) && (toks[first + 1]?.k === "space" || first + 1 === last))) return cut(first);
  // A sign at the end waits for what comes next: "x^2 +" while they type.
  const hangs = ({ v, k }: Tok, i: number) => {
    if (k === "space") return true;
    if (k !== "op") return false;
    if (v === "'") return toks[i - 1]?.k !== "name";
    if (v === "|") return toks.slice(first, last).filter((t) => t.v === "|").length % 2 === 1;
    return JOINS.test(v) || RELATION.test(v) || /^[√∛(]$/.test(v);
  };
  while (last > first && hangs(toks[last - 1], last - 1)) last -= 1;
  const run = toks.slice(first, last);
  const acts = run.some((t) => (t.k === "op" && !/^[()',|]$/.test(t.v)) || FUNCTIONS.test(t.v)) || run.some((t, i) => t.k === "num" && run[i + 1]?.k === "name") || run.some((t, i) => t.k === "name" && run[i + 1]?.v === "(");
  const values = run.filter((t) => t.k === "num" || t.k === "name" || VALUE.test(t.v)).length;
  const point = run[0]?.v === "(" && run.some((t) => t.v === ",");
  const letter = run.length === 1 && run[0].k === "name" && !ARTICLE.test(run[0].v) && !FUNCTIONS.test(run[0].v);
  if (!values || !(acts || point || letter)) return [{ text: written(toks) }];
  const unclosed = run.filter((t) => t.v === "(").length - run.filter((t) => t.v === ")").length;
  const latex = latexOf(written(run) + ")".repeat(Math.max(0, unclosed)));
  return latex ? around([{ latex }]) : [{ text: written(toks) }];
}

function readLine(line: string): Piece[] {
  // A date is not a fraction of a fraction.
  const date = /\d+\/\d+\/\d+/.exec(line);
  if (date) return [...readLine(line.slice(0, date.index)), { text: date[0] }, ...readLine(line.slice(date.index + date[0].length))];
  const toks = settle(lex(line));
  const out: Piece[] = [];
  let run: Tok[] = [];
  let depth = 0;
  const close = (ends: boolean) => {
    if (run.length) out.push(...readRun(run, ends));
    run = [];
    depth = 0;
  };
  toks.forEach((t, i) => {
    const before = toks[i - 1]?.k === "space" ? toks[i - 2] : undefined;
    if (ARROWS[t.v]) {
      close(false);
      out.push({ latex: ARROWS[t.v] });
    } else if (t.k === "word" || (t.k === "mark" && !(t.v === "," && depth > 0))) {
      close(false);
      out.push({ text: t.v });
    } else {
      // "2 3" is two numbers, not a product; "log_2 8" is a base and its number.
      if (t.k === "num" && before?.k === "num" && toks[i - 3]?.v !== "_") close(false);
      depth += t.v === "(" ? 1 : t.v === ")" ? -1 : 0;
      run.push(t);
    }
  });
  close(true);
  const joined: Piece[] = [];
  for (const p of out) {
    const last = joined[joined.length - 1];
    if ("latex" in p) joined.push(p);
    else if (last && "text" in last) last.text += p.text;
    else if (p.text) joined.push({ ...p });
  }
  return joined;
}

/** The writing line by line, each line in pieces of words and maths. */
export const readWritten = (text: string): Piece[][] => text.split("\n").map(readLine);
export const hasMaths = (line: readonly Piece[]) => line.some((p) => "latex" in p);
