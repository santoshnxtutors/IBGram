import { evaluate, parse } from "@/lib/studio/maths";

import { asExpression, normaliseMaths, schemeItems, valueOf } from "./marking";
import { texErrors } from "./rich";
import { ANGLES, QUESTION_MODES, RESOURCE_KINDS, type Check, type Part, type ProductDetails } from "./types";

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
};

export type ImportFile = {
  format: string;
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

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE = /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/;

function checkValues(check: Check, answer: number[]): string | null {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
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

function partErrors(part: Part, where: string): string[] {
  const out: string[] = [];
  const say = (message: string) => out.push(`${where}(${part.label}): ${message}`);

  if (!part.label || !/^[a-z]{1,3}$|^[ivx]{1,4}$/.test(part.label)) say("label must be a, b, c…");
  if (!Number.isInteger(part.marks) || part.marks < 1 || part.marks > 20) say("marks must be a whole number 1–20");
  if (!part.text?.trim()) say("text is empty");
  if (!part.solution?.trim()) say("every part needs a worked solution");
  if (part.criterion && !/^[A-E]$/.test(part.criterion)) say("criterion must be A–E");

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
      if (part.scheme && schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    case "self": {
      if (!scheme.length) say("a self-marked part needs a mark scheme");
      else if (schemeMarks !== part.marks) say(`scheme totals ${schemeMarks}, part is worth ${part.marks}`);
      break;
    }
    default:
      say("kind is num, mcq, expr or self");
  }

  if (part.display !== undefined && (typeof part.display !== "string" || part.display.length > 200)) {
    say("display is the answer as shown after Check: a string up to 200 characters");
  }
  const text = [part.text, part.solution ?? "", ...(part.scheme ?? []), ...(part.options ?? []), part.hint ?? "", part.display ?? ""].join("\n");
  for (const problem of texErrors(text)) say(problem);
  return out;
}

/**
 * The computer check for one question: everything `validateImport` asks of a
 * question except what needs the whole file (duplicate codes, bank coverage).
 * The admin editor runs this exact function, so "computer check passed" there
 * means what it means for an import.
 */
export function questionErrors(q: ImportQuestion, where = q.code || "question"): { errors: string[]; marks: number } {
  const errors: string[] = [];
  let marks = 0;
  if (!CODE.test(q?.code ?? "")) errors.push(`${where}: code like MYP-EM-QUA-L1-01`);
  if (!(QUESTION_MODES as readonly string[]).includes(q.mode)) errors.push(`${where}: mode is ${QUESTION_MODES.join(", ")}`);
  if (!q.stem?.trim()) errors.push(`${where}: stem is empty`);
  for (const problem of texErrors(q.stem ?? "")) errors.push(`${where}: ${problem}`);
  if (q.difficulty !== undefined && (!Number.isInteger(q.difficulty) || q.difficulty < 1 || q.difficulty > 5)) {
    errors.push(`${where}: difficulty 1–5`);
  }
  for (const c of q.criteria ?? []) if (!/^[A-E]$/.test(c)) errors.push(`${where}: criteria are A–E`);

  if (q.mode === "puzzle") {
    if (!Array.isArray(q.steps) || q.steps.length < 3 || q.steps.length > 9) errors.push(`${where}: a puzzle has 3–9 steps`);
    if (new Set(q.steps ?? []).size !== (q.steps ?? []).length) errors.push(`${where}: puzzle steps must differ`);
    for (const step of q.steps ?? []) for (const problem of texErrors(step)) errors.push(`${where}: ${problem}`);
  } else {
    if (!Array.isArray(q.parts) || q.parts.length < 1 || q.parts.length > 6) errors.push(`${where}: 1–6 parts`);
    const labels = new Set<string>();
    for (const part of q.parts ?? []) {
      if (labels.has(part.label)) errors.push(`${where}: part label ${part.label} repeats`);
      labels.add(part.label);
      errors.push(...partErrors(part, where));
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
  const text = JSON.stringify(q);
  for (const [pattern, why] of BANNED) {
    const hit = pattern.exec(text);
    if (hit) errors.push(`${where}: banned wording "${hit[0]}" ${why}`);
  }
  return { errors, marks };
}

export type Validation = { errors: string[]; warnings: string[]; questions: number; marks: number };

export function validateImport(input: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const file = input as ImportFile;
  if (!file || typeof file !== "object") return { errors: ["Not a JSON object."], warnings, questions: 0, marks: 0 };
  if (file.format !== IMPORT_FORMAT) errors.push(`format must be "${IMPORT_FORMAT}"`);

  const p = file.product;
  if (!p || typeof p !== "object") return { errors: [...errors, "product is missing"], warnings, questions: 0, marks: 0 };
  if (!SLUG.test(p.slug ?? "")) errors.push("product.slug: lowercase words joined by hyphens");
  if (!(RESOURCE_KINDS as readonly string[]).includes(p.kind)) errors.push(`product.kind: one of ${RESOURCE_KINDS.join(", ")}`);
  if (!p.programme?.trim()) errors.push("product.programme is empty");
  if (!p.title?.trim() || p.title.length > 90) errors.push("product.title: 1–90 characters");
  if (!p.summary?.trim() || p.summary.length > 200) errors.push("product.summary: 1–200 characters");
  if (!p.description?.trim()) errors.push("product.description is empty");
  if (!Number.isInteger(p.priceInr) || p.priceInr < 1) errors.push("product.priceInr: whole rupees, above 0");
  if (typeof p.priceUsd !== "number" || p.priceUsd <= 0 || Math.round(p.priceUsd * 100) !== p.priceUsd * 100) {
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
  if ((p.kind === "toolkit" || p.kind === "planner" || p.kind === "pass") && questions.length > 0) {
    errors.push(`a ${p.kind} has no questions`);
  }

  const codes = new Set<string>();
  let marks = 0;
  for (const [i, q] of questions.entries()) {
    const where = q.code || `questions[${i}]`;
    if (codes.has(q.code)) errors.push(`${where}: duplicate code`);
    codes.add(q.code);
    const checked = questionErrors(q, where);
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

  const everything = JSON.stringify({ product: p, questions });
  for (const [pattern, why] of BANNED) {
    const hit = pattern.exec(everything);
    if (hit) errors.push(`Banned wording: "${hit[0]}" ${why}`);
  }

  return { errors, warnings, questions: questions.length, marks };
}
