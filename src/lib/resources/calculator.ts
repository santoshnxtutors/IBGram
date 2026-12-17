/**
 * The IBGram scientific calculator's engine: the one used beside every
 * question, in the practice banks and in the mock exam room, so nothing about
 * the calculator is new on exam day.
 *
 * A small parser, never `eval`: numbers, π, e, Ans; + − × ÷ ^; postfix !;
 * nCr and nPr written "5C2" / "5P2"; implicit multiplication ("2π", "3(x)",
 * "(1+2)(3+4)"); sin cos tan and their inverses in degrees or radians; log
 * (base 10), ln, √, ∛; "×10^" for EXP. Unary minus binds looser than ^, so
 * −2^2 = −4 as on a school calculator.
 *
 * Pure: safe in the browser and in tests.
 */

export type AngleUnit = "deg" | "rad";

export class CalcError extends Error {}

type Tok =
  | { t: "num"; v: number }
  | { t: "fn"; v: string }
  | { t: "op"; v: "+" | "-" | "*" | "/" | "^" | "C" | "P" }
  | { t: "post" }
  | { t: "lp" }
  | { t: "rp" };

const FUNCS = new Set(["sin", "cos", "tan", "asin", "acos", "atan", "log", "ln", "sqrt", "cbrt", "abs", "neg"]);
const PREC: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, C: 3, P: 3, "^": 5 };
const NEG_PREC = 4;

/** What the keys type, read as the parser's words. */
export function normalise(input: string): string {
  return String(input)
    .replace(/sin⁻¹/g, "asin")
    .replace(/cos⁻¹/g, "acos")
    .replace(/tan⁻¹/g, "atan")
    .replace(/√/g, "sqrt")
    .replace(/∛/g, "cbrt")
    .replace(/π/g, "pi")
    .replace(/×10\^/g, "*10^")
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");
}

function tokenize(src: string, ans: number): Tok[] {
  const s = normalise(src);
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j += 1;
      const text = s.slice(i, j);
      if ((text.match(/\./g) ?? []).length > 1 || text === ".") throw new CalcError("A number has two decimal points.");
      out.push({ t: "num", v: Number(text) });
      i = j;
      continue;
    }
    if (ch === "C" || ch === "P") {
      out.push({ t: "op", v: ch });
      i += 1;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      // Capital C and P are nCr / nPr, never part of a word: "AnsC2" is Ans choose 2.
      while (j < s.length && /[a-zA-BD-OQ-Z]/.test(s[j])) j += 1;
      const word = s.slice(i, j);
      const lower = word.toLowerCase();
      if (lower === "pi") out.push({ t: "num", v: Math.PI });
      else if (word === "e") out.push({ t: "num", v: Math.E });
      else if (lower === "ans") out.push({ t: "num", v: ans });
      else if (FUNCS.has(lower) && lower !== "neg") out.push({ t: "fn", v: lower });
      else throw new CalcError(`"${word}" is not a key on this calculator.`);
      i = j;
      continue;
    }
    if (ch === "(") out.push({ t: "lp" });
    else if (ch === ")") out.push({ t: "rp" });
    else if (ch === "!") out.push({ t: "post" });
    else if ("+-*/^".includes(ch)) out.push({ t: "op", v: ch as "+" });
    else throw new CalcError(`"${ch}" cannot be used here.`);
    i += 1;
  }
  return out;
}

/** Add the multiplications people leave out, and mark unary minus. */
function shape(tokens: Tok[]): Tok[] {
  const out: Tok[] = [];
  for (const tok of tokens) {
    const prev = out[out.length - 1];
    const endsValue = !!prev && (prev.t === "num" || prev.t === "rp" || prev.t === "post");
    if (endsValue && (tok.t === "num" || tok.t === "fn" || tok.t === "lp")) out.push({ t: "op", v: "*" });
    if (tok.t === "op" && (tok.v === "-" || tok.v === "+") && !endsValue) {
      if (tok.v === "-") out.push({ t: "fn", v: "neg" });
      continue;
    }
    out.push(tok);
  }
  return out;
}

function toRpn(tokens: Tok[]): Tok[] {
  const out: Tok[] = [];
  const stack: Tok[] = [];
  const precOf = (tok: Tok) => (tok.t === "fn" ? (tok.v === "neg" ? NEG_PREC : 9) : tok.t === "op" ? PREC[tok.v] : -1);
  for (const tok of tokens) {
    if (tok.t === "num" || tok.t === "post") out.push(tok);
    else if (tok.t === "fn" || tok.t === "lp") stack.push(tok);
    else if (tok.t === "rp") {
      while (stack.length && stack[stack.length - 1].t !== "lp") out.push(stack.pop()!);
      if (!stack.length) throw new CalcError("A closing bracket has no opening bracket.");
      stack.pop();
      if (stack.length && stack[stack.length - 1].t === "fn" && (stack[stack.length - 1] as { v: string }).v !== "neg") out.push(stack.pop()!);
    } else {
      const p = PREC[tok.v];
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.t === "lp") break;
        const tp = precOf(top);
        if (tp > p || (tp === p && tok.v !== "^")) out.push(stack.pop()!);
        else break;
      }
      stack.push(tok);
    }
  }
  while (stack.length) {
    const tok = stack.pop()!;
    if (tok.t === "lp") throw new CalcError("A bracket is not closed.");
    out.push(tok);
  }
  return out;
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) throw new CalcError("n! needs a whole number of 0 or more.");
  if (n > 170) throw new CalcError("That factorial is too large.");
  let f = 1;
  for (let k = 2; k <= n; k += 1) f *= k;
  return f;
}

