import type { Part, Question, QuestionMode } from "./types";

/**
 * The admin question editor's form, as text, and the question it describes.
 * Pure: the editor shows it, the server re-parses it, the tests pin it.
 * Parts and puzzle steps are edited as JSON, the same shape the import file
 * uses, so a question copied out of an import file pastes straight in.
 */

export type QuestionDraft = {
  stem: string;
  parts: string;
  steps: string;
  section: string;
  rung: string;
  angle: string;
  skill: string;
  criteria: string;
  difficulty: string;
  calculator: boolean;
  position: string;
};

export const CONTENT_FIELDS = ["stem", "parts", "steps", "section", "rung", "angle", "skill", "criteria", "difficulty", "calculator", "position"] as const;

export function draftOf(q: Question): QuestionDraft {
  return {
    stem: q.stem,
    parts: JSON.stringify(q.parts, null, 2),
    steps: q.steps ? JSON.stringify(q.steps, null, 2) : "",
    section: q.section ?? "",
    rung: q.rung === null ? "" : String(q.rung),
    angle: q.angle ?? "",
    skill: q.skill ?? "",
    criteria: q.criteria.join(", "),
    difficulty: String(q.difficulty),
    calculator: q.calculator,
    position: String(q.position),
  };
}

const text = (value: string) => (value.trim() === "" ? null : value.trim());

function whole(value: string, field: string): number | null | Error {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : new Error(`${field} must be a whole number.`);
}

export function parseDraft(base: { id: string; code: string; mode: string }, draft: QuestionDraft): { question: Question } | { error: string } {
  let parts: unknown;
  try {
    parts = JSON.parse(draft.parts || "[]");
  } catch {
    return { error: "Parts is not valid JSON. Check for a missing comma or quote." };
  }
  if (!Array.isArray(parts)) return { error: "Parts must be a JSON list: [ { \"label\": \"a\", … } ]." };

  let steps: unknown = null;
  if (draft.steps.trim() !== "") {
    try {
      steps = JSON.parse(draft.steps);
    } catch {
      return { error: "Steps is not valid JSON." };
    }
    if (!Array.isArray(steps) || steps.some((step) => typeof step !== "string")) return { error: "Steps must be a JSON list of strings." };
  }

  const rung = whole(draft.rung, "Rung");
  const difficulty = whole(draft.difficulty, "Difficulty");
  const position = whole(draft.position, "Position");
  for (const value of [rung, difficulty, position]) if (value instanceof Error) return { error: value.message };

  return {
    question: {
      id: base.id,
      code: base.code,
      mode: base.mode as QuestionMode,
      stem: draft.stem,
      parts: parts as Part[],
      steps: steps as string[] | null,
      section: text(draft.section),
      rung: rung as number | null,
      angle: text(draft.angle),
      skill: text(draft.skill),
      criteria: draft.criteria
        .split(/[\s,]+/)
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean),
      difficulty: (difficulty as number | null) ?? 2,
      calculator: draft.calculator,
      position: (position as number | null) ?? 0,
    },
  };
}
