/**
 * "Reads as": a typed answer turned into LaTeX, so the student sees how the
 * line they typed will be read before they check it. `x^2-9/x^2+x-6` comes
 * back as x² − 9/x² + x − 6, with only the 9 over x²: the preview shows the
 * missing brackets instead of a wrong mark showing them later.
 *
 * Display only. Marking never uses this: it goes through `marking.ts` on the
 * server. A small recursive-descent reader, never `eval`, pure.
 */

export type Preview = { latex: string } | { error: string };

type Tok = { k: "num" | "word" | "sym"; v: string };

const FUNCS: Record<string, string> = {
  sin: "\\sin",
  cos: "\\cos",
  tan: "\\tan",
  asin: "\\sin^{-1}",
  acos: "\\cos^{-1}",
  atan: "\\tan^{-1}",
  sinh: "\\sinh",
  cosh: "\\cosh",
  tanh: "\\tanh",
  log: "\\log",
  ln: "\\ln",
  exp: "\\exp",
};

const RELATIONS: Record<string, string> = { "=": "=", "<": "<", ">": ">", "≤": "\\le", "≥": "\\ge", "≠": "\\ne", "≈": "\\approx" };
const SYMBOLS: Record<string, string> = {
  π: "\\pi",
  "∞": "\\infty",
  θ: "\\theta",
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  Δ: "\\Delta",
  λ: "\\lambda",
  μ: "\\mu",
  σ: "\\sigma",
  ℕ: "\\mathbb{N}",
  ℤ: "\\mathbb{Z}",
  ℚ: "\\mathbb{Q}",
  ℝ: "\\mathbb{R}",
};

class ReadError extends Error {}

/** "\\left(a\\right)" as one whole group loses its brackets: it is going on top of a fraction bar. */
function unwrap(latex: string): string {
  const open = "\\left(";
  const close = "\\right)";
  if (!latex.startsWith(open) || !latex.endsWith(close)) return latex;
  let depth = 0;
  for (let i = 0; i < latex.length; ) {
    if (latex.startsWith(open, i)) {
      depth += 1;
      i += open.length;
    } else if (latex.startsWith(close, i)) {
      depth -= 1;
      i += close.length;
      if (depth === 0 && i < latex.length) return latex; // "(a)(b)": two groups, keep both
    } else i += 1;
  }
  return latex.slice(open.length, -close.length);
}

function normalise(input: string): string {
  return input
    .replace(/sin⁻¹/g, "asin")
    .replace(/cos⁻¹/g, "acos")
    .replace(/tan⁻¹/g, "atan")
    .replace(/\*\*/g, "^")
    .replace(/[−‒–—]/g, "-")
    .replace(/[×·⋅]/g, "*")
    .replace(/÷/g, "/")
    .replace(/<=/g, "≤")
    .replace(/>=/g, "≥")
    .replace(/!=/g, "≠")
    .replace(/\+-|\+\/-/g, "±")
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => `^${[...m].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(c)).join("")}`);
}

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
    if (num) {
      out.push({ k: "num", v: num[0] });
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z]+/.exec(s.slice(i));
    if (word) {
      out.push({ k: "word", v: word[0] });
      i += word[0].length;
      continue;
    }
    out.push({ k: "sym", v: c });
    i += c.length;
  }
  return out;
}

