/**
 * Chemical formulae and equations, read and compared the way a chemistry
 * teacher marks them.
 *
 * - Element symbols are case-sensitive: CO is carbon monoxide, Co is cobalt.
 * - A formula is its atoms and charge: H2O and OH2 are the same substance;
 *   brackets and hydrates count (Ca(OH)2, CuSO4·5H2O).
 * - Students type plainly or with the keys: H2O or H₂O, -> or → or =,
 *   <=> or ⇌, Fe3+ or Fe^3+ or Fe³⁺, (aq) and the other state symbols.
 * - "NH4+" could be NH₄⁺ or NH with charge 4+; a trailing number before a
 *   sign is read both ways and whichever matches the expected answer counts.
 * - An equation matches when the same species sit on the same sides with the
 *   same coefficients, in any order.
 */

const ELEMENTS = new Set(
  (
    "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe " +
    "Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr " +
    "Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og"
  ).split(" "),
);

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹";
export type Arrow = "->" | "<=>";
type Counts = Map<string, number>;
/** One way of reading a species: its atoms and charge, as a comparable key. */
type Reading = { key: string; atoms: Counts; charge: number };
/** `shape`: the formula as written with the numbers taken out ("Ca(OH)2" -> "Ca(OH)"), so SK2 is not K2S. */
export type Species = { coefficient: number; readings: Reading[]; state: string | null; text: string; shape: string };

function shapeOf(formula: string): string {
  return formula.replace(/\^?\d*[+-]$/, "").replace(/\d+/g, "").replace(/·/g, ".");
}
export type Equation = { left: Species[]; right: Species[]; arrow: Arrow | null };

export class ChemError extends Error {}

