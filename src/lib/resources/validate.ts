import { evaluate, parse } from "@/lib/studio/maths";

import { balanceProblem, ChemError, parseChem } from "./chem";
import { diagramErrors, hasDiagram } from "./diagram";
import { asExpression, normaliseMaths, schemeItems, valueOf, withoutConstant } from "./marking";
import { texErrors } from "./rich";
import { findTopic, readSuite, sectionExtended, skillLeavesOf, topicsOf, type SuiteContent } from "./suite-tree";
import { offerDetailErrors } from "./offer";
import { isPattern } from "./patterns";
import { ANGLES, INTENTS, PAPERS, QUESTION_MODES, RESOURCE_KINDS, isDp, type Check, type Part, type ProductDetails } from "./types";

/**
 * The import validator: one file in, every problem out, before anything is
 * written. The admin import's dry run and `scripts/resources/import.ts` both
 * run this, so a file that passes one passes the other.
 *
 * Numeric answers are not trusted: each carries a `check` the validator
 * recomputes with the same parser that marks students.
 */

export const IMPORT_FORMAT = "ibgram-resources/1";

export type ImportQuestion = {
  code: string;
  mode: string;
  section?: string | null;
  rung?: number | null;
  angle?: string | null;
  skill?: string | null;
  criteria?: string[];
  difficulty?: number;
  calculator?: boolean;
  stem: string;
  parts: Part[];
  steps?: string[] | null;
  position?: number;
  /** Suites: topic path in the content tree, super-sub-skill path, mock paper key, MYP year (4, 5 or null for both). */
  topic?: string | null;
  skillPath?: string | null;
  mock?: string | null;
  year?: number | null;
  /** Suites (MYP maths): Extended-only, hidden from Standard holders. */
  extended?: boolean;
  /** Past-paper pattern id from patterns.ts. */
  pattern?: string | null;
  /** DP: what the question asks the student to do (INTENTS keys), one to three. */
  intents?: string[];
  /** DP: the exam paper it is written for, "P1", "P2" or "P3". */
  paper?: string | null;
};

/** Rules that depend on the product's programme: DP has seven levels and AO1–AO6. */
/**
 * `programme` picks MYP or DP rules. `extended` is the stored row's HL flag, when
 * known (the admin editor): a DP question not on HL may not be level 7 or Paper 3.
 */
export type QuestionRules = { programme?: string | null; extended?: boolean | null };

const CRITERION_MYP = /^[A-E]$/;
const CRITERION_DP = /^AO[1-6]$/;

/**
 * A suite is too big for one file. A partial file names what it replaces:
 * one topic's questions (bank, ladder, mastery) or one mock paper's. Only that
 * slice is retired or deleted on import; the product row is left alone, and
 * its product block needs only slug and kind.
 */
export type ImportScope = { topic?: string; mock?: string };

export type ImportFile = {
  format: string;
  only?: ImportScope;
  product: {
    slug: string;
    kind: string;
    programme: string;
    subject?: string | null;
    level?: string | null;
    code?: string | null;
    title: string;
    summary: string;
    description: string;
    details: ProductDetails;
    content?: unknown;
    priceInr: number;
    priceUsd: number;
    accessDays?: number;
    status?: string;
    position?: number;
    seoTitle?: string | null;
    metaDescription?: string | null;
  };
  questions?: ImportQuestion[];
};

/** Words a page may never say about itself. "Aligned to", never "official". */
const BANNED: [RegExp, string][] = [
  [/\b(?:May|November|Nov|Oct(?:ober)?\/Nov(?:ember)?)\s+20\d\d\s+(?:Paper|TZ|series)/i, "names a real exam session's paper"],
  [/\bTZ[12]\b/, "names a time zone variant of a real paper"],
  [/\bofficial\b/i, 'says "official" (use "aligned to")'],
  [/\bendorsed\b|\bIB[- ]approved\b|\bapproved by the IB/i, "claims endorsement"],
  [/\bguarantee/i, "promises a result"],
];

/**
 * IB content is international: an Indian currency, name or city as the default
 * setting reads as a local product. Real data (a named species, a real event)
 * can stay, so this only warns and a person decides.
 */
