import { evaluate, parse, type Node } from "@/lib/studio/maths";

import { compareChem, prettyChem, type ChemMark } from "./chem";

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
const FN_ARG = String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:\^\d+)?(?:pi(?![a-zA-Z])|[a-zA-Z](?![a-zA-Z(]))?|(?:pi|[a-zA-Z])(?![a-zA-Z(])(?:\^\d+)?`;
const FN_NAMES = "asin|acos|atan|sinh|cosh|tanh|sqrt|sin|cos|tan|ln|log|exp|abs";
/** sec, cosec and cot are read in expressions only: in a numeric answer "5 secs" is a time. */
const RECIPROCAL_NAMES = "cosec|sec|csc|cot";
const FN_NO_BRACKETS = new RegExp(String.raw`(?<![a-zA-Z])(${FN_NAMES})\s*(${FN_ARG})`, "gi");
const FN_NO_BRACKETS_EXPR = new RegExp(String.raw`(?<![a-zA-Z])(${RECIPROCAL_NAMES}|${FN_NAMES})\s*(${FN_ARG})`, "gi");
const FN_ARG_AT_START = new RegExp(`^(?:${FN_ARG})`, "i");
/** "sin^2 x", "cos^4(2x)", "ln^2 x": a power written on the function name. */
const FN_POWER = /(?<![a-zA-Z])(sinh|cosh|tanh|sin|cos|tan|ln|log)\s*\^\s*(\(\s*\d+\s*\)|\d+)\s*/gi;
const FN_POWER_EXPR = new RegExp(`(?<![a-zA-Z])(${RECIPROCAL_NAMES}|sinh|cosh|tanh|sin|cos|tan|ln|log)\\s*\\^\\s*(\\(\\s*\\d+\\s*\\)|\\d+)\\s*`, "gi");
/** "sin^-1 x", "tan^(-1)(x)", "sin⁻¹x": the inverse function, as IB writes it, never 1/sin x. */
const FN_INVERSE = /(?<![a-zA-Z])(sin|cos|tan)\s*\^\s*(?:\(\s*-\s*1\s*\)|-\s*1)(?![\d.])/gi;
const SUPER_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** The index of the bracket that closes the one at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** "\frac{1}{4}", "e^{2x}", "\sqrt{x}", "\pi r": LaTeX as some students type it, braces as brackets. */
function fromLatex(text: string): string {
  if (!/[\\{}]/.test(text)) return text;
  let out = text;
  for (let pass = 0; pass < 6; pass += 1) {
    const next = out.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "(($1)/($2))");
    if (next === out) break;
    out = next;
  }
  return out
    .replace(/\\(?:left|right)\b/g, "")
    .replace(/\\(?:cdot|times)\b/g, "*")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\\([a-zA-Z]+)/g, "$1")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")");
}

/** "|x|", "|2x - 1|", "ln|x|", "|x||y|": bars that open after an operator and close after a value. */
function modulus(text: string): string {
  if (!text.includes("|")) return text;
  let out = "";
  let depth = 0;
  for (const char of text) {
    if (char !== "|") {
      out += char;
      continue;
    }
    if (depth > 0 && /[0-9a-zA-Zπ).!]$/.test(out.trimEnd())) {
      out += "))";
      depth -= 1;
    } else {
      // Bracketed twice so "ln|x|" reads ln(abs(x)) and "2|x|" a product.
      out += "(abs(";
      depth += 1;
    }
  }
  return depth === 0 ? out : text;
}

/** "cos^4 x" -> "(cos(x))^4", "sin^2(2x)" -> "(sin(2x))^2". Left alone when no argument follows. */
function functionPowers(text: string, pattern: RegExp): string {
  let out = "";
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index < at) continue;
    const start = match.index + match[0].length;
    let arg: string | null = null;
    let end = start;
    if (text[start] === "(") {
      const close = closing(text, start);
      if (close > start) {
        arg = functionPowers(text.slice(start + 1, close), pattern);
        end = close + 1;
      }
    } else {
      const bare = FN_ARG_AT_START.exec(text.slice(start));
      if (bare) {
        arg = bare[0];
        end = start + bare[0].length;
      }
    }
    if (arg === null) continue;
    out += `${text.slice(at, match.index)}(${match[1].toLowerCase()}(${arg}))^${match[2].replace(/[\s()]/g, "")}`;
    at = end;
  }
  return out + text.slice(at);
}

/** "sec(2x)" -> "(1/cos(2x))": the parser knows cos, sin and tan only. */
const RECIPROCAL: Record<string, string> = { sec: "cos", cosec: "sin", csc: "sin", cot: "tan" };
function reciprocals(input: string): string {
  let text = input;
  for (let guard = 0; guard < 20; guard += 1) {
    const match = /(?<![a-zA-Z])(cosec|sec|csc|cot)\s*\(/i.exec(text);
    if (!match) break;
    const open = match.index + match[0].length - 1;
    const close = closing(text, open);
    if (close < 0) break;
    text = `${text.slice(0, match.index)}(1/${RECIPROCAL[match[1].toLowerCase()]}(${text.slice(open + 1, close)}))${text.slice(close + 1)}`;
  }
  return text;
}

/**
 * Names an expression may use, longest first, for splitting a run of letters.
 * The inverse hyperbolics are not known: a run holding one is left whole, so
 * it fails to read rather than being read as letters.
 */
const WORDS = ["cosec", "asin", "acos", "atan", "sinh", "cosh", "tanh", "sqrt", "sin", "cos", "tan", "sec", "csc", "cot", "exp", "abs", "log", "ln", "pi", "e"];
const UNREAD = /asinh|acosh|atanh/;

/**
 * "xsinx" -> "x sin x", "3xcos(2x)" -> "3x cos(2x)", "xln x" -> "x ln x",
 * "2xe^(2x)" -> "2x e^(2x)", "2pir" -> "2pi r". Only a run that holds a
 * function name, or one letter beside e, is split; any other word is left to
 * fail. For expressions only: in a numeric answer "kilogram" is a unit, not
 * k·i·log(r)…
 */
function splitWords(text: string): string {
  return text.replace(/[a-zA-Z]{2,}/g, (run) => {
    const low = run.toLowerCase();
    if (WORDS.includes(low) || UNREAD.test(low)) return run;
    const tokens: string[] = [];
    for (let i = 0; i < low.length; ) {
      const token = WORDS.find((name) => low.startsWith(name, i)) ?? low[i];
      tokens.push(token);
      i += token.length;
    }
    if (!tokens.some((t) => t.length > 1) && !/^[a-df-z]?e[a-df-z]?$/.test(low)) return run;
    return tokens.join(" ");
  });
}

export function normaliseMaths(input: string, options: { words?: boolean } = {}): string {
  let text = fromLatex(input)
    .replace(/[−‒–—]/g, "-")
    .replace(/[×·⋅]/g, "*")
    .replace(/÷/g, "/")
    .replace(/\*\*/g, "^")
    // "x²", "cos²x", "x⁻¹": superscripts as powers.
    .replace(/([⁻⁺]?)([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_m, sign: string, digits: string) => {
      const n = [...digits].map((c) => SUPER_DIGITS.indexOf(c)).join("");
      return sign === "⁻" ? `^(-${n})` : `^${n}`;
    })
    // "arctan x" is atan(x).
    .replace(/arc(sin|cos|tan)(?!h)/gi, "a$1");
  if (options.words) text = splitWords(text);
  text = functionPowers(modulus(text.replace(FN_INVERSE, "a$1")), options.words ? FN_POWER_EXPR : FN_POWER);
  const out = text
    // Bracketed so a letter after it stays a product: "πr²" is pi times r², not "pir".
    .replace(/π/g, "(pi)")
    // A space before every root keeps "n√13" a product, not the word "nsqrt".
    .replace(/√\s*\(/g, " sqrt(")
    .replace(/√\s*([0-9.]+)/g, " sqrt($1)")
    // "√k": a root of one letter.
    .replace(/√\s*([a-zA-Z])(?![a-zA-Z])/g, " sqrt($1)")
    // "sqrt3", "105sqrt3" (no word boundary after a digit)
    .replace(/sqrt\s*([0-9.]+)/gi, "sqrt($1)")
    // Typed in letters: "nsqrt(13)", "2sqrt(x)".
    .replace(/([a-zA-Z0-9)])sqrt\(/g, "$1 sqrt(")
    // A function written without brackets, as IB prints it: "ln2", "1 + ln 2",
    // "sin x", "2sinx", "ln x^2", "sin 2x". The argument is one number or one
    // letter (with its power or a following letter), so "ln2 + 1" is ln(2) + 1.
    .replace(options.words ? FN_NO_BRACKETS_EXPR : FN_NO_BRACKETS, (_m, name: string, arg: string) => `${name.toLowerCase()}(${arg})`)
    .replace(/\s+/g, " ")
    .trim();
  return options.words ? reciprocals(out) : out;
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
  return text.replace(/\s*[a-zµμω°]+\^?\d?(?:\s*\/\s*[a-zµμω°]+\^?\d?)?\s*$/i, (unit) =>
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
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";

export function parseNumbers(raw: string): number[] | null {
  // "3.2 × 10⁻³": a superscript power of ten, as the science keys or a phone keyboard type it.
  const spaced = raw
    // "22\,200": a LaTeX thin space between groups of three.
    .replace(/(\d)\\,(?=\d{3}(?!\d))/g, "$1")
    // "250 000", "1 250 000": spaces (or thin spaces) between groups of three are thousands, not two numbers.
    .replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))/g, "$1")
    .replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))/g, "$1")
    // "×1500", "x 400": a magnification written with its times sign.
    .replace(/^\s*[×x]\s*(?=\d)/i, "");
  const powers = spaced.replace(/10\s*([⁻⁺]?)([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_m, sign: string, digits: string) => `10^(${sign === "⁻" ? "-" : ""}${[...digits].map((c) => SUPER.indexOf(c)).join("")})`);
  let text = normaliseMaths(powers).toLowerCase();
  text = text
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    // Standard form as typed: "7.5e7", "7.5 x 10^7" (the parser would read e and x as letters).
    .replace(/(\d)e([+-]?\d+)/g, "$1*10^($2)")
    .replace(/(\d)\s*x\s*10\s*\^/g, "$1*10^");
  // "(2, 3)" is a pair; "(pi), -(pi)" (from "π, -π") is two values whose first bracket closes early.
  const whole = text.trim();
  if (whole.startsWith("(") && closing(whole, 0) === whole.length - 1 && whole.includes(",")) text = whole.slice(1, -1);

  const pieces = text
    .split(/\s*(?:,|;|\bor\b|\band\b|&|\n)\s*/)
    .map((piece) => piece.trim())
    .filter(Boolean)
    .flatMap(plusMinus);
  if (pieces.length === 0 || pieces.length > 12) return null;

  const out: number[] = [];
  for (const raw of pieces) {
    const piece = raw
      // "x = 5", "μ = 30.7", "sigma = 2", "x_1 = 3", "t ≈ 30.7": the name in front only labels the value.
      // So does a function of a name: "tan θ = 4/3", "sin(x) = 0.6", "ln k = 2.3" (never of a number: "sin 30 = 0.5").
      .replace(/^(?:(?:(?:sin|cos|tan|sec|csc|cosec|cot|ln|log)\s*\(?\s*)?(?:[a-z\u03b1-\u03c9\u00b5]|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|sigma|rho|tau|phi|omega)(?:_[({]?[a-z0-9]+[)}]?)?\s*\)?\s*(?:=|≈|~=)\s*)+/, "")
      // "day 21", "year 2008": a time word before the number names it, it is not part of it.
      .replace(/^(?:day|week|month|year|hour|minute|generation)s?\s+(?=[-+]?\.?\d)/i, "")
      .replace(/\s*\bper\s?cent\b/gi, "")
      // "A$ 1200", "NZ$1200": the country letters go with the dollar sign.
      .replace(/\b(?:a|c|nz|s|hk|us)\$/g, "")
      // A currency code before or after the amount only names the money: "CHF 1200", "1200 SGD".
      .replace(/[%°$£€₹¥]|(?<![a-z])(?:aed|usd|inr|sar|gbp|eur|rs|aud|cad|chf|nzd|sgd|jpy|nok|sek|dkk|zar|cop|czk|myr|mxn|kes|pln|krw|thb|hkd)(?![a-z])/g, "")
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
  // Past 10^10 a whole number is a size, not a count anyone types in full: 3 s.f. as for any other value.
  if (expected === 0 || (Number.isInteger(expected) && Math.abs(expected) < 1e10)) return Math.max(1e-9, Math.abs(expected) * 1e-12);
  // A hair over half a unit: 17.25 to 3 s.f. is 17.3, exactly 0.05 away, and
  // floating point must not turn that into a wrong answer.
  return 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(expected))) - 2) * (1 + 1e-9);
}

/** Unit words as students type them, to symbols. Read word by word, so "metres per second" is m/s. */
const UNIT_WORDS: Record<string, string> = { degrees: "°", degree: "°", deg: "°", seconds: "s", second: "s", sec: "s", secs: "s", metres: "m", meters: "m", metre: "m", meter: "m", "m/s/s": "m/s2",
  years: "year", yrs: "year", yr: "year", y: "year", hours: "h", hour: "h", hrs: "h", hr: "h", minutes: "min", mins: "min", minute: "min",
  days: "day", d: "day", weeks: "week", wk: "week", wks: "week", months: "month", mo: "month", people: "person", cents: "cent",
  l: "L", litre: "L", litres: "L", liter: "L", liters: "L", ml: "mL", millilitre: "mL", millilitres: "mL", milliliter: "mL", milliliters: "mL",
  grams: "g", gram: "g", kilograms: "kg", kilogram: "kg", milligrams: "mg", milligram: "mg", tonnes: "t", tonne: "t",
  kilometres: "km", kilometers: "km", centimetres: "cm", centimeters: "cm",
  millimetres: "mm", millimeters: "mm", micrometres: "µm", micrometers: "µm", microns: "µm", micron: "µm", micrograms: "µg", microgram: "µg",
  nanometres: "nm", nanometers: "nm", hectares: "ha", hectare: "ha",
  percent: "%", pct: "%", ohms: "Ω", ohm: "Ω", hertz: "Hz", newtons: "N", newton: "N", joules: "J", joule: "J", kilojoules: "kJ", kilojoule: "kJ",
  watts: "W", watt: "W", kilowatts: "kW", kilowatt: "kW", megawatts: "MW", megawatt: "MW", volts: "V", volt: "V", amps: "A", amp: "A", amperes: "A", ampere: "A",
  celsius: "C", centigrade: "C", fahrenheit: "F", coulomb: "C", coulombs: "C", euros: "€", euro: "€", eur: "€", dollars: "$", dollar: "$", usd: "$", gbp: "£",
  knots: "kn", knot: "kn", kph: "km/h", kmh: "km/h", bps: "bits/s" };
/** Units that are the same quantity under another name: 1 mL is 1 cm³, 1 W is 1 J/s, a temperature change in ° is in °C. */
const SAME_UNIT: Record<string, string> = { cm3: "mL", dm3: "L", "J/s": "W", "°C": "°" };

function unitWord(word: string): string {
  const low = word.toLowerCase();
  return UNIT_WORDS[low] ?? (low.length > 3 && UNIT_WORDS[low.replace(/s$/, "")] ? UNIT_WORDS[low.replace(/s$/, "")] : word);
}

/** A unit as compared: no spaces, powers as plain digits ("m/s²", "m/s^2" -> "m/s2"), common words to symbols. */
function unitKey(unit: string): string {
  const words = UNIT_WORDS;
  const plain = unit
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/g, (c) => "0123456789-"["⁰¹²³⁴⁵⁶⁷⁸⁹⁻".indexOf(c)])
    // Phrases first: "per cent" is %, not "/cent"; "square metres" is m²; "ms^-1" alone is m/s.
    .replace(/\bper\s?cent\b/gi, "%")
    .replace(/\b(?:square|sq\.?)\s+([a-z]+)/gi, "$1^2")
    .replace(/\bcubic\s+([a-z]+)/gi, "$1^3")
    .replace(/\bbase\s?pairs?\b/gi, "bp")
    .replace(/^\s*ms\s*\^?\(?-1\)?\s*$/, "m/s")
    // "cells per cm²" is "cells/cm²"; "um" and "ug" are µm and µg typed without the µ key.
    .replace(/\s*\bper\b\s*/gi, "/")
    // Each word of a compound unit: "litres/minute" is L/min, "degrees C" is °C.
    .replace(/[A-Za-z]+/g, (w) => (/^(?:pi|e)$/.test(w) ? w : unitWord(w)))
    .replace(/(^|\/)u(?=(?:m|g|l|L|mol|s)(?:$|[\/\d^]))/g, "$1µ")
    .replace(/\^\(?(-?\d)\)?/g, "$1")
    // "m s-2" is "m/s2" and "mol dm-3" is "mol/dm3": a negative power after a space divides.
    .replace(/[\s·]+([a-zA-Zµμ]+)-(\d)/g, (_, u: string, n: string) => "/" + u + (n === "1" ? "" : n))
    .replace(/^([a-zA-Zµμ]+)-(\d)$/, (_, u: string, n: string) => "/" + u + (n === "1" ? "" : n))
    .replace(/[\s·]/g, "")
    .replace(/μ/g, "µ");
  const low = plain.toLowerCase();
  const key = words[low] ?? (low.length > 3 && words[low.replace(/s$/, "")] ? words[low.replace(/s$/, "")] : plain);
  return SAME_UNIT[key] ?? key.split("/").map((piece) => SAME_UNIT[piece] ?? piece).join("/");
}

/** "cells/cm2" and "/cm2" are the same rate: the counted thing (cells, bacteria) may be left out. */
function countless(key: string): string {
  const noun = /^([a-z]{3,})\//i.exec(key)?.[1];
  return noun && !/^(?:mol|min|day|year|week|month|cent|person)$/i.test(noun) ? key.slice(noun.length) : key;
}

/** The unit typed after the last figure of an answer, if any: "5 m/s" -> "m/s", and the answer before it. */
function typedUnit(typed: string): { unit: string; body: string } {
  // "4pi m": pi typed in letters is part of the value, as π is.
  const given = typed.replace(/(?<![a-zA-Z])pi(?![a-zA-Z])/gi, "π");
  // "24/pi", "2e", "3pi": a value in exact form has no unit, even though it ends in letters.
  if (valueOf(normaliseMaths(given)) !== null) return { unit: "", body: given };
  // "3 cm^2", "3 cm2", "9.8 m s^-2": a power written straight after a unit belongs to the unit, so it
  // is kept out of the number. "6e2", "3E-5", "sqrt3" and "3x2" stay as they are.
  const raised = given.replace(/(^|[\s\d)/·])([a-zA-Zµμ]+)(?:\^\(?(-?\d)\)?|(-?\d))(?![\d.])/g,
    (whole, before: string, word: string, power?: string, bare?: string) =>
      /^(?:e|x|sqrt|cbrt|root|log|ln|sin|cos|tan|pi)$/i.test(word) || !before ? whole : before + word + superscript(power ?? bare ?? ""));
  // "2.25 × 10⁶ cells per cm²": the number ends at the power of ten, not at the ² of the unit.
  const probe = raised.replace(/10\s*[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, "10^(0)");
  const tail = probe.replace(/^[\s\S]*[0-9)π]/, "").trim();
  if (!tail || !/^[a-zA-Zµμ°Ω%/][\w/^()⁰¹²³⁴⁵⁶⁷⁸⁹⁻·\s°Ωµμ%-]*$/.test(tail)) return { unit: "", body: given };
  const trimmed = raised.trimEnd();
  return { unit: tail, body: trimmed.slice(0, trimmed.length - tail.length) };
}

const SUPERSCRIPT: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
function superscript(power: string): string {
  return [...power].map((c) => SUPERSCRIPT[c] ?? c).join("");
}

// One way only: a temperature typed "37.5 C" is °C when °C is asked for, but a charge asked for in C
// (coulombs) is never satisfied by °C. Likewise "pounds" is lb for a mass, and £ for money in pounds.
const ALSO_TYPED: Record<string, string[]> = { "°": ["C"], "°F": ["F"], lb: ["pounds", "pound", "lbs"], pounds: ["£"] };
function unitAsked(typed: string, unit: string): boolean {
  const t = unitKey(typed);
  const u = unitKey(unit);
  return t === u || countless(t) === countless(u) || (ALSO_TYPED[u] ?? []).includes(t);
}

/**
 * "74.5%" for a probability of 0.745: the same number, so it is read as one. Only where every answer is
 * between 0 and 1 and the part does not itself ask for a percentage (there 0.5 can mean 0.5%).
 */
function percentAsDecimal(part: Part, given: string): string {
  const answers = part.answer ?? [];
  if (!given.includes("%") || answers.length === 0 || !answers.every((a) => a > 0 && a < 1) || /%|per\s?cent/i.test(part.text ?? "")) return given;
  return given.replace(/(\d+(?:\.\d+)?|\.\d+)\s*%/g, "($1/100)");
}

/**
 * Several answers asked for in order, one of them left out: "?, 8, 3" or "-, 8, 3" keeps the marks for
 * the ones given (a skipped one is NaN, which matches nothing). A pair typed as a point, "(-4, 8), 3",
 * is read without its brackets. Null when neither applies, so the plain reader decides.
 */
function orderedBlanks(body: string): number[] | null {
  const open = body.replace(/\(([^()]*[,;][^()]*)\)/g, "$1");
  const pieces = open.split(/[,;]/).map((p) => p.trim());
  const skipped = (p: string) => /^[?_\-–—−]+$/.test(p);
  if (pieces.length < 2 || (open === body && !pieces.some(skipped)) || pieces.every(skipped)) return null;
  const out: number[] = [];
  for (const piece of pieces) {
    const read = skipped(piece) ? [Number.NaN] : parseNumbers(piece);
    if (read?.length !== 1) return null;
    out.push(read[0]);
  }
  return out;
}

export const ROUNDED_NOTE = "This question asks for an exact value, so a rounded decimal loses a mark. Give a root, a fraction, or a form with π, e or ln.";

/** "Find the exact value", "giving exact answers": a verb that asks, then "exact" in the same sentence. */
const EXACT_ASKED = /\b(?:find|state|calculate|write|determine|give|giving|evaluate|solve|obtain|deduce|work\s+out|express|leave|leaving|compute|hence|what\s+is)\b(?:[^.?!]|\.(?=\d))*?\bexact\b/i;
/** "Give your answers exactly", "leave it exactly". "Find exactly two values" is a count, not this. */
const EXACTLY_GIVEN = /\b(?:give|giving|write|leave|leaving|find|state)\b[^.?!]{0,60}\b(?:answers?|values?|coordinates?|solutions?|it|them|each)\s+exactly\b(?!\s+(?:\$?\d|one|two|three|four|once|twice|when|where|half|the|as)\b)/i;
/** The exact value as something to compare with: "within 0.5% of the exact value", "the error from the exact area". */
const EXACT_COMPARED = /\b(?:of|with|than|from|against|to|between)\s+(?:the|its|this|that|your|their)\s+exact\b|\b(?:error|difference)\b[^.?!]*\bexact\b/i;
/** A rounded answer is allowed: "exactly or to 3 significant figures", "to the nearest euro". */
const MAY_ROUND = /significant\s+fig|decimal|\bs\.?\s?f\b|\bd\.?p\b|\bto\s+the\s+nearest\b(?!\s+point)|\bround(?:ed|ing)?\b|\bcorrect\s+to\b|\bapproximat|\bestimat/i;

/** "Exact" said of everything asked for: "the exact coordinates", "exact values", "in exact form". */
const EXACT_ALL = /\bexact\s+(?:[\w$\\{}()-]+\s+){0,3}?(?:values|coordinates|solutions|roots|zeros|answers|times|lengths|heights|distances|areas|volumes|proportions|probabilities|fractions|surds|multiples|numbers|intercepts|\$?[xy]\$?-(?:coordinates|intercepts|values)|form)\b/i;
/** One of the values asked for beside the exact one comes from a calculator or a comparison. */
const EXACT_BESIDE = /percentage|\btechnology\b|\bGDC\b|calculator|\btrapezoid/i;

/**
 * Does this part ask for an exact value, and nothing rounded beside it? "Exactly two solutions" does not.
 * With several answers, "exact" must be said of all of them: in "the exact volume, and the percentage
 * error" the second may be rounded, so such a part is left alone.
 */
export function asksExact(text: string | undefined, answers = 1): boolean {
  const plain = text ?? "";
  if (MAY_ROUND.test(plain) || EXACT_COMPARED.test(plain)) return false;
  if (EXACTLY_GIVEN.test(plain)) return true;
  if (!EXACT_ASKED.test(plain)) return false;
  if (answers < 2) return true;
  return !EXACT_BESIDE.test(plain) && (EXACT_ALL.test(plain) || (plain.replace(/\b(?:Enter|Type)\b[^.]*/g, "").match(/\bexact\b/gi) ?? []).length >= answers);
}

/** Exact as written: a root, π, e, a logarithm, a trig value, a power or a fraction. "3.2 × 10^5" is a plain number. */
const EXACT_AS_WRITTEN = /[√∛πℯ/÷^½⅓⅔¼¾⅕⅙⅛⅜⅝⅞]|\\d?frac|(?<![a-z])(?:pi|sqrt\w*|cbrt\w*|root|ln|log\w*|exp|a?(?:rc)?(?:sin|cos|tan)\w*|sec|csc|cosec|cot|e)(?![a-z])/i;

/**
 * Was a matching value typed as a rounded number ("1.41" for √2)? A decimal that is the whole value
 * (0.0625 for 1/16) is exact. Each value is judged on what was typed for it.
 */
function typedRounded(body: string, values: number[], expected: number[], close: (value: number, target: number) => boolean): boolean {
  const plain = body.replace(/[×x*]\s*10\s*(?:\^\s*\(?\s*[-+]?\d+\s*\)?|[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gi, "").replace(/(\d)e[-+]?\d+/gi, "$1");
  const typed = plain.split(/\s*(?:,(?!\d{3}(?!\d))|;|\band\b|\bor\b|&|\n)\s*/).filter((p) => p.trim());
  const oneEach = typed.length === values.length;
  const same = (value: number, target: number) => Math.abs(value - target) <= Math.max(1e-12, Math.abs(target) * 1e-12);
  return values.some(
    (value, i) =>
      !EXACT_AS_WRITTEN.test(oneEach ? typed[i] : plain) &&
      expected.some((target) => close(value, target)) &&
      !expected.some((target) => same(value, target)),
  );
}

export function markNum(part: Part, given: string): { got: number; correct: boolean; note: string | null } {
  const expected = part.answer ?? [];
  // A unit typed with the answer must be the one asked for: 5 km/h is not 5 m/s.
  const { unit: typed, body } = part.unit ? typedUnit(given) : { unit: "", body: percentAsDecimal(part, given) };
  let unitNote: string | null = null;
  if (typed && part.unit && !unitAsked(typed, part.unit)) {
    if (unitKey(typed).toLowerCase() !== unitKey(part.unit).toLowerCase()) {
      return { got: 0, correct: false, note: `The answer is asked for in ${part.unit}, and you wrote ${typed}.` };
    }
    unitNote = `Write the unit as ${part.unit}: capitals matter in units.`;
  }
  // The right unit, typed: the number is read without it ("3600 cells per mm³").
  let values = (part.ordered && expected.length > 1 ? orderedBlanks(body) : null) ?? parseNumbers(body);
  // "3.2 kg m/s, 4.1 kg m/s": with several values the unit may follow each one, and a compound unit
  // between two numbers is not one the plain reader can strip. Read each value with its own unit.
  if (!values && part.unit && expected.length > 1) {
    const pieces = given.split(/\s*(?:,|;|\band\b|&)\s*/).filter((p) => p.trim());
    const read = pieces.map((p) => typedUnit(p));
    const same = (u: string) => !u || unitAsked(u, part.unit!);
    if (pieces.length > 1 && read.every((r) => same(r.unit))) values = parseNumbers(read.map((r) => r.body).join(", "));
  }
  // "93,144" for two answers is two numbers, not ninety-three thousand: a comma before three
  // digits reads as a thousands separator only when one number is asked for.
  if (values && values.length < expected.length && /\d,\d{3}(?!\d)/.test(body)) {
    values = parseNumbers(body.replace(/(\d),(?=\d{3}(?!\d))/g, "$1, ")) ?? values;
  }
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
  // "Find the exact value": as in the exam, the right number given rounded loses the last mark, once per part.
  if (matched > 0 && part.tolerance === undefined && asksExact(part.text, expected.length) && typedRounded(body, values, expected, close)) {
    return { got: Math.max(0, got - 1), correct: false, note: ROUNDED_NOTE };
  }
  const note =
    correct || matched === 0
      ? correct
        ? unitNote
        : null
      : extras > 0
        ? "That answer has a value that does not fit. Each extra value costs a mark."
        : `${matched} of ${expected.length} values found.`;
  return { got, correct, note };
}

export function markMcq(part: Part, given: string): { got: number; correct: boolean; note: null } {
  const correct = given.trim() !== "" && Number(given) === part.correct;
  return { got: correct ? part.marks : 0, correct, note: null };
}

/**
 * Any lone letter but e is the variable: a student solving for t types t.
 * `only`: that letter alone is the variable, and every other letter is held at
 * a value of its own, so "2x - k/x^2" is not met by "2k - x/k^2".
 */
export function asExpression(input: string, only?: string): string {
  return normaliseMaths(input, { words: true })
    .toLowerCase()
    // "y =", "f(x) =", "f'(x) =", "dy/dx =", "u_n =", "S_{n} =", "f^-1(x) =": the left-hand side is not the answer.
    .replace(/^\s*(?:[a-z]\s*(?:\^\s*\(?\s*-\s*1\s*\)?|-\s*1|\s+inverse)\s*(?:\(\s*[a-z]\s*\))?|[a-z]'*\s*\(\s*[a-z]\s*\)|d[a-z]\s*\/\s*d[a-z]|[a-z]_\(?[a-z0-9]+\)?|[a-z])\s*=\s*/, "")
    // A lone letter, even before a bracket ("n(n+3)"); function names are longer than one letter.
    .replace(/(?<![a-z])[a-df-z](?![a-z])/g, (letter) =>
      only === undefined || letter === only ? "x" : `(${(0.31 + 0.0173 * (letter.charCodeAt(0) - 96)).toFixed(4)})`,
    );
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

/** Sample points: both signs, with enough for x > 0 only (ln x) and for |x| ≤ 1/2 only (arcsin 2x). */
const SAMPLES = [-3.6, -2.7, -1.3, -0.9, -0.7, -0.4, -0.15, 0.15, 0.3, 0.45, 0.6, 0.8, 1.2, 1.7, 2.3, 2.9, 3.5, 4.1, 5.3];

/** "+ C", "+ c", "+ k", "+ const": a constant of integration typed at the end of an answer. */
const CONSTANT_TERM = /\s*\+\s*(?:c|k|const(?:ant)?)\s*$/i;

/** An answer without its trailing constant of integration, and whether it had one. */
export function withoutConstant(text: string): { body: string; constant: boolean } {
  const body = text.replace(CONSTANT_TERM, "");
  return body !== text && body.trim() ? { body, constant: true } : { body: text, constant: false };
}

function hasCall(node: Node, name: string): boolean {
  switch (node.type) {
    case "call":
      return node.name === name || hasCall(node.arg, name);
    case "neg":
      return hasCall(node.arg, name);
    case "op":
      return hasCall(node.left, name) || hasCall(node.right, name);
    default:
      return false;
  }
}

/**
 * Do two expressions agree at the sample points? Compared only where both are
 * defined ("2 ln x" and "ln(x^2)" agree for x > 0), at four points or more and
 * at half the points where the key is defined. A key with a modulus is not met
 * by an answer that drops it and so loses half its domain ("ln x" for "ln|x|").
 * `upToConstant`: an antiderivative, right when the difference is the same everywhere.
 */
function agree(student: Node, expected: Node, upToConstant: boolean): { ok: boolean; note: string | null } {
  const no = { ok: false, note: null };
  let compared = 0;
  let keyDefined = 0;
  let studentShort = false;
  let offset: number | null = null;
  for (const x of SAMPLES) {
    const a = evaluate(student, x);
    const b = evaluate(expected, x);
    if (Number.isFinite(b)) keyDefined += 1;
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      if (Number.isFinite(b)) studentShort = true;
      continue;
    }
    if (upToConstant) {
      offset ??= a - b;
      if (Math.abs(a - b - offset) > 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))) return no;
    } else if (Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(b))) {
      return no;
    }
    compared += 1;
  }
  if (compared < 4 || compared * 2 < keyDefined) return no;
  if (studentShort && hasCall(expected, "abs") && !hasCall(student, "abs")) {
    return { ok: false, note: "Check the modulus: the answer needs |…| to hold for every x it is defined for." };
  }
  return { ok: true, note: null };
}

/**
 * A formula or equation. Full marks when right. A part worth 2 or more loses
 * one mark for wrong state symbols (when asked for), a whole multiple of the
 * coefficients, or the right formulae unbalanced.
 */
export function markChem(part: Part, given: string): { got: number; correct: boolean; note: string | null } {
  if (!given.trim()) return { got: 0, correct: false, note: null };
  const keys = Array.isArray(part.chem) ? part.chem : part.chem ? [part.chem] : [];
  const rank: Record<ChemMark["level"], number> = { full: 4, states: 3, multiple: 2, species: 1, none: 0 };
  let best: ChemMark = { level: "none", note: null };
  for (const key of keys) {
    const mark = compareChem(given, key, { states: part.states });
    if (rank[mark.level] > rank[best.level] || (rank[mark.level] === rank[best.level] && !best.note)) best = mark;
    if (mark.level === "full") break;
  }
  if (best.level === "full") return { got: part.marks, correct: true, note: null };
  if (best.level !== "none" && part.marks >= 2) return { got: part.marks - 1, correct: false, note: best.note };
  return { got: 0, correct: false, note: best.note };
}

/** True unless the key uses two or more letters and the answer, letter by letter, is a different expression. */
function lettersAgree(key: string, given: string, upToConstant: boolean): boolean {
  const lone = (text: string) =>
    new Set(normaliseMaths(text, { words: true }).toLowerCase().match(/(?<![a-z])[a-df-z](?![a-z])/g) ?? []);
  const letters = [...lone(key)];
  if (letters.length < 2) return true;
  return letters.every((letter) => {
    try {
      const expected = parse(asExpression(key, letter));
      // Too few defined points to judge by this letter alone: the check on all letters together stands.
      if (SAMPLES.filter((x) => Number.isFinite(evaluate(expected, x))).length < 4) return true;
      return agree(parse(asExpression(given, letter)), expected, upToConstant).ok;
    } catch {
      return false;
    }
  });
}

/**
 * An expression in x. With `constant` (an antiderivative), any answer that
 * differs from the key by a constant is right, and "+ C" is expected: left out,
 * a part worth 2 or more loses one mark, a 1-mark part keeps it with a note.
 * Without `constant`, a "+ C" on an otherwise right answer scores nothing and
 * says why: the question did not ask for an indefinite integral.
 */
export function markExpr(part: Part, given: string): { got: number; correct: boolean; note: string | null } {
  if (!given.trim() || !part.expr) return { got: 0, correct: false, note: null };
  // "x = -2y + 12" for y = -2x + 12: the answer's own variable on the left is a different relation, not a label.
  const letters = (text: string) => new Set(normaliseMaths(text, { words: true }).toLowerCase().match(/(?<![a-z])[a-df-z](?![a-z])/g) ?? []);
  const lhs = /^\s*([a-df-z])\s*=/.exec(normaliseMaths(given, { words: true }).toLowerCase())?.[1];
  if (lhs && letters(part.expr).has(lhs)) {
    return { got: 0, correct: false, note: `${lhs} is the variable in the answer, so it cannot be the left-hand side.` };
  }
  const typed = withoutConstant(given);
  const read = (text: string): Node | null => {
    try {
      return parse(asExpression(text));
    } catch {
      return null;
    }
  };
  const expected = read(part.constant ? withoutConstant(part.expr).body : part.expr);
  const student = read(part.constant && typed.constant ? typed.body : given);
  if (!student || !expected) {
    return { got: 0, correct: false, note: "We could not read that expression. Check the brackets." };
  }

  const match = agree(student, expected, part.constant === true);
  // A key in two or more letters ("2k cos 2t"): the student's letters must play the same parts.
  if (match.ok && !lettersAgree(part.constant ? withoutConstant(part.expr).body : part.expr, part.constant && typed.constant ? typed.body : given, part.constant === true)) {
    return { got: 0, correct: false, note: "Check the letters: each one must be where the question puts it." };
  }
  if (!match.ok) {
    if (!part.constant && typed.constant) {
      const bare = read(typed.body);
      if (bare && agree(bare, expected, false).ok) {
        return { got: 0, correct: false, note: "No constant of integration here: this answer has no + C." };
      }
    }
    return { got: 0, correct: false, note: match.note };
  }

  if (part.form === "factorised" && !isProduct(student)) {
    return { got: 0, correct: false, note: "Equivalent, but not written as a product of factors." };
  }
  if (part.form === "expanded" && hasBracketedSum(student)) {
    return { got: 0, correct: false, note: "Equivalent, but the brackets are not multiplied out." };
  }
  if (part.constant && !typed.constant) {
    const note = "Add the constant of integration: + C.";
    return part.marks >= 2 ? { got: part.marks - 1, correct: false, note } : { got: part.marks, correct: true, note };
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
          : part.kind === "chem"
            ? markChem(part, given)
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
    const answers = part.answer ?? [];
    const shown = answers.map((v) => (short(v) ? String(Number(v.toFixed(4))) : `≈ ${Number(v.toPrecision(3))}`)).join(", ");
    // A rounded answer loses a mark here, so the answer line must not look like one that would be accepted.
    return shown.includes("≈") && part.tolerance === undefined && asksExact(part.text, answers.length) ? `${shown} (exact value in the solution)` : shown;
  }
  if (part.kind === "mcq") return part.options?.[part.correct ?? -1] ?? null;
  if (part.kind === "expr") {
    if (!part.expr) return null;
    return part.constant && !withoutConstant(part.expr).constant ? `${part.expr} + C` : part.expr;
  }
  if (part.kind === "chem") return prettyChem((Array.isArray(part.chem) ? part.chem[0] : part.chem) ?? "") || null;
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

/**
 * An MYP criterion level 0–8, estimated from the share of marks, with its IB achievement band
 * (0, 1–2, 3–4, 5–6, 7–8). The IB awards levels by best fit against the criterion descriptors,
 * so this is always shown as an estimate ("about 6 out of 8").
 */
export function levelFor(got: number, max: number): { level: number; band: "0" | "1–2" | "3–4" | "5–6" | "7–8" } | null {
  if (max <= 0) return null;
  const level = Math.max(0, Math.min(8, Math.round((got / max) * 8)));
  const band = level === 0 ? "0" : (["1–2", "3–4", "5–6", "7–8"] as const)[Math.ceil(level / 2) - 1];
  return { level, band };
}

/** The IB's MYP grade boundaries: the four criterion levels added up (0–32) give a grade 1–7. */
const MYP_GRADE_FROM: readonly [number, number][] = [
  [28, 7],
  [24, 6],
  [19, 5],
  [15, 4],
  [10, 3],
  [6, 2],
];
export function mypGradeOf(total: number): number {
  return MYP_GRADE_FROM.find(([from]) => total >= from)?.[1] ?? 1;
}

/** Marks of work a criterion needs before the estimated grade counts it: a few questions, not one lucky part. */
export const GRADE_EVIDENCE_MARKS = 10;

/**
 * The estimated MYP grade from the four criteria A–D, or null until every one of them has
 * GRADE_EVIDENCE_MARKS marks of work behind it.
 */
export function estimatedMypGrade(criteria: readonly { key: string; got: number; max: number }[]): { grade: number; total: number; levels: Record<string, number> } | null {
  const levels: Record<string, number> = {};
  for (const key of ["A", "B", "C", "D"]) {
    const row = criteria.find((c) => c.key === key);
    if (!row || row.max < GRADE_EVIDENCE_MARKS) return null;
    levels[key] = levelFor(row.got, row.max)?.level ?? 0;
  }
  const total = Object.values(levels).reduce((a, b) => a + b, 0);
  return { grade: mypGradeOf(total), total, levels };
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