function choose(n: number, r: number, perm: boolean): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n) throw new CalcError("nCr and nPr need whole numbers with r ≤ n.");
  let v = 1;
  for (let k = 0; k < r; k += 1) v *= (n - k) / (perm ? 1 : k + 1);
  return Math.round(v);
}

/** Evaluate one line. Throws CalcError with a sentence a student can act on. */
export function evaluate(input: string, opts: { angle?: AngleUnit; ans?: number } = {}): number {
  const angle = opts.angle ?? "deg";
  if (!String(input).trim()) return 0;
  const rpn = toRpn(shape(tokenize(input, opts.ans ?? 0)));
  const toRad = (x: number) => (angle === "deg" ? (x * Math.PI) / 180 : x);
  const fromRad = (x: number) => (angle === "deg" ? (x * 180) / Math.PI : x);
  const exactTrig = (x: number) => (Math.abs(x) < 1e-12 ? 0 : x);
  const fn: Record<string, (x: number) => number> = {
    sin: (x) => exactTrig(Math.sin(toRad(x))),
    cos: (x) => exactTrig(Math.cos(toRad(x))),
    tan: (x) => {
      if (angle === "deg" && Math.abs(((x % 180) + 180) % 180 - 90) < 1e-9) throw new CalcError("tan is undefined there.");
      return exactTrig(Math.tan(toRad(x)));
    },
    asin: (x) => {
      if (x < -1 || x > 1) throw new CalcError("sin⁻¹ needs a value from −1 to 1.");
      return fromRad(Math.asin(x));
    },
    acos: (x) => {
      if (x < -1 || x > 1) throw new CalcError("cos⁻¹ needs a value from −1 to 1.");
      return fromRad(Math.acos(x));
    },
    atan: (x) => fromRad(Math.atan(x)),
    log: (x) => {
      if (x <= 0) throw new CalcError("log needs a positive number.");
      return Math.log10(x);
    },
    ln: (x) => {
      if (x <= 0) throw new CalcError("ln needs a positive number.");
      return Math.log(x);
    },
    sqrt: (x) => {
      if (x < 0) throw new CalcError("√ needs a number of 0 or more.");
      return Math.sqrt(x);
    },
    cbrt: Math.cbrt,
    abs: Math.abs,
    neg: (x) => -x,
  };
  const stack: number[] = [];
  for (const tok of rpn) {
    if (tok.t === "num") stack.push(tok.v);
    else if (tok.t === "post") {
      if (!stack.length) throw new CalcError("! needs a number before it.");
      stack.push(factorial(stack.pop()!));
    } else if (tok.t === "fn") {
      if (!stack.length) throw new CalcError(`${tok.v === "neg" ? "−" : tok.v} needs a number.`);
      stack.push(fn[tok.v](stack.pop()!));
    } else if (tok.t === "op") {
      const b = stack.pop();
      const a = stack.pop();
      if (a === undefined || b === undefined) throw new CalcError("Something is missing next to an operation.");
      if (tok.v === "/" && b === 0) throw new CalcError("You cannot divide by zero.");
      stack.push(
        tok.v === "+" ? a + b
          : tok.v === "-" ? a - b
            : tok.v === "*" ? a * b
              : tok.v === "/" ? a / b
                : tok.v === "^" ? Math.pow(a, b)
                  : choose(a, b, tok.v === "P"),
      );
    }
  }
  if (stack.length !== 1) throw new CalcError("Check the expression: something is missing.");
  const v = stack[0];
  if (!Number.isFinite(v)) throw new CalcError("The answer is too large or undefined.");
  return Math.abs(v) < 1e-13 ? 0 : v;
}

/** The answer as the display shows it: ten significant figures, scientific when large or tiny. */
export function formatResult(v: number): string {
  if (v === 0) return "0";
  if (Math.abs(v) >= 1e10 || Math.abs(v) < 1e-6) {
    const [m, e] = v.toExponential(9).split("e");
    return `${String(Number(m))}×10^${Number(e)}`;
  }
  return String(Number(v.toPrecision(10)));
}

/** S⇔D: the answer as a fraction when it is one (denominator up to 1000), else null. */
export function asFraction(v: number): string | null {
  if (!Number.isFinite(v) || Number.isInteger(v)) return null;
  const sign = v < 0 ? "−" : "";
  let x = Math.abs(v);
  let [h1, h0, k1, k0] = [1, 0, 0, 1];
  for (let i = 0; i < 20; i += 1) {
    const a = Math.floor(x);
    [h1, h0] = [a * h1 + h0, h1];
    [k1, k0] = [a * k1 + k0, k1];
    if (k1 > 1000) return null;
    if (Math.abs(Math.abs(v) - h1 / k1) < 1e-10) return k1 === 1 ? null : `${sign}${h1}/${k1}`;
    const frac = x - a;
    if (frac < 1e-12) break;
    x = 1 / frac;
  }
  return null;
}