/** Plain characters: subscripts to digits, superscript charges to ^n±, arrows to -> and <=>. */
export function normaliseChem(input: string): string {
  return input
    .replace(/[₀-₉]/g, (c) => String(SUB.indexOf(c)))
    .replace(/([⁰-⁹¹²³]*)([⁺⁻])/g, (_m, digits: string, sign: string) => `^${[...digits].map((c) => SUP.indexOf(c)).join("")}${sign === "⁺" ? "+" : "-"}`)
    .replace(/[−–—]/g, "-")
    // The two-way arrow first, held aside so its "=" is not read as a one-way arrow.
    .replace(/⇌|⇋|<->|<=>|⟷/g, "\u0001")
    .replace(/→|⟶|-->|->|=/g, " -> ")
    .replace(/\u0001/g, " <=> ")
    .replace(/[·•∙]|\*/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

function add(into: Counts, from: Counts, times = 1) {
  for (const [el, n] of from) into.set(el, (into.get(el) ?? 0) + n * times);
}

/** Atoms of a formula body (no charge, no state): brackets, hydrate dots, counts. */
function atomsOf(body: string): Counts {
  let i = 0;
  const readNumber = () => {
    const m = /^\d+/.exec(body.slice(i));
    if (!m) return 1;
    i += m[0].length;
    return Number(m[0]);
  };
  const group = (close: string | null): Counts => {
    const counts: Counts = new Map();
    while (i < body.length) {
      const c = body[i];
      if (c === close) {
        i += 1;
        return counts;
      }
      if (c === "(" || c === "[") {
        i += 1;
        const inner = group(c === "(" ? ")" : "]");
        add(counts, inner, readNumber());
        continue;
      }
      if (c === ".") {
        // Hydrate: "CuSO4.5H2O" — the rest, times its leading number.
        i += 1;
        const times = readNumber();
        add(counts, group(close), times);
        return counts;
      }
      const m = /^[A-Z][a-z]?/.exec(body.slice(i));
      if (!m) {
        if (/[a-z]/.test(c)) throw new ChemError("Use capital letters for element symbols, for example CO₂ not co2.");
        throw new ChemError(`We cannot read "${c}" in a formula.`);
      }
      // "Co" is cobalt; "CO" is C then O. Prefer the two-letter symbol only when it is an element.
      let symbol = m[0];
      if (symbol.length === 2 && !ELEMENTS.has(symbol)) symbol = symbol[0];
      if (!ELEMENTS.has(symbol)) throw new ChemError(`${symbol} is not an element symbol.`);
      i += symbol.length;
      counts.set(symbol, (counts.get(symbol) ?? 0) + readNumber());
    }
    if (close) throw new ChemError("A bracket is not closed.");
    return counts;
  };
  const counts = group(null);
  if (counts.size === 0) throw new ChemError("Write a formula.");
  return counts;
}

const keyOf = (atoms: Counts, charge: number) =>
  [...atoms.entries()]
    .filter(([, n]) => n !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([el, n]) => `${el}${n}`)
    .join("") + (charge ? `^${charge}` : "");

/** Every reading of one species written without spaces: "2Fe3+(aq)". */
export function parseSpecies(raw: string): Species {
  let text = raw.trim();
  let state: string | null = null;
  const st = /\((s|l|g|aq)\)$/i.exec(text);
  if (st) {
    state = st[1].toLowerCase();
    text = text.slice(0, -st[0].length);
  }
  const co = /^(\d+(?:\/\d+)?|\d*\.\d+)\s*/.exec(text);
  let coefficient = 1;
  if (co && (/[A-Z([]/.test(text[co[0].length] ?? "") || /^e\^?-$/.test(text.slice(co[0].length)))) {
    coefficient = co[1].includes("/") ? Number(co[1].split("/")[0]) / Number(co[1].split("/")[1]) : Number(co[1]);
    text = text.slice(co[0].length);
  }
  if (!text) throw new ChemError("Write a formula.");
  // The electron in half-equations: e-, e^- or e⁻.
  if (/^e\^?-$/.test(text)) return { coefficient, readings: [{ key: "e^-1", atoms: new Map(), charge: -1 }], state, text: raw.trim(), shape: "e" };

  const readings: Reading[] = [];
  const push = (body: string, charge: number) => {
    const atoms = atomsOf(body);
    const key = keyOf(atoms, charge);
    if (!readings.some((r) => r.key === key)) readings.push({ key, atoms, charge });
  };
  const caret = /^(.*)\^(\d*)([+-])$/.exec(text);
  const trailing = /^(.*?)(\d*)([+-])$/.exec(text);
  if (caret) push(caret[1], (caret[3] === "+" ? 1 : -1) * Number(caret[2] || 1));
  else if (trailing) {
    const [, body, digits, sign] = trailing;
    const s = sign === "+" ? 1 : -1;
    // "Fe3+": charge 3+. "NH4+": NH₄ with charge 1+. "SO42-": SO₄ with charge 2-. Keep every sensible reading.
    if (digits) {
      push(body + digits, s);
      if (digits.length >= 1) {
        const last = Number(digits.slice(-1));
        if (last > 0) push(body + digits.slice(0, -1), s * last);
      }
    } else push(body, s);
  } else push(text, 0);
  return { coefficient, readings, state, text: raw.trim(), shape: shapeOf(text) };
}

function side(text: string): Species[] {
  // A plus with spaces both sides separates species ("Na+ + Cl-"); without spaces, a plus
  // followed by the start of a formula does ("H2+O2", "Na++Cl-"). Any other plus is a charge.
  const pieces = /\s\+\s/.test(text) ? text.split(/\s\+\s/) : text.split(/\+(?=\s*[A-Z0-9([])/);
  const parts = pieces.map((s) => s.replace(/\s+/g, "")).filter(Boolean);
  if (parts.length === 0) throw new ChemError("One side of the equation is empty.");
  return parts.map(parseSpecies);
}

/** A formula ("H2SO4") or an equation ("2H2 + O2 -> 2H2O"). */
export function parseChem(input: string): Equation {
  const text = normaliseChem(input);
  if (!text) throw new ChemError("Write your answer.");
  const arrow: Arrow | null = text.includes("<=>") ? "<=>" : text.includes("->") ? "->" : null;
  if (!arrow) return { left: side(text), right: [], arrow: null };
  const [l, r, extra] = text.split(arrow);
  if (extra !== undefined) throw new ChemError("Use one arrow.");
  return { left: side(l), right: side(r), arrow };
}

/** The atoms and charge on each side, per species reading 0: for checking an answer key balances. */
export function balanceProblem(eq: Equation): string | null {
  if (!eq.arrow) return null;
  const total = (list: Species[]) => {
    const atoms: Counts = new Map();
    let charge = 0;
    for (const s of list) {
      add(atoms, s.readings[0].atoms, s.coefficient);
      charge += s.readings[0].charge * s.coefficient;
    }
    return { atoms, charge };
  };
  const a = total(eq.left);
  const b = total(eq.right);
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-9;
  for (const el of new Set([...a.atoms.keys(), ...b.atoms.keys()])) {
    if (!near(a.atoms.get(el) ?? 0, b.atoms.get(el) ?? 0)) return `${el} does not balance (${a.atoms.get(el) ?? 0} on the left, ${b.atoms.get(el) ?? 0} on the right)`;
  }
  if (!near(a.charge, b.charge)) return `charge does not balance (${a.charge} on the left, ${b.charge} on the right)`;
  return null;
}

/** Can the given species list be matched one-to-one with the expected one? `exact`: coefficients must agree too. */
function matches(given: Species[], expected: Species[], opts: { coefficients: boolean; states: boolean; scale?: number; anyOrder?: boolean }): boolean {
  if (given.length !== expected.length) return false;
  const used = new Array(expected.length).fill(false);
  const go = (i: number): boolean => {
    if (i === given.length) return true;
    const g = given[i];
    for (let j = 0; j < expected.length; j++) {
      if (used[j]) continue;
      const e = expected[j];
      // The same atoms, written the usual way round: K2S, never SK2; Ca(OH)2, never CaO2H2.
      const same = g.readings.some((r) => r.key === e.readings[0].key) && (opts.anyOrder || g.shape === e.shape);
      const coef = !opts.coefficients || Math.abs(g.coefficient - e.coefficient * (opts.scale ?? 1)) < 1e-9;
      const state = !opts.states || (e.state ?? null) === (g.state ?? null);
      if (same && coef && state) {
        used[j] = true;
        if (go(i + 1)) return true;
        used[j] = false;
      }
    }
    return false;
  };
  return go(0);
}

export type ChemMark = { level: "full" | "states" | "multiple" | "species" | "none"; note: string | null };

/**
 * Compare an answer with one expected formula or equation.
 * full: right. states: right but state symbols wrong or missing (when asked
 * for). multiple: balanced with a whole multiple of the coefficients.
 * species: the right formulae on the right sides but not balanced. none.
 */
export function compareChem(givenText: string, expectedText: string, opts: { states?: boolean } = {}): ChemMark {
  let given: Equation;
  try {
    given = parseChem(givenText);
  } catch (e) {
    return { level: "none", note: e instanceof ChemError ? e.message : "We cannot read this." };
  }
  const expected = parseChem(expectedText);
  if (!expected.arrow) {
    // A formula answer: one species, coefficient ignored.
    if (given.arrow || given.left.length !== 1) return { level: "none", note: "Give one formula." };
    const ok = matches(given.left, expected.left, { coefficients: false, states: false });
    if (!ok) {
      const atomsOnly = matches(given.left, expected.left, { coefficients: false, states: false, anyOrder: true });
      return { level: "none", note: atomsOnly ? "The right atoms, but not written the usual way: check the order and brackets." : null };
    }
    if (opts.states && !matches(given.left, expected.left, { coefficients: false, states: true })) return { level: "states", note: "Check the state symbol." };
    return { level: "full", note: null };
  }
  if (!given.arrow) return { level: "none", note: "Write an equation with an arrow." };
  const both = (o: { coefficients: boolean; states: boolean; scale?: number; anyOrder?: boolean }) => matches(given.left, expected.left, o) && matches(given.right, expected.right, o);
  if (!both({ coefficients: false, states: false })) {
    const atomsOnly = both({ coefficients: false, states: false, anyOrder: true });
    return { level: "none", note: atomsOnly ? "A formula has the right atoms but is not written the usual way: check the order and brackets." : null };
  }
  const arrowNote = expected.arrow === "<=>" && given.arrow !== "<=>" ? "This reaction is reversible: use ⇌." : null;
  if (both({ coefficients: true, states: false })) {
    if (opts.states && !both({ coefficients: true, states: true })) return { level: "states", note: "Balanced, but check the state symbols." };
    return arrowNote ? { level: "states", note: arrowNote } : { level: "full", note: null };
  }
  // A whole multiple of the right coefficients: balanced, not in lowest terms.
  const g0 = given.left[0]?.coefficient ?? 1;
  const e0 = expected.left.find((e) => given.left[0]?.readings.some((r) => r.key === e.readings[0].key))?.coefficient ?? 1;
  const scale = g0 / e0;
  if (Number.isInteger(scale) && scale > 1 && both({ coefficients: true, states: false, scale })) {
    return { level: "multiple", note: "Balanced, but use the lowest whole numbers." };
  }
  return { level: "species", note: "The formulae are right, but the equation is not balanced." };
}

/** "2H2 + O2 -> 2H2O" as it reads: 2H₂ + O₂ → 2H₂O. */
export function prettyChem(input: string): string {
  return normaliseChem(input)
    .replace(/\^(\d*)([+-])/g, (_m, d: string, s: string) => [...d].map((c) => SUP[Number(c)]).join("") + (s === "+" ? "⁺" : "⁻"))
    // A plain charge at the end of a species, read as a chemist would: Mg2+ and O2- (one element:
    // the number is the charge), SO42- (two figures: the last is the charge), NH4+ and NO3- (the
    // number is the formula's, the charge is 1).
    .replace(/(^|[\s(])(\d*)([A-Za-z()[\]\d]*?)(\d*)([+-])(?=\s|\(|$)/g, (m, lead: string, coef: string, body: string, digits: string, sign: string) => {
      if (!body) return m;
      const mark = sign === "+" ? "⁺" : "⁻";
      const sup = (d: string) => [...d].map((c) => SUP[Number(c)]).join("");
      if (/^[A-Z][a-z]?$/.test(body) && digits) return `${lead}${coef}${body}${sup(digits)}${mark}`;
      if (digits.length >= 2) return `${lead}${coef}${body}${digits.slice(0, -1)}${sup(digits.slice(-1))}${mark}`;
      return `${lead}${coef}${body}${digits}${mark}`;
    })
    .replace(/([A-Za-z)\]])(\d+)/g, (_m, a: string, d: string) => a + [...d].map((c) => SUB[Number(c)]).join(""))
    .replace(/\s*<=>\s*/g, " ⇌ ")
    .replace(/\s*->\s*/g, " → ")
    // A hydrate's dot, never a decimal point: "CuSO₄.5H₂O" but not "0.5O₂".
    .replace(/([A-Za-z)\]₀-₉])\./g, "$1·")
    .trim();
}

/**
 * The answer box as it is typed: "Mg -> Mg2+ + 2e-" becomes Mg → Mg²⁺ + 2e⁻
 * on the fly. Idempotent (formatting formatted text changes nothing), and a
 * space typed at the end stays so the next species can be typed.
 */
export function formatChemInput(value: string): string {
  const tail = /\s*$/.exec(value)?.[0] ?? "";
  const body = value.slice(0, value.length - tail.length);
  if (!body.trim()) return value;
  const pretty = prettyChem(body);
  return pretty + (tail || /[→⇌]$/.test(pretty) ? " " : "");
}
