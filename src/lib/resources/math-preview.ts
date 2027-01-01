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
  arcsin: "\\arcsin",
  arccos: "\\arccos",
  arctan: "\\arctan",
  sec: "\\sec",
  csc: "\\csc",
  cosec: "\\operatorname{cosec}",
  cot: "\\cot",
};

const RELATIONS: Record<string, string> = { "=": "=", "<": "<", ">": ">", "≤": "\\le", "≥": "\\ge", "≠": "\\ne", "≈": "\\approx", "⊥": "\\perp", "∥": "\\parallel", "∈": "\\in" };
const SUMS: Record<string, string> = { "+": " + ", "-": " - ", "±": " \\pm ", "∩": " \\cap ", "∪": " \\cup " };
const SYMBOLS: Record<string, string> = {
  π: "\\pi",
  "∞": "\\infty",
  θ: "\\theta",
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  Δ: "\\Delta",
  "∠": "\\angle",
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
    .replace(/([\^_])\{([^{}]*)\}/g, "$1($2)")
    .replace(/[−‒–—]/g, "-")
    .replace(/×/g, "*")
    .replace(/⋅/g, "·")
    .replace(/÷/g, "/")
    .replace(/<=/g, "≤")
    .replace(/>=/g, "≥")
    .replace(/!=/g, "≠")
    .replace(/\+-|\+\/-/g, "±")
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, (m) => `_${[...m].map((c) => "₀₁₂₃₄₅₆₇₈₉".indexOf(c)).join("")}`)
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

/** Units that are never a product of letters, and speeds, densities and the like, which are not fractions to work out. */
const UNIT = /^(?:cm|mm|km|kg|ml|mol)$/;
const PER = /^(?:(?:m|cm|km)\/(?:s|h)|kg\/m|g\/(?:cm|ml|mol)|N\/(?:m|kg|C)|J\/(?:kg|s|C|mol)|C\/s)$/;

/** Letters that name a function in a student's own writing: 1/f(x) has the whole f(x) under the bar. */
const CALLS = /^[fghFGHPE]$/;

/**
 * `own`: the student's own writing, where f(x) is a function and m/s is a unit. The preview of an answer leaves it off,
 * because it shows what the marker reads: a product there.
 */