const LOCAL_CONTEXT = new RegExp(
  "₹|\\b(?:rupees?|paise|lakhs?|crores?)\\b|\\b(?:" +
    [
      "Aarav", "Aditi", "Arjun", "Arun", "Asha", "Ishaan", "Meera", "Nikhil", "Nisha", "Priya", "Rahul",
      "Raj", "Ravi", "Riya", "Rohan", "Sanjay", "Anil", "Amit", "Ananya", "Deepak", "Neha", "Pooja", "Vikram", "Delhi", "Mumbai", "Bengaluru", "Bangalore", "Chennai",
      "Kolkata", "Hyderabad", "Pune", "Jaipur", "Gurgaon", "Gurugram", "Noida",
    ].join("|") +
    ")\\b",
);

/** Questions that set themselves in India by default; one warning line each, at most 20. */
export function localContextWarnings(questions: ImportQuestion[]): string[] {
  const found: string[] = [];
  for (const q of questions) {
    // JSON writes a newline as "\n": a name that starts a paragraph would read "nPriya" and slip past \b.
    const hit = LOCAL_CONTEXT.exec(JSON.stringify(q).replace(/\\[nrt]/g, " "));
    if (hit) found.push(`${q.code}: "${hit[0]}" sets the question in India; IB content should use an international setting unless the fact is real data`);
  }
  if (found.length > 20) return [...found.slice(0, 20), `and ${found.length - 20} more questions with an Indian setting`];
  return found;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE = /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/;

function checkValues(check: Check, answer: number[]): string | null {
  // Relative, so a tiny answer (1.67 × 10^-27) with a wrong power is caught. Against an exact 0 the other side
  // may only be rounding noise (10^-20 to 10^-12, as sin(π) gives): anything smaller is a real tiny value.
  const close = (a: number, b: number) => {
    if (a === 0 || b === 0) {
      const other = Math.abs(a + b);
      return other === 0 || (other >= 1e-20 && other <= 1e-12);
    }
    return Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));
  };
  try {
    if ("eval" in check) {
      const value = evaluate(parse(normaliseMaths(check.eval)), check.x);
      return answer.length === 1 && close(value, answer[0])
        ? null
        : `check.eval gives ${value} at x = ${check.x}, answer says ${answer.join(", ")}`;
    }
    if ("zeros" in check) {
      const tree = parse(normaliseMaths(check.zeros));
      const bad = answer.filter((v) => Math.abs(evaluate(tree, v)) > 1e-6);
      return bad.length ? `check.zeros: ${bad.join(", ")} is not a zero of ${check.zeros}` : null;
    }
    if ("values" in check) {
      if (check.values.length !== answer.length) return "check.values must list one expression per answer value";
      const bad = check.values
        .map((expr, i) => ({ expr, value: valueOf(normaliseMaths(expr)), want: answer[i] }))
        .filter(({ value, want }) => value === null || !close(value, want));
      return bad.length ? `check.values: ${bad.map((b) => `${b.expr} = ${b.value}, not ${b.want}`).join("; ")}` : null;
    }
  } catch (error) {
    return `check does not parse: ${error instanceof Error ? error.message : String(error)}`;
  }
  return "check must have eval, zeros or values";
}

