/**
 * Parsing what a tutor types into the maths board.
 *
 * §5.7.7: *"Graphing and geometry via **JSXGraph** (dual LGPL/MIT — explicitly
 * fine commercially). **GeoGebra is not an option without a negotiated paid
 * licence**… Desmos' embed terms are **unverified** — do not assume them."*
 * Installed and confirmed: `jsxgraph@1.14.3`, licensed `MIT OR
 * LGPL-3.0-or-later`.
 *
 * ## Why this file does not evaluate anything
 *
 * JSXGraph takes a JavaScript function for a plot. The obvious implementation
 * is `new Function("x", "return " + input)`, and that is the mistake: the
 * input arrives over a data channel from another person's browser, so it would
 * be arbitrary code execution in the other participant's session, inside a
 * lesson with a child in it.
 *
 * So the expression is parsed into a small tree here, and evaluated by walking
 * that tree. Nothing is compiled and nothing reaches `eval`. The grammar is
 * deliberately only as large as IB maths needs — if something is not in
 * `FUNCTIONS` below, it does not run.
 */

export type Node =
  | { type: "num"; value: number }
  | { type: "var" }
  | { type: "op"; op: "+" | "-" | "*" | "/" | "^"; left: Node; right: Node }
  | { type: "neg"; arg: Node }
  | { type: "call"; name: FunctionName; arg: Node };

/**
 * Every function a student may call.
 *
 * An allow-list, not a lookup into `Math`: `Math` carries `random` (which
 * makes a plot that differs between the two people looking at it) and, on some
 * runtimes, properties that are not functions at all.
 */
const FUNCTIONS = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  ln: Math.log,
  log: Math.log10,
  sqrt: Math.sqrt,
  abs: Math.abs,
  exp: Math.exp,
  floor: Math.floor,
  ceil: Math.ceil,
} as const;

export type FunctionName = keyof typeof FUNCTIONS;

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export class MathsSyntaxError extends Error {}

/**
 * Turn `2x^2 - sin(x)/3` into a tree.
 *
 * Throws `MathsSyntaxError` with a sentence a 16-year-old can act on. A parser
 * that fails with "unexpected token" teaches nobody anything.
 */
export function parse(input: string): Node {
  const text = input.trim();
  if (!text) throw new MathsSyntaxError("Type an expression, like x^2 - 3x + 2.");
  // A ceiling before anything else: the string arrives over the wire.
  if (text.length > 500) throw new MathsSyntaxError("That expression is too long to plot.");

  let i = 0;

  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  };

  const peek = () => {
    ws();
    return text[i];
  };

  /** expression := term (('+' | '-') term)* */
  const expression = (): Node => {
    let left = term();
    for (;;) {
      const char = peek();
      if (char !== "+" && char !== "-") return left;
      i += 1;
      left = { type: "op", op: char, left, right: term() };
    }
  };

  /**
   * term := unary (('*' | '/' | implicit) unary)*
   *
   * Implicit multiplication is handled here because every student writes `2x`
   * and `3sin(x)`, and a parser that rejects them is a parser nobody uses.
   */
  const term = (): Node => {
    let left = unary();
    for (;;) {
      const char = peek();
      if (char === "*" || char === "/") {
        i += 1;
        left = { type: "op", op: char, left, right: unary() };
        continue;
      }
      // `2x`, `3(x+1)`, `2sin(x)` — a value immediately followed by another.
      if (char && /[0-9a-zA-Z(.]/.test(char)) {
        left = { type: "op", op: "*", left, right: unary() };
        continue;
      }
      return left;
    }
  };

  /**
   * unary := ('-' | '+') unary | power
   *
   * ## The sign binds LOOSER than the exponent
   *
   * This was `power := unary (...)`, so `unary` swallowed the minus and the
   * exponent was applied to it: `-2^2` parsed as `(-2)^2` and evaluated to
   * **+4**, and `-x^2` plotted an UPWARD parabola.
   *
   * Every maths teacher reads `-x²` as `-(x²)`. The sign is applied after the
   * power, exactly as `−x²` is written on a board, and a student who wants
   * `(-2)^2` writes the brackets — which still work, because `atom` handles
   * them. This is the same class of silent wrongness as left-associative `^`:
   * the plot is confident, smooth, and the wrong shape.
   */
  const unary = (): Node => {
    if (peek() === "-") {
      i += 1;
      return { type: "neg", arg: unary() };
    }
    if (peek() === "+") {
      i += 1;
      return unary();
    }
    return power();
  };

  /**
   * power := atom ('^' unary)?
   *
   * Right-associative, because `2^3^2` is 512 in every maths class and 64 in
   * a left-associative parser.
   *
   * The exponent is `unary`, not `power`, so a negative exponent — `2^-3`,
   * which is how every student writes a reciprocal — parses instead of
   * failing at the minus.
   */
  const power = (): Node => {
    const base = atom();
    if (peek() === "^") {
      i += 1;
      return { type: "op", op: "^", left: base, right: unary() };
    }
    return base;
  };

  const atom = (): Node => {
    ws();
    const char = text[i];

    if (char === "(") {
      i += 1;
      const inner = expression();
      if (peek() !== ")") throw new MathsSyntaxError("A bracket is not closed.");
      i += 1;
      return inner;
    }

    const number = /^[0-9]*\.?[0-9]+/.exec(text.slice(i));
    if (number) {
      i += number[0].length;
      return { type: "num", value: Number(number[0]) };
    }

    const word = /^[a-zA-Z]+/.exec(text.slice(i));
    if (word) {
      const name = word[0];
      i += name.length;

      if (Object.hasOwn(FUNCTIONS, name)) {
        if (peek() !== "(") {
          throw new MathsSyntaxError(`${name} needs brackets, like ${name}(x).`);
        }
        i += 1;
        const arg = expression();
        if (peek() !== ")") throw new MathsSyntaxError(`${name}( is not closed.`);
        i += 1;
        return { type: "call", name: name as FunctionName, arg };
      }

      if (Object.hasOwn(CONSTANTS, name.toLowerCase())) {
        return { type: "num", value: CONSTANTS[name.toLowerCase()]! };
      }

      if (name === "x") return { type: "var" };

      throw new MathsSyntaxError(
        `"${name}" is not something this board knows. Use x, a number, or one of: ${Object.keys(FUNCTIONS).join(", ")}.`,
      );
    }

    throw new MathsSyntaxError(
      char ? `"${char}" does not belong here.` : "The expression stops too early.",
    );
  };

  const tree = expression();
  ws();
  if (i < text.length) throw new MathsSyntaxError(`"${text.slice(i)}" is left over at the end.`);
  return tree;
}

