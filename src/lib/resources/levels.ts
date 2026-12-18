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

/**
 * DP levels. A DP question carries difficulty 1–7 and the level is that number;
 * level 7 is HL only (the validator refuses it on an SL topic). The bands are
 * the IB 1–7 grade a student is working at when the level feels comfortable.
 */
export interface DpLevel {
  level: number;
  name: string;
  band: string;
  about: string;
  hlOnly?: boolean;
}

export const DP_LEVELS: readonly DpLevel[] = [
  { level: 1, name: "Tutorial", band: "Grades 1–3", about: "One idea, one step. Learn the move before you use it." },
  { level: 2, name: "Unlocked", band: "Grade 4", about: "Standard exam questions on a single topic." },
  { level: 3, name: "Locked In", band: "Grade 5", about: "Two or three linked steps; the usual Section A question." },
  { level: 4, name: "Cooking", band: "Grade 6", about: "Section B style: parts that build on each other, some context." },
  { level: 5, name: "Built Different", band: "Grade 7", about: "Unfamiliar settings and the last parts of long questions." },
  { level: 6, name: "Main Character", band: "Top 7", about: "The hardest exam parts: several topics at once, little guidance." },
  {
    level: 7,
    name: "Final Boss",
    band: "Beyond 7",
    about: "HL only. Multi-concept problems past exam level, for students who want more than the top grade.",
    hlOnly: true,
  },
] as const;

/** The DP level for a stored difficulty, clamped to 1–7. */
export function dpLevelOf(difficulty: number | null | undefined): DpLevel {
  const d = Math.min(7, Math.max(1, Math.round(difficulty ?? 3)));
  return DP_LEVELS[d - 1];
}

/**
 * One shape for the bank's level filter and chips, whichever programme: MYP's
 * four levels keyed "easy"…"extra", DP's seven keyed "1"…"7". `top` is the
 * premium level drawn in gold (Extra hard, Final Boss); `tone` picks the chip
 * colour. Final Boss is listed only for an HL holder.
 */
export type BankLevel = {
  key: string;
  name: string;
  band: string;
  about: string;
  top: boolean;
  tone: "easy" | "medium" | "hard" | "extra";
};

export function bankLevels(dp: boolean, hl: boolean): BankLevel[] {
  if (!dp) return LEVELS.map((l) => ({ key: l.key, name: l.name, band: l.band, about: l.about, top: l.key === "extra", tone: l.key }));
  return DP_LEVELS.filter((l) => hl || !l.hlOnly).map((l) => ({
    key: String(l.level),
    name: l.name,
    band: l.band,
    about: l.about,
    top: !!l.hlOnly,
    tone: l.level <= 2 ? "easy" : l.level <= 4 ? "medium" : l.level <= 6 ? "hard" : "extra",
  }));
}

/** The bank level key for a stored difficulty: levelOf for MYP, "1"…"7" for DP. */
export function bankLevelOf(dp: boolean, difficulty: number | null | undefined): string {
  return dp ? String(dpLevelOf(difficulty).level) : levelOf(difficulty);
}