function partErrors(part: Part, where: string, dp = false): string[] {
  const out: string[] = [];
  const say = (message: string) => out.push(`${where}(${part.label}): ${message}`);

  if (!part.label || !/^[a-z]{1,3}$|^[ivx]{1,4}$/.test(part.label)) say("label must be a, b, c…");
  if (!Number.isInteger(part.marks) || part.marks < 1 || part.marks > 20) say("marks must be a whole number 1–20");
  if (!part.text?.trim()) say("text is empty");
  if (!part.solution?.trim()) say("every part needs a worked solution");
  if (part.criterion && !(dp ? CRITERION_DP : CRITERION_MYP).test(part.criterion)) say(dp ? "criterion must be AO1–AO6" : "criterion must be A–E");

  const scheme = schemeItems(part.scheme);
  const schemeMarks = scheme.reduce((sum, item) => sum + item.marks, 0);
  if (part.scheme?.some((line) => !/^\s*(?:[A-Z]\d|AG)\s+\S/.test(line))) say('scheme lines start with a code: "M1 …", "A1 …", "AG …"');

  switch (part.kind) {
    case "num": {
      if (!Array.isArray(part.answer) || part.answer.length === 0 || part.answer.some((v) => !Number.isFinite(v))) {
        say("num needs answer: [numbers]");
        break;
      }
      if (!part.check) say("num needs a check the importer can recompute");
      else {
        const problem = checkValues(part.check, part.answer);
        if (problem) say(problem);
      }
      if (part.scheme && schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    case "mcq": {
      const n = part.options?.length ?? 0;
      if (n < 2 || n > 6) say("mcq needs 2–6 options");
      if (!Number.isInteger(part.correct) || (part.correct ?? -1) < 0 || (part.correct ?? n) >= n) say("mcq correct must index an option");
      break;
    }
    case "expr": {
      try {
        // As the marker reads it: "y = …" dropped, any lone letter is the variable.
        parse(asExpression(part.expr ?? ""));
      } catch (error) {
        say(`expr does not parse: ${error instanceof Error ? error.message : ""}`);
      }
      if (part.form && part.form !== "factorised" && part.form !== "expanded") say("form is factorised or expanded");
      if (part.constant !== undefined && typeof part.constant !== "boolean") say("constant is true or false");
      if (part.constant) {
        try {
          // An antiderivative varies with x: a constant key would make every constant answer right.
          const key = parse(asExpression(withoutConstant(part.expr ?? "").body));
          const values = [-2.7, -1.3, 0.6, 1.7, 2.9].map((x) => evaluate(key, x)).filter(Number.isFinite);
          if (values.every((v) => Math.abs(v - values[0]) < 1e-9)) say("constant: the key must vary with x");
        } catch {
          // Reported above.
        }
      } else if (/\+\s*C\s*$/.test(part.expr ?? "")) {
        // Capital C only: "6 + k" is a key in the variable k.
        say("expr ends in + C: set constant: true for an antiderivative, or drop the + C");
      }
      if (part.scheme && schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    case "chem": {
      const keys = Array.isArray(part.chem) ? part.chem : part.chem ? [part.chem] : [];
      if (keys.length === 0) say("chem needs chem: the expected formula or equation");
      for (const key of keys) {
        try {
          const eq = parseChem(key);
          const species = [...eq.left, ...eq.right];
          if (species.some((s) => s.readings.length > 1)) say(`chem "${key}": write charges with ^ or superscripts (Fe^3+, NH4^+) so the key reads one way`);
          if (eq.arrow && !species.every((s) => s.readings.length === 1)) continue;
          const problem = balanceProblem(eq);
          if (problem) say(`chem "${key}": ${problem}`);
          if (part.states && species.some((s) => !s.state)) say(`chem "${key}": states is on, so every species needs (s), (l), (g) or (aq)`);
        } catch (error) {
          say(`chem "${key}" does not parse: ${error instanceof ChemError ? error.message : String(error)}`);
        }
      }
      if (part.scheme && schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    case "self": {
      if (!scheme.length) say("a self-marked part needs a mark scheme");
      else if (schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    default:
      say("kind is num, mcq, expr, chem or self");
  }

  if (part.constant !== undefined && part.kind !== "expr") say("constant is for expr parts (an antiderivative)");
  if (part.display !== undefined && (typeof part.display !== "string" || part.display.length > 200)) {
    say("display is the answer as shown after Check: a string up to 200 characters");
  }
  const text = [part.text, part.solution ?? "", ...(part.scheme ?? []), ...(part.options ?? []), part.hint ?? "", part.display ?? ""].join("\n");
  for (const problem of texErrors(text)) say(problem);
  // Diagrams draw in the part text and the solution; anywhere else they would show as raw JSON.
  for (const problem of diagramErrors(`${part.text ?? ""}\n${part.solution ?? ""}`)) say(problem);
  if ([...(part.scheme ?? []), ...(part.options ?? []), part.hint ?? "", part.display ?? ""].some((t) => typeof t === "string" && hasDiagram(t))) {
    say("diagrams go in the stem, part text or solution");
  }
  return out;
}

/**
 * The computer check for one question: everything `validateImport` asks of a
 * question except what needs the whole file (duplicate codes, bank coverage).
 * The admin editor runs this exact function, so "computer check passed" there
 * means what it means for an import.
 */
export function questionErrors(
  q: ImportQuestion,
  where = q.code || "question",
  rules: QuestionRules = {},
): { errors: string[]; marks: number } {
  const errors: string[] = [];
  const dp = isDp(rules.programme);
  const top = dp ? 7 : 5;
  let marks = 0;
  if (!CODE.test(q?.code ?? "")) errors.push(`${where}: code like MYP-EM-QUA-L1-01`);
  if (!(QUESTION_MODES as readonly string[]).includes(q.mode)) errors.push(`${where}: mode is ${QUESTION_MODES.join(", ")}`);
  if (!q.stem?.trim()) errors.push(`${where}: stem is empty`);
  for (const problem of texErrors(q.stem ?? "")) errors.push(`${where}: ${problem}`);
  for (const problem of diagramErrors(q.stem ?? "")) errors.push(`${where}: ${problem}`);
  if (q.difficulty !== undefined && (!Number.isInteger(q.difficulty) || q.difficulty < 1 || q.difficulty > top)) {
    errors.push(`${where}: difficulty 1–${top}`);
  }
  for (const c of q.criteria ?? []) {
    if (!(dp ? CRITERION_DP : CRITERION_MYP).test(c)) errors.push(`${where}: ${dp ? "criteria are AO1–AO6" : "criteria are A–E"}`);
  }
  if (q.intents !== undefined) {
    if (!dp) errors.push(`${where}: intents are for DP questions`);
    else if (!Array.isArray(q.intents) || q.intents.length < 1 || q.intents.length > 3) errors.push(`${where}: one to three intents`);
    else {
      for (const i of q.intents) if (!INTENTS.some((x) => x.key === i)) errors.push(`${where}: intent "${i}" is not one of ${INTENTS.map((x) => x.key).join(", ")}`);
      if (new Set(q.intents).size !== q.intents.length) errors.push(`${where}: intents repeat`);
    }
  }
  if (q.paper != null) {
    if (!dp) errors.push(`${where}: paper is for DP questions`);
    else if (!(PAPERS as readonly string[]).includes(q.paper)) errors.push(`${where}: paper is ${PAPERS.join(", ")}`);
  }

  if (q.mode === "puzzle") {
    if (!Array.isArray(q.steps) || q.steps.length < 3 || q.steps.length > 9) errors.push(`${where}: a puzzle has 3–9 steps`);
    if (new Set(q.steps ?? []).size !== (q.steps ?? []).length) errors.push(`${where}: puzzle steps must differ`);
    for (const step of q.steps ?? []) for (const problem of texErrors(step)) errors.push(`${where}: ${problem}`);
    if ((q.steps ?? []).some((step) => typeof step === "string" && hasDiagram(step))) errors.push(`${where}: diagrams go in the stem, not in puzzle steps`);
  } else {
    if (!Array.isArray(q.parts) || q.parts.length < 1 || q.parts.length > 6) errors.push(`${where}: 1–6 parts`);
    const labels = new Set<string>();
    for (const part of q.parts ?? []) {
      if (labels.has(part.label)) errors.push(`${where}: part label ${part.label} repeats`);
      labels.add(part.label);
      errors.push(...partErrors(part, where, dp));
      marks += Number.isInteger(part.marks) ? part.marks : 0;
    }
    if (q.mode === "ladder" && q.parts?.some((part) => !part.criterion)) errors.push(`${where}: every ladder part names its criterion`);
  }

  if (q.mode === "ladder" && !(Number.isInteger(q.rung) && (q.rung ?? 0) >= 1 && (q.rung ?? 0) <= 5)) {
    errors.push(`${where}: a ladder question has rung 1–5`);
  }
  if (q.mode === "mastery") {
    if (!ANGLES.some((a) => a.key === q.angle)) errors.push(`${where}: angle is ${ANGLES.map((a) => a.key).join(", ")}`);
    if (!q.section?.trim()) errors.push(`${where}: a mastery question names its area in section`);
  }
  if (dp && rules.extended === false && (q.difficulty === 7 || q.paper === "P3")) {
    errors.push(`${where}: ${q.difficulty === 7 ? "level 7 (Final Boss)" : "Paper 3"} is HL only, and this question is not on HL`);
  }
  const text = JSON.stringify(q);
  for (const [pattern, why] of BANNED) {
    const hit = pattern.exec(text);
    if (hit) errors.push(`${where}: banned wording "${hit[0]}" ${why}`);
  }
  return { errors, marks };
}

export type Validation = { errors: string[]; warnings: string[]; questions: number; marks: number };

/**
 * Suite rules for one question: where it sits in the two trees, which year,
 * which mock. `suite` is the tree to check paths against.
 */
export function suiteQuestionErrors(
  q: ImportQuestion,
  suite: SuiteContent,
  where = q.code || "question",
  programme?: string | null,
): string[] {
  const errors: string[] = [];
  const years = programme === undefined ? [1, 2, 4, 5] : isDp(programme) ? [1, 2] : [4, 5];
  if (q.year !== undefined && q.year !== null && !years.includes(q.year)) {
    errors.push(`${where}: year is ${programme === undefined ? "4 or 5 (MYP), 1 or 2 (DP)" : years.join(" or ")}, or null (both)`);
  }
  // DP: a mock is one paper, named by its key's ending, so its questions carry that paper.
  if (isDp(programme) && q.mode === "paper" && q.paper && q.mock) {
    const ofMock = PAPER_KEY.exec(q.mock);
    if (ofMock && q.paper !== `P${ofMock[1]}`) errors.push(`${where}: paper is ${q.paper} but mock ${q.mock} is Paper ${ofMock[1]}`);
  }
  if (q.extended !== undefined && typeof q.extended !== "boolean") errors.push(`${where}: extended is true or false`);
  if (q.mode === "paper") {
    if (!q.mock || !suite.mocks.some((m) => m.key === q.mock)) {
      errors.push(`${where}: a paper question names its mock (${suite.mocks.map((m) => m.key).join(", ") || "none in the tree"})`);
    }
  } else if (q.mock) errors.push(`${where}: only paper questions name a mock`);

  if (q.mode !== "paper" || q.topic) {
    const ref = q.topic ? findTopic(suite, q.topic) : null;
    if (!ref) errors.push(`${where}: topic "${q.topic ?? ""}" is not in the suite's content tree`);
    else if (q.mode === "mastery" && q.section) {
      // A mastery area is a sub-topic, or sub-topic/ultra-sub-topic, inside the topic.
      const [sub, ultra, extra] = q.section.split("/");
      const subtopic = ref.topic.subtopics.find((s) => s.slug === sub);
      if (!subtopic || extra !== undefined || (ultra !== undefined && !subtopic.ultras.some((u) => u.slug === ultra))) {
        errors.push(`${where}: section "${q.section}" is not a sub-topic (or sub-topic/ultra) of ${q.topic}`);
      }
    }
  }
  if (q.skillPath && !skillLeavesOf(suite).some((l) => l.path === q.skillPath)) {
    errors.push(`${where}: skillPath "${q.skillPath}" is not a super-sub-skill in the skill tree`);
  }
  if (!q.skillPath && q.mode !== "paper") errors.push(`${where}: every suite question names its super-sub-skill in skillPath`);
  if (q.pattern != null && !isPattern(q.pattern)) errors.push(`${where}: pattern "${q.pattern}" is not in patterns.ts`);
  // DP: the top level and Paper 3 belong to HL (the extended tier) only.
  if (q.difficulty === 7 || q.paper === "P3") {
    const hl =
      q.extended === true ||
      (q.mode === "paper" ? suite.mocks.find((m) => m.key === q.mock)?.tier === "extended" : q.topic ? findTopic(suite, q.topic)?.topic.extended === true : false);
    if (!hl) errors.push(`${where}: ${q.difficulty === 7 ? "level 7 (Final Boss)" : "Paper 3"} is HL only: mark the question, its topic or its mock extended`);
  }
  return errors;
}

/** A DP mock key ends in its paper: "hl-mock-3-p2". */
const PAPER_KEY = /-p([123])$/i;

/**
 * Programme rules for a suite's tree: topic and mock years belong to the
 * programme (MYP 4–5, DP 1–2), and a DP mock names its paper in its key, with
 * Paper 3 mocks on HL (extended) only. The exam room reads the paper from the key.
 */
export function suiteTreeErrors(suite: SuiteContent, programme: string | null | undefined): string[] {
  const errors: string[] = [];
  const dp = isDp(programme);
  const allowed = dp ? [1, 2] : [4, 5];
  const name = dp ? "DP years are 1 or 2" : "MYP years are 4 or 5";
  for (const { path, topic } of topicsOf(suite)) {
    if (topic.year !== null && !allowed.includes(topic.year)) errors.push(`topic ${path}: year ${topic.year} (${name}, or leave it out for both)`);
  }
  for (const mock of suite.mocks) {
    if (mock.year !== null && !allowed.includes(mock.year)) errors.push(`mock ${mock.key}: year ${mock.year} (${name}, or leave it out for both)`);
    if (!dp) continue;
    const paper = PAPER_KEY.exec(mock.key);
    if (!paper) errors.push(`mock ${mock.key}: a DP mock key ends in its paper, -p1, -p2 or -p3`);
    else if (paper[1] === "3" && mock.tier !== "extended") errors.push(`mock ${mock.key}: Paper 3 is HL only, so its tier is "extended"`);
  }
  return errors;
}

/**
 * `extended` on a sub-topic or an ultra is true or false. Checked on the raw
 * content: readSuite reads anything but `true` as false.
 */
export function subtopicFlagErrors(content: unknown): string[] {
  const errors: string[] = [];
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as (Record<string, unknown> | null)[];
  const c = (content && typeof content === "object" ? content : {}) as Record<string, unknown>;
  const bad = (v: unknown) => v !== undefined && typeof v !== "boolean";
  for (const b of list(c.branches)) {
    for (const t of list(b?.topics)) {
      for (const s of list(t?.subtopics)) {
        const where = `${String(b?.slug)}/${String(t?.slug)} › ${String(s?.slug)}`;
        if (bad(s?.extended)) errors.push(`sub-topic ${where}: extended is true or false`);
        for (const u of list(s?.ultras)) if (bad(u?.extended)) errors.push(`ultra ${where}/${String(u?.slug)}: extended is true or false`);
      }
    }
  }
  return errors;
}

/** Coverage a suite should reach; short of it is a warning, so content can grow topic by topic. */
function suiteCoverage(questions: ImportQuestion[], suite: SuiteContent): string[] {
  const warnings: string[] = [];
  // Mock questions carry a topic for analytics; topic coverage counts the banks only.
  const topics = new Set(questions.filter((q) => q.topic && q.mode !== "paper").map((q) => q.topic as string));
  for (const topic of topics) {
    const here = questions.filter((q) => q.topic === topic);
    for (let rung = 1; rung <= 5; rung += 1) {
      const n = here.filter((q) => q.mode === "ladder" && q.rung === rung).length;
      if (n < 3) warnings.push(`${topic}: practice rung ${rung} has ${n} question${n === 1 ? "" : "s"}; aim for 3 or more`);
    }
    const bank = here.filter((q) => q.mode === "bank").length;
    if (bank < 8) warnings.push(`${topic}: question bank has ${bank}; aim for 8 or more`);
    const areas = new Set(here.filter((q) => q.mode === "mastery").map((q) => q.section ?? ""));
    if (areas.size === 0) warnings.push(`${topic}: no mastery areas yet`);
    for (const area of areas) {
      const angles = new Set(here.filter((q) => q.mode === "mastery" && q.section === area).map((q) => q.angle));
      const missing = ANGLES.filter((a) => !angles.has(a.key)).map((a) => a.key);
      if (missing.length) warnings.push(`${topic} › ${area}: mastery is missing ${missing.join(", ")}`);
    }
    // An Extended-only (HL-only) sub-topic hides from Standard (SL) holders' outline; its questions should hide too.
    const ref = findTopic(suite, topic);
    if (ref && !ref.topic.extended) {
      const open = here.filter((q) => q.mode === "mastery" && q.extended !== true && sectionExtended(ref.topic, q.section));
      if (open.length) warnings.push(`${topic}: ${open.length} mastery question${open.length === 1 ? " is" : "s are"} in an Extended-only sub-topic but not marked extended`);
    }
  }
  for (const mock of suite.mocks) {
    const n = questions.filter((q) => q.mock === mock.key).length;
    if (n > 0 && n < 5) warnings.push(`${mock.key}: only ${n} questions`);
  }
  return warnings;
}

/**
 * `context.suite`: for a partial suite file, the tree already stored on the
 * product (the file itself carries no tree).
 */
export function validateImport(input: unknown, context: { suite?: SuiteContent; programme?: string | null } = {}): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const file = input as ImportFile;
  if (!file || typeof file !== "object") return { errors: ["Not a JSON object."], warnings, questions: 0, marks: 0 };
  if (file.format !== IMPORT_FORMAT) errors.push(`format must be "${IMPORT_FORMAT}"`);

  const p = file.product;
  if (!p || typeof p !== "object") return { errors: [...errors, "product is missing"], warnings, questions: 0, marks: 0 };
  if (!SLUG.test(p.slug ?? "")) errors.push("product.slug: lowercase words joined by hyphens");
  if (file.only !== undefined) return validatePartial(file, context.suite, errors, warnings, context.programme ?? p.programme);
  if (!(RESOURCE_KINDS as readonly string[]).includes(p.kind)) errors.push(`product.kind: one of ${RESOURCE_KINDS.join(", ")}`);
  if (!p.programme?.trim()) errors.push("product.programme is empty");
  if (!p.title?.trim() || p.title.length > 90) errors.push("product.title: 1–90 characters");
  if (!p.summary?.trim() || p.summary.length > 200) errors.push("product.summary: 1–200 characters");
  if (!p.description?.trim()) errors.push("product.description is empty");
  if (!Number.isInteger(p.priceInr) || p.priceInr < 1) errors.push("product.priceInr: whole rupees, above 0");
  // Within 1e-6 of whole cents: 19.99 * 100 is 1998.9999999999998 in floating point.
  if (typeof p.priceUsd !== "number" || !(Math.round(p.priceUsd * 100) >= 1) || Math.abs(p.priceUsd * 100 - Math.round(p.priceUsd * 100)) > 1e-6) {
    errors.push("product.priceUsd: above 0, at most 2 decimals");
  }
  if (p.accessDays !== undefined && (!Number.isInteger(p.accessDays) || p.accessDays < 1 || p.accessDays > 3650)) {
    errors.push("product.accessDays: 1–3650");
  }
  if (p.status && p.status !== "draft" && p.status !== "published") errors.push("product.status: draft or published");
  if (!p.details || typeof p.details !== "object") errors.push("product.details must be an object");
  if (p.seoTitle && p.seoTitle.length > 70) warnings.push(`product.seoTitle is ${p.seoTitle.length} characters; Google shows about 60`);
  if (p.metaDescription && p.metaDescription.length > 165) warnings.push("product.metaDescription is over 165 characters");
  if ((p.kind === "toolkit" || p.kind === "planner") && !p.content) errors.push(`a ${p.kind} needs content`);

  const listed: unknown[] = Array.isArray(file.questions) ? file.questions : [];
  listed.forEach((q, i) => {
    if (!q || typeof q !== "object") errors.push(`questions[${i}] is not an object`);
  });
  const questions = listed.filter((q): q is ImportQuestion => Boolean(q) && typeof q === "object");
  if ((p.kind === "mock" || p.kind === "practice" || p.kind === "bank") && questions.length === 0) {
    errors.push(`a ${p.kind} needs questions`);
  }
  if (p.kind === "bundle") {
    const includes = p.details?.includes;
    // An exam pass or a trial may wrap a single course (SL only to May 2027); any other bundle needs two or more.
    const least = p.details?.accessUntil || p.details?.trial ? 1 : 2;
    if (!Array.isArray(includes) || includes.length < least || includes.some((s) => typeof s !== "string" || !SLUG.test(s) || s === p.slug) || new Set(includes).size !== includes.length) {
      errors.push(least === 1 ? "an exam pass or trial lists details.includes: one or more slugs of other products" : "a bundle lists details.includes: two or more slugs of other products");
    }
  }
  if (p.details && typeof p.details === "object") errors.push(...offerDetailErrors(p.slug ?? "", p.details));
  if ((p.kind === "toolkit" || p.kind === "planner" || p.kind === "pass" || p.kind === "bundle") && questions.length > 0) {
    errors.push(`a ${p.kind} has no questions`);
  }

  // A suite either holds a tree (and its questions), or sells some years of
  // another suite's pool (details.pool) and holds nothing itself.
  let suite: SuiteContent | null = null;
  if (p.kind === "suite") {
    const years = p.details?.years;
    const allowed = isDp(p.programme) ? [1, 2] : [4, 5];
    if (!Array.isArray(years) || years.length === 0 || years.some((y) => !allowed.includes(y)) || new Set(years).size !== years.length) {
      errors.push(isDp(p.programme) ? "a DP suite lists details.years: [1], [2] or [1, 2]" : "a suite lists details.years: [4], [5] or [4, 5]");
    }
    if (p.details?.pool !== undefined) {
      if (!SLUG.test(p.details.pool) || p.details.pool === p.slug) errors.push("details.pool is the slug of another suite");
      if (questions.length) errors.push("a suite that sells a pool's years has no questions of its own");
      if (p.details.tier !== undefined && p.details.tier !== "standard") errors.push('details.tier is "standard" or left out');
    } else {
      suite = readSuite(p.content);
      if (topicsOf(suite).length === 0) errors.push("a suite needs content: branches › topics (its content tree)");
      if (suite.skills.length === 0) errors.push("a suite needs content.skills (its skill tree)");
      const paths = topicsOf(suite).map((t) => t.path);
      if (new Set(paths).size !== paths.length) errors.push("two topics share a path in the content tree");
      errors.push(...suiteTreeErrors(suite, p.programme));
      errors.push(...subtopicFlagErrors(p.content));
    }
  }
  for (const q of questions) {
    if (p.kind !== "suite" && (q.topic || q.skillPath || q.mock || q.year != null || q.extended !== undefined)) {
      errors.push(`${q.code}: topic, skillPath, mock, year and extended are for suites`);
      continue;
    }
    if (suite) errors.push(...suiteQuestionErrors(q, suite, q.code || "question", p.programme));
    if (p.kind !== "suite" && q.mode === "bank") errors.push(`${q.code}: mode bank is for suites`);
  }
  if (suite) warnings.push(...suiteCoverage(questions, suite));

  const codes = new Set<string>();
  let marks = 0;
  for (const [i, q] of questions.entries()) {
    const where = q.code || `questions[${i}]`;
    if (codes.has(q.code)) errors.push(`${where}: duplicate code`);
    codes.add(q.code);
    const checked = questionErrors(q, where, { programme: p.programme });
    errors.push(...checked.errors);
    marks += checked.marks;
  }

  if (p.kind === "bank") {
    for (let rung = 1; rung <= 5; rung += 1) {
      if (!questions.some((q) => q.mode === "ladder" && q.rung === rung)) errors.push(`bank: rung ${rung} has no questions`);
    }
    const areas = new Set(questions.filter((q) => q.mode === "mastery").map((q) => q.section ?? ""));
    for (const area of areas) {
      const angles = new Set(questions.filter((q) => q.mode === "mastery" && q.section === area).map((q) => q.angle));
      const missing = ANGLES.filter((a) => !angles.has(a.key)).map((a) => a.key);
      if (missing.length) errors.push(`bank: mastery area "${area}" is missing ${missing.join(", ")}`);
    }
  }

  warnings.push(...localContextWarnings(questions));
  const everything = JSON.stringify({ product: p, questions });
  for (const [pattern, why] of BANNED) {
    const hit = pattern.exec(everything);
    if (hit) errors.push(`Banned wording: "${hit[0]}" ${why}`);
  }

  return { errors, warnings, questions: questions.length, marks };
}

function validatePartial(
  file: ImportFile,
  suite: SuiteContent | undefined,
  errors: string[],
  warnings: string[],
  programme?: string | null,
): Validation {
  const scope = file.only ?? {};
  const scopes = [scope.topic, scope.mock].filter(Boolean).length;
  if (scopes !== 1) errors.push("only names exactly one of topic or mock");
  if (file.product.kind !== "suite") errors.push("only suites take partial files");
  if (!suite) errors.push(`${file.product.slug} must already exist as a suite with its content tree (import the full file first)`);
  const tree = suite ?? readSuite(null);
  if (suite && scope.topic && !findTopic(tree, scope.topic)) errors.push(`only.topic "${scope.topic}" is not in the stored tree`);
  if (suite && scope.mock && !tree.mocks.some((m) => m.key === scope.mock)) errors.push(`only.mock "${scope.mock}" is not in the stored tree`);

  const listed: unknown[] = Array.isArray(file.questions) ? file.questions : [];
  const questions = listed.filter((q): q is ImportQuestion => Boolean(q) && typeof q === "object");
  if (questions.length !== listed.length) errors.push("every entry in questions is an object");
  const codes = new Set<string>();
  let marks = 0;
  for (const [i, q] of questions.entries()) {
    const where = q.code || `questions[${i}]`;
    if (codes.has(q.code)) errors.push(`${where}: duplicate code`);
    codes.add(q.code);
    const checked = questionErrors(q, where, { programme });
    errors.push(...checked.errors);
    marks += checked.marks;
    if (suite) errors.push(...suiteQuestionErrors(q, tree, where, programme));
    if (scope.topic && (q.topic !== scope.topic || q.mode === "paper")) errors.push(`${where}: this file holds only ${scope.topic}'s bank, ladder and mastery questions`);
    if (scope.mock && q.mock !== scope.mock) errors.push(`${where}: this file holds only ${scope.mock}`);
  }
  if (suite) warnings.push(...suiteCoverage(questions, tree));
  warnings.push(...localContextWarnings(questions));
  const everything = JSON.stringify(questions);
  for (const [pattern, why] of BANNED) {
    const hit = pattern.exec(everything);
    if (hit) errors.push(`Banned wording: "${hit[0]}" ${why}`);
  }
  return { errors, warnings, questions: questions.length, marks };
}
