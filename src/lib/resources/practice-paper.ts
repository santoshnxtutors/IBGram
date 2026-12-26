import type { PaperKey } from "./types";

/**
 * Practice papers a student makes: one MYP criterion, or one DP paper, 30 or 60 minutes, on the
 * whole course or one topic area. Sat in the mock exam room, built from the question bank.
 *
 * The choice is written in the paper's key, which stands where a mock's key does:
 * "practice-60-d" (MYP Criterion D), "practice-30-in-calculus-p1" (DP Paper 1, calculus). The DP
 * paper comes last, so paperOfMock() reads it as it reads a mock's key. The questions themselves
 * are chosen when the student presses Begin and kept on the sitting.
 *
 * Pure: no database, no clock.
 */

export const PRACTICE_MINUTES = [30, 60] as const;
export type PracticeMinutes = (typeof PRACTICE_MINUTES)[number];

export type PracticeChoice = {
  minutes: PracticeMinutes;
  /** A topic area's slug ("calculus"); null: the whole course. */
  area: string | null;
  /** MYP. */
  criterion: "A" | "B" | "C" | "D" | null;
  /** DP. */
  paper: PaperKey | null;
};

const KEY = /^practice-(30|60)(?:-in-([a-z0-9]+(?:-[a-z0-9]+)*))?-(a|b|c|d|p1|p2|p3)$/;

export function practiceKey(choice: { minutes: PracticeMinutes; area?: string | null; focus: string }): string {
  return `practice-${choice.minutes}${choice.area ? `-in-${choice.area}` : ""}-${choice.focus.toLowerCase()}`;
}

export function practiceOf(key: string | null | undefined): PracticeChoice | null {
  const m = KEY.exec(key ?? "");
  if (!m) return null;
  const focus = m[3].toUpperCase();
  const paper = focus.length === 2 ? (focus as PaperKey) : null;
  return {
    minutes: Number(m[1]) as PracticeMinutes,
    area: m[2] ?? null,
    criterion: paper ? null : (focus as "A" | "B" | "C" | "D"),
    paper,
  };
}

export function practiceTitle(choice: PracticeChoice, area: string | null): string {
  const focus = choice.paper ? `Paper ${choice.paper.slice(1)}` : `Criterion ${choice.criterion}`;
  return `${focus} practice${area ? `: ${area}` : ""}`;
}

/** Marks for the time, at exam pace: MYP and DP Papers 1 and 2 about 1.1–1.2 minutes a mark; Paper 3 is two questions in an hour. */
export function practiceMarks(choice: Pick<PracticeChoice, "minutes" | "paper">): number {
  if (choice.paper) return choice.minutes === 60 ? 55 : 27;
  return choice.minutes === 60 ? 50 : 25;
}

export type PracticeCandidate = {
  id: string;
  /** Topic path, "calculus/sl-5-3-…". */
  topic: string | null;
  difficulty: number;
  paper: string | null;
  marks: number;
  /** Marks by criterion or objective. */
  by: Record<string, number>;
  tried: boolean;
};

/** Paper 3 questions are long: anything shorter is a warm-up, not a Paper 3 question. */
const P3_MIN_MARKS = 22;
/** AA: Section A up to 9 marks, Section B 12 or more, as in the mocks. A 10–11 mark question fits neither cleanly. */
const SHORT_MAX = 9;
const LONG_MIN = 12;
/** A total this far under or over the aim still counts as the full paper. */
const SLACK = 2;

export function fitsChoice(q: PracticeCandidate, choice: PracticeChoice): boolean {
  if (q.marks <= 0) return false;
  if (choice.area && q.topic?.split("/")[0] !== choice.area) return false;
  if (choice.paper) return q.paper === choice.paper && (choice.paper !== "P3" || q.marks >= P3_MIN_MARKS);
  return (q.by[choice.criterion ?? ""] ?? 0) * 2 >= q.marks;
}

/** Pick questions up to `aim` marks: new ones first, topics spread, levels mixed, a little chance so two papers differ. */
function fill(pool: PracticeCandidate[], aim: number, seen: { topic: Map<string, number>; level: Map<number, number> }, random: () => number): PracticeCandidate[] {
  const left = pool.map((q) => ({ q, luck: random() }));
  const out: PracticeCandidate[] = [];
  let need = aim;
  while (need > SLACK) {
    let best = -1;
    let bestCost = Infinity;
    left.forEach(({ q, luck }, i) => {
      if (q.marks > need + SLACK) return;
      const cost = (q.tried ? 6 : 0) + 3 * (seen.topic.get(q.topic ?? "") ?? 0) + (seen.level.get(q.difficulty) ?? 0) + luck;
      if (cost < bestCost) [best, bestCost] = [i, cost];
    });
    if (best < 0) break;
    const [{ q }] = left.splice(best, 1);
    out.push(q);
    need -= q.marks;
    seen.topic.set(q.topic ?? "", (seen.topic.get(q.topic ?? "") ?? 0) + 1);
    seen.level.set(q.difficulty, (seen.level.get(q.difficulty) ?? 0) + 1);
  }
  return out;
}

const easierFirst = (a: PracticeCandidate, b: PracticeCandidate) => a.difficulty - b.difficulty || a.marks - b.marks;

/**
 * The questions of one practice paper, in order, or null when the choice has too few questions for
 * even half a paper. `sections` (AA Papers 1 and 2): Section A short questions, then Section B long
 * ones, about half the marks each. A thin area gives a shorter paper with a shorter clock.
 */
export function buildPractice(
  candidates: readonly PracticeCandidate[],
  choice: PracticeChoice,
  options: { sections?: boolean; random?: () => number } = {},
): { ids: string[]; marks: number; minutes: number } | null {
  const random = options.random ?? Math.random;
  const pool = candidates.filter((q) => fitsChoice(q, choice));
  const aim = practiceMarks(choice);
  const seen = { topic: new Map<string, number>(), level: new Map<number, number>() };
  let picked: PracticeCandidate[];
  if (options.sections && choice.paper !== "P3") {
    // Long questions first: they are the lumpy part, and Section A fills what is left.
    const long = fill(pool.filter((q) => q.marks >= LONG_MIN), Math.round(aim / 2), seen, random).sort(easierFirst);
    const short = fill(pool.filter((q) => q.marks <= SHORT_MAX), aim - long.reduce((n, q) => n + q.marks, 0), seen, random).sort(easierFirst);
    picked = [...short, ...long];
  } else {
    picked = fill(pool, aim, seen, random).sort(easierFirst);
  }
  const marks = picked.reduce((n, q) => n + q.marks, 0);
  if (marks * 2 < aim) return null;
  const minutes = marks >= aim - 2 * SLACK ? choice.minutes : Math.min(choice.minutes, Math.ceil(((marks / aim) * choice.minutes) / 5) * 5);
  return { ids: picked.map((q) => q.id), marks, minutes };
}
