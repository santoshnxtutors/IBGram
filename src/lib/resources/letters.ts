import { normaliseMaths } from "./marking";

/** The words the maths parser knows, longest first, so "asin" is not read as a, s, i, n. */
const WORDS = ["floor", "sinh", "cosh", "tanh", "asin", "acos", "atan", "sqrt", "ceil", "sin", "cos", "tan", "log", "abs", "exp", "ln", "pi"];

/** "2xy + ksinx" → "2x*y + k*sin(x)": every letter its own quantity, every known word kept whole. */
export function spell(input: string): string {
  return normaliseMaths(input).replace(/[a-zA-Z]+/g, (run) => {
    let out = "";
    let call = false;
    for (let i = 0; i < run.length; ) {
      const word = WORDS.find((w) => run.toLowerCase().startsWith(w, i));
      const piece = word ?? run[i];
      const fn = !!word && word !== "pi";
      if (call) out += fn ? `(${piece}` : `(${piece})`;
      else out += (out ? "*" : "") + piece;
      call = fn;
      i += piece.length;
    }
    return out;
  });
}

/** The letters a student may slide: everything that is not a variable of the picture, e or a known word. */
export function slidable(spelled: string, variables: string): string[] {
  const found = (spelled.match(/[a-zA-Z]+/g) ?? []).filter((w) => w.length === 1 && w !== "e" && !variables.includes(w));
  return [...new Set(found)].sort();
}
