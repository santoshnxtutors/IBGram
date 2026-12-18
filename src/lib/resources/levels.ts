/**
 * The four levels a student filters the bank by. Every question already
 * carries a difficulty from 1 to 5; the level is read from it, so no data
 * changes. The grade bands follow the IB 1–7 scale used for MYP results.
 */
export type LevelKey = "easy" | "medium" | "hard" | "extra";

export interface Level {
  key: LevelKey;
  name: string;
  /** The grade a student is working at when these feel comfortable. */
  band: string;
  about: string;
}

export const LEVELS: readonly Level[] = [
  { key: "easy", name: "Easy", band: "Grade 4", about: "IB standard, one idea at a time. Secure these first." },
  { key: "medium", name: "Medium", band: "Grades 5–6", about: "Exam-style questions with a few linked steps." },
  { key: "hard", name: "Hard", band: "Grade 7", about: "Unfamiliar contexts and longer reasoning, as in the hardest exam tasks." },
  {
    key: "extra",
    name: "Extra hard",
    band: "Beyond 7",
    about: "Premium stretch: several concepts in one problem, written at tutor level for students aiming above a 7.",
  },
] as const;

/** Difficulty 1–2 is easy, 3 medium, 4 hard, 5 extra hard. */
export function levelOf(difficulty: number | null | undefined): LevelKey {
  const d = difficulty ?? 2;
  return d >= 5 ? "extra" : d === 4 ? "hard" : d === 3 ? "medium" : "easy";
}

export function levelInfo(key: LevelKey): Level {
  return LEVELS.find((l) => l.key === key) ?? LEVELS[0];
}