function reader(toks: Tok[]) {
  let i = 0;
  const peek = () => toks[i];
  const isSym = (v: string) => peek()?.k === "sym" && peek()?.v === v;
  const take = () => toks[i++];

  // sum := term (('+' | '-' | '±') term)*
  const sum = (): string => {
    let out = term();
    while (peek()?.k === "sym" && ["+", "-", "±"].includes(peek()!.v)) {
      const op = take().v;
      out += op === "±" ? " \\pm " : ` ${op} `;
      out += term();
    }
    return out;
  };

  // term := unary (('*' | '/') unary | implicit unary)*
  const term = (): string => {
    let out = unary();
    for (;;) {
      const t = peek();
      if (!t) break;
      if (t.k === "sym" && t.v === "*") {
        take();
        out += " \\times " + unary();
      } else if (t.k === "sym" && t.v === "/") {
        take();
        out = `\\frac{${unwrap(out)}}{${unary(true)}}`;
      } else if (t.k === "num" || t.k === "word" || (t.k === "sym" && ["(", "√", "∛", "|", ...Object.keys(SYMBOLS)].includes(t.v))) {
        // "2x", "3(x+1)", "x√2": a product with no sign written.
        if (t.k === "sym" && t.v === "|" && closesAbs) break;
        out += t.k === "num" && /\d$/.test(out) ? " \\cdot " + unary() : " " + unary();
      } else break;
    }
    return out;
  };

  let closesAbs = false;

  // unary := '-' unary | power
  const unary = (strip = false): string => {
    if (isSym("-")) {
      take();
      return "-" + unary();
    }
    if (isSym("±")) {
      take();
      return "\\pm " + unary();
    }
    return power(strip);
  };

  // power := atom ('^' unary)? postfix*
  const power = (strip: boolean): string => {
    let base = atom(strip);
    if (isSym("^")) {
      take();
      const exp = unary(true);
      base = `{${base}}^{${exp}}`;
    }
    while (isSym("!") || isSym("°")) base += take().v === "!" ? "!" : "^{\\circ}";
    return base;
  };

  const group = (open: string, close: string): string => {
    take();
    const inside = sum();
    if (!isSym(close)) throw new ReadError(open === "(" ? "A bracket is not closed." : "A | is not closed.");
    take();
    return inside;
  };

  // A bracket straight under a fraction bar or an exponent is shown without the brackets: (x+1)/(x-2) reads as a stacked fraction.
  const atom = (strip: boolean): string => {
    const t = peek();
    if (!t) throw new ReadError("The answer stops too early.");
    if (t.k === "num") return take().v;
    if (t.k === "sym") {
      if (t.v === "(") {
        const inside = group("(", ")");
        return strip ? inside : `\\left(${inside}\\right)`;
      }
      if (t.v === "|") {
        const was = closesAbs;
        closesAbs = true;
        const inside = group("|", "|");
        closesAbs = was;
        return `\\left|${inside}\\right|`;
      }
      if (t.v === "√" || t.v === "∛") {
        take();
        const arg = isSym("(") ? group("(", ")") : power(true);
        return t.v === "√" ? `\\sqrt{${arg}}` : `\\sqrt[3]{${arg}}`;
      }
      if (SYMBOLS[t.v]) return (take(), SYMBOLS[t.v]);
      throw new ReadError(`"${t.v}" does not belong here.`);
    }
    // A word: a function, sqrt/cbrt/abs, pi, or letters (variables).
    const w = take().v;
    const lower = w.toLowerCase();
    if (lower === "sqrt" || lower === "cbrt" || lower === "abs") {
      if (!isSym("(")) throw new ReadError(`${lower} needs brackets, like ${lower}(x).`);
      const arg = group("(", ")");
      return lower === "sqrt" ? `\\sqrt{${arg}}` : lower === "cbrt" ? `\\sqrt[3]{${arg}}` : `\\left|${arg}\\right|`;
    }
    if (FUNCS[lower]) {
      if (!isSym("(")) {
        // "sin x", "log 5": one factor as the argument.
        return `${FUNCS[lower]} ${power(false)}`;
      }
      return `${FUNCS[lower]}\\left(${group("(", ")")}\\right)`;
    }
    if (lower === "pi") return "\\pi";
    if (lower === "or" || lower === "and") throw new ReadError("");
    return w.length > 1 ? w.split("").join(" ") : w;
  };

  return {
    sum,
    done: () => i >= toks.length,
    rest: () =>
      toks
        .slice(i)
        .map((t) => t.v)
        .join(""),
    peek,
    take,
  };
}

/** One side of a relation, or one value in a list. */
function readExpression(text: string): string {
  const toks = tokenize(text);
  if (toks.length === 0) return "";
  const r = reader(toks);
  const latex = r.sum();
  if (!r.done()) {
    const left = r.rest();
    if (left.startsWith(")")) throw new ReadError("There is a ) with no ( before it.");
    throw new ReadError(`"${left}" is left over: check the brackets and signs.`);
  }
  return latex;
}

/** A whole relation: "x = 5", "2x + 1 ≤ 7", "y = mx + c". */
function readRelation(text: string): string {
  const parts = text.split(/([=<>≤≥≠≈])/);
  return parts.map((p, k) => (k % 2 ? ` ${RELATIONS[p]} ` : readExpression(p))).join("");
}

/**
 * The preview for a typed answer. Lists ("3, -2", "x = 5 or x = -8") are
 * read piece by piece. Null when there is nothing worth showing (empty, or a
 * single plain number that already reads as itself).
 */
export function previewAnswer(input: string): Preview | null {
  const text = normalise(input.trim());
  if (!text) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  try {
    const pieces = text.split(/\s*(,|;|\bor\b|\band\b)\s*/i);
    const latex = pieces
      .map((p, k) => (k % 2 ? (p === "," || p === ";" ? ",\\ " : `\\ \\text{${p.toLowerCase()}}\\ `) : readRelation(p)))
      .join("");
    return { latex };
  } catch (e) {
    return { error: e instanceof ReadError && e.message ? e.message : "We cannot read this yet: check the brackets." };
  }
}