/**
 * Evaluate the tree at one x.
 *
 * Returns `NaN` outside a function's domain rather than throwing — JSXGraph
 * draws a gap for NaN, which is the correct picture for `ln(x)` at x = -1.
 * Throwing would take the whole plot down because one sampled point was
 * outside the domain.
 */
export function evaluate(node: Node, x: number): number {
  switch (node.type) {
    case "num":
      return node.value;
    case "var":
      return x;
    case "neg":
      return -evaluate(node.arg, x);
    case "call":
      return FUNCTIONS[node.name](evaluate(node.arg, x));
    case "op": {
      const left = evaluate(node.left, x);
      const right = evaluate(node.right, x);
      switch (node.op) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return right === 0 ? Number.NaN : left / right;
        case "^":
          return left ** right;
      }
    }
  }
}

/**
 * A plain function for JSXGraph, built from the parsed tree.
 *
 * This is the whole reason the parser exists: JSXGraph wants `(x) => number`,
 * and the only safe way to produce one from text is to close over a tree
 * rather than compile the text.
 */
export function compile(input: string): (x: number) => number {
  const tree = parse(input);
  return (x: number) => evaluate(tree, x);
}

/* ---------------------------------------------------------- the shared graph */

/** Distinguishable in both themes, and from each other. One each, so also the most curves a graph holds. */
export const CURVE_COLOURS: readonly string[] = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"];

export type Curve = { id: string; expression: string; colour: string };

/**
 * Everything plotted, and how many changes it has seen. The whole list rather
 * than a diff: there are at most five, and a diff protocol for five items is
 * complexity with nothing to show. The count is what tells two people who were
 * apart for a minute whose list is the newer.
 */
export type Graph = { v: number; curves: Curve[] };

/**
 * Read a graph off the wire, or null.
 *
 * Anybody in the room may send one, and every field of it is put on the page.
 * An expression that was an object took the whole classroom down with it, and
 * a colour is a CSS value, which can fetch a URL.
 */
export function readGraph(raw: unknown): Graph | null {
  const { v, curves } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(v) || (v as number) < 1 || !Array.isArray(curves)) return null;
  const kept = new Map<string, Curve>();
  for (const item of curves.slice(0, CURVE_COLOURS.length) as unknown[]) {
    const { id, expression, colour } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 64) continue;
    if (typeof expression !== "string" || !expression || expression.length > 500) continue;
    if (typeof colour !== "string" || !CURVE_COLOURS.includes(colour)) continue;
    kept.set(id, { id, expression, colour });
  }
  return { v: v as number, curves: [...kept.values()] };
}

/** Is `theirs` the one to show? The newer, or of two made at the same moment the same one on both screens. */
export function replacesGraph(mine: Graph, theirs: Graph): boolean {
  if (theirs.v !== mine.v) return theirs.v > mine.v;
  return JSON.stringify(theirs.curves) > JSON.stringify(mine.curves);
}