function reader(toks: Tok[], own: boolean) {
  let i = 0;
  const peek = () => toks[i];
  const isSym = (v: string) => peek()?.k === "sym" && peek()?.v === v;
  const take = () => toks[i++];

  // sum := term (('+' | '-' | '±' | '∩' | '∪') term)*
  const sum = (): string => {
    let out = term();
    while (peek()?.k === "sym" && SUMS[peek()!.v]) out += SUMS[take().v] + term();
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
      } else if (t.k === "sym" && t.v === "·") {
        // A dot stays a dot: for vectors, a · b and a × b are two different products.
        take();
        out += " \\cdot " + unary();
      } else if (t.k === "sym" && t.v === "/") {
        take();
        out = `\\frac{${unwrap(out)}}{${unary(true)}}`;
      } else if (t.k === "num" || t.k === "word" || (t.k === "sym" && ["(", "√", "∛", "|", ...Object.keys(SYMBOLS)].includes(t.v))) {
        // "2x", "3(x+1)", "x√2": a product with no sign written.
        if (t.k === "sym" && t.v === "|" && (closesAbs || given)) break;
        // "f(x)", "A(2, 1)": a name and its bracket stand close together.
        if (t.v === "(" && toks[i - 1]?.k === "word") out += "\\mathopen{}";
        out += t.k === "num" && /\d$/.test(out) ? " \\cdot " + unary() : " " + unary();
      } else break;
    }
    return out;
  };

  let closesAbs = false;
  /** Inside P( ), a | is "given", not the start of |x|. */
  let given = false;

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
  // A bracket straight under a fraction bar or in an exponent is shown without its brackets, (x+1)/(x-2), but only when
  // it stands there alone: 1/(x+1)^2 keeps them.
  const power = (strip: boolean): string => {
    let base = atom();
    const start = i;
    if (isSym("^")) {
      take();
      const exp = unary(true);
      base = `{${base}}^{${exp}}`;
    }
    while (isSym("!") || isSym("°") || isSym("'")) base += { "!": "!", "°": "^{\\circ}", "'": "'" }[take().v];
    return strip && i === start ? unwrap(base) : base;
  };

  // "u_1", "log_2", "u_(n+1)": a small number or letter below the line.
  const below = (): string => {
    if (!isSym("_")) return "";
    take();
    return `_{${unwrap(atom())}}`;
  };

  const group = (open: string, close: string): string => {
    const was = given;
    given = own && open === "(" && toks[i - 1]?.v === "P";
    take();
    let inside = sum();
    if (given && isSym("|")) {
      take();
      inside += ` \\mid ${sum()}`;
    }
    given = was;
    // A point or a vector: (2, 1, 1).
    while (open === "(" && isSym(",")) {
      take();
      inside += `,\\ ${sum()}`;
    }
    if (!isSym(close)) throw new ReadError(open === "(" ? "A bracket is not closed." : "A | is not closed.");
    take();
    return inside;
  };

  const atom = (): string => {
    const t = peek();
    if (!t) throw new ReadError("The answer stops too early.");
    if (t.k === "num") return take().v;
    if (t.k === "sym") {
      if (t.v === "(") {
        return `\\left(${group("(", ")")}\\right)`;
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
    const afterNumber = toks[i - 1]?.k === "num";
    const w = take().v;
    if (own && afterNumber && isSym("/") && PER.test(`${w}/${toks[i + 1]?.v}`)) return (take(), `\\,\\text{${w}/${take().v}}`);
    if (UNIT.test(w) && (own || afterNumber)) return `\\,\\text{${w}}`;
    const lower = w.toLowerCase();
    if (lower === "sqrt" || lower === "cbrt" || lower === "abs") {
      if (!isSym("(")) throw new ReadError(`${lower} needs brackets, like ${lower}(x).`);
      const arg = group("(", ")");
      return lower === "sqrt" ? `\\sqrt{${arg}}` : lower === "cbrt" ? `\\sqrt[3]{${arg}}` : `\\left|${arg}\\right|`;
    }
    // "10 sec" is a time.
    if (FUNCS[lower] && !(lower === "sec" && !peek())) {
      let name = FUNCS[lower] + below();
      // "sin^2 x": the power stands on the name, and the argument comes after it.
      if (isSym("^")) {
        take();
        name += `^{${isSym("-") ? (take(), `-${unwrap(atom())}`) : unwrap(atom())}}`;
      }
      if (!isSym("(")) {
        // "sin x", "log 5": one factor as the argument.
        return `${name} ${power(false)}`;
      }
      return `${name}\\left(${group("(", ")")}\\right)`;
    }
    if (lower === "pi") return "\\pi";
    if (lower === "or" || lower === "and") throw new ReadError("");
    let name = (w.length > 1 ? w.split("").join(" ") : w) + below();
    if (!own || !CALLS.test(w)) return name;
    while (isSym("'")) name += take().v;
    return isSym("(") ? `${name}\\mathopen{}\\left(${group("(", ")")}\\right)` : name;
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
function readExpression(text: string, own: boolean): string {
  const toks = tokenize(text);
  if (toks.length === 0) return "";
  const r = reader(toks, own);
  const latex = r.sum();
  if (!r.done()) {
    const left = r.rest();
    if (left.startsWith(")")) throw new ReadError("There is a ) with no ( before it.");
    throw new ReadError(`"${left}" is left over: check the brackets and signs.`);
  }
  return latex;
}

/** A whole relation: "x = 5", "2x + 1 ≤ 7", "y = mx + c". */
function readRelation(text: string, own = false): string {
  const parts = text.split(/([=<>≤≥≠≈⊥∥∈])/);
  return parts.map((p, k) => (k % 2 ? ` ${RELATIONS[p]} ` : readExpression(p, own))).join("");
}

/** The values of a list, and what stands between them. A comma inside brackets belongs to a point, not to the list. */
function splitList(text: string): string[] {
  const out = [""];
  let depth = 0;
  for (const piece of text.split(/(\s*(?:,|;|\bor\b|\band\b)\s*)/i)) {
    if (out.length % 2 === 0) out.push("");
    const sep = /^\s*(?:,|;|or|and)\s*$/i.test(piece);
    if (sep && depth <= 0) out.push(piece.trim());
    else {
      out[out.length - 1] += piece;
      for (const c of piece) depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    }
  }
  return out;
}

/** One run of maths as LaTeX; null when it cannot be read. For text where words and maths stand together. */
export function latexOf(run: string): string | null {
  try {
    return readRelation(normalise(run), true).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Our own stored answer, "2*x*(x-5)", as it stands in a book: a star before a letter or a bracket is not written.
 * Null when it cannot be read.
 */
export function keyLatex(expr: string): string | null {
  try {
    return readRelation(normalise(expr).replace(/\*\s*(?=[A-Za-zπ√(|])/g, " ")).trim() || null;
  } catch {
    return null;
  }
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
    const latex = splitList(text)
      .map((p, k) => (k % 2 ? (p === "," || p === ";" ? ",\\ " : `\\ \\text{${p.toLowerCase()}}\\ `) : readRelation(p)))
      .join("");
    return { latex };
  } catch (e) {
    return { error: e instanceof ReadError && e.message ? e.message : "We cannot read this yet: check the brackets." };
  }
}
