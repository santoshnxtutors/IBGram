import type { SectionIndex } from "./concept-map";

/**
 * Do our questions and our notes still meet?
 *
 * A note finds its questions by topic and `pattern` when it is read, so a new question with the right tag joins by
 * itself. This finds the ones that cannot: no tag, no part that teaches the tag, or no note for the topic. What to
 * write next is ordered by value: questions waiting for each part that has to be written.
 */
export type SyncQuestion = { code: string; topic: string; pattern: string | null; text: string };
export type SyncRoom = { topic: string; index: SectionIndex[] };
export type SyncNext = { topic: string; pattern: string | null; waiting: number; parts: number; value: number };
export type SyncReport = { total: number; linked: number; untagged: { code: string; topic: string; suggest: string | null }[]; next: SyncNext[] };

/** A whole note with its exam types is about this many parts to write; a missing type in a note is one. */
const PARTS_IN_A_NOTE = 35;

/** The first rule that fits names the type. Only a suggestion: a person confirms the tag. Order matters. */
const RULES: [RegExp, { m?: string; d?: string }][] = [
  [/\bshow that\b/i, { m: "m-show-that", d: "d-show-that" }],
  [/\bprove\b/i, { m: "m-proof", d: "d-proof" }],
  [/\b(mistake|error|what is wrong|correct (?:the|his|her|their) (?:working|statement))\b/i, { m: "m-error-fix", d: "d-error-spot" }],
  [/\b(conjecture|claims?|always true|counterexample)\b/i, { m: "m-conjecture-test" }],
  [/\b(general rule|describe the pattern|nth term)\b/i, { m: "m-pattern-table" }],
  [/\b(comment on|suitable|reasonable|limitation)\b/i, { m: "m-model-evaluate", d: "d-interpret-result" }],
  [/\b(which (?:type of )?(?:model|function) (?:fits|is best))\b/i, { m: "m-model-choose", d: "d-model-context" }],
  [/\b(maximum|minimum|greatest|least|cheapest|optimal)\b/i, { m: "m-optimise" }],
  [/\bhence\b/i, { m: "m-multi-step", d: "d-hence-chain" }],
  [/\b(explain why|justify|give a reason)\b/i, { m: "m-solve-justify", d: "d-interpret-result" }],
];

export function suggestPattern(text: string, course: "m" | "d"): string | null {
  for (const [rule, id] of RULES) if (id[course] && rule.test(text)) return id[course]!;
  return null;
}

export function syncReport(questions: SyncQuestion[], rooms: SyncRoom[], course: "m" | "d"): SyncReport {
  const taught = new Map(rooms.map((r) => [r.topic, new Set(r.index.flatMap((s) => s.pattern ?? []))]));
  const untagged: SyncReport["untagged"] = [];
  const waiting = new Map<string, SyncNext>();
  let linked = 0;
  for (const q of questions) {
    const types = taught.get(q.topic);
    if (!q.pattern) untagged.push({ code: q.code, topic: q.topic, suggest: suggestPattern(q.text, course) });
    if (q.pattern && types?.has(q.pattern)) {
      linked += 1;
      continue;
    }
    if (types && !q.pattern) continue;
    const pattern = types ? q.pattern : null;
    const key = `${q.topic}|${pattern}`;
    const row = waiting.get(key) ?? { topic: q.topic, pattern, waiting: 0, parts: types ? 1 : PARTS_IN_A_NOTE, value: 0 };
    row.waiting += 1;
    row.value = Math.round((10 * row.waiting) / row.parts) / 10;
    waiting.set(key, row);
  }
  return { total: questions.length, linked, untagged, next: [...waiting.values()].sort((a, b) => b.value - a.value || a.topic.localeCompare(b.topic)) };
}
