import { bankLevelOf, bankLevels, type BankLevel } from "./levels";
import { profileFor } from "./subjects";
import { ANGLES, DP_ANGLE_OBJECTIVE, DP_OBJECTIVES, DP_RUNGS, INTENTS, RUNGS, isDp, type PaperKey } from "./types";

/**
 * Everything a course page says differently for a DP course, in one place.
 * MYP keeps criteria A–D, four levels, Standard and Extended, the on-screen
 * eAssessment; DP has AO1–AO6, seven levels, SL and HL, three papers and
 * intents. Pure (no database, no "server-only"): the hub, the exam room and
 * the bank all read their words from here instead of branching inline.
 */

export type CourseLabels = {
  dp: boolean;
  /** The marking keys shown on the course: A–D or AO1–AO6, with their names. */
  objectives: { key: string; name: string }[];
  /** "criterion" | "assessment objective", and the plural. */
  objectiveWord: string;
  objectiveWords: string;
  /** "Criterion A" | "AO1": how one key is named in a sentence. */
  objectiveTitle: (key: string) => string;
  /** Is this tally key one of the course's objectives? */
  isObjective: (key: string) => boolean;
  /** The objective each mastery angle trains. */
  angleObjective: Record<string, string>;
  /** The ladder rung's name, by rung number. */
  rungName: (rung: number) => string;
  /** One line for the ladder: "from one criterion to a timed exam-style task". */
  ladderLine: string;
  /** Home's Mock exams card and the Mock exams tab's introduction. */
  mocksLine: string;
  mocksIntro: string;
  eliteIntro: string;
  levels: BankLevel[];
  levelOf: (difficulty: number | null | undefined) => string;
  /** The "All levels" chip's second line. */
  levelRange: string;
  /** DP only: the papers a holder may filter by (Paper 3 for HL) and the intents. */
  papers: PaperKey[];
  intents: { key: string; name: string }[];
  /** The tutor search's programme value. */
  tutorProgramme: "myp" | "dp";
  /** A mock or topic for both years. */
  allYears: string;
  tiers: { standard: string; extended: string; badge: string };
  /** "the May eAssessment" | "the May exams". */
  examWindow: string;
  /** Home's next step: the weakest objective, or the first rung. */
  weakestWhy: (key: string, name: string) => string;
  startWhy: string;
};

const has = (record: Record<string, string>, key: string) => Object.prototype.hasOwnProperty.call(record, key);

/** The words for a course: its programme ("MYP", "IB DP"), subject, and whether the holder has HL (the extended tier). */
export function labelsFor(programme: string | null | undefined, options: { subject?: string | null; hl?: boolean } = {}): CourseLabels {
  const hl = options.hl ?? true;
  if (isDp(programme)) {
    const papers: PaperKey[] = hl ? ["P1", "P2", "P3"] : ["P1", "P2"];
    return {
      dp: true,
      objectives: Object.entries(DP_OBJECTIVES).map(([key, name]) => ({ key, name })),
      objectiveWord: "assessment objective",
      objectiveWords: "assessment objectives",
      objectiveTitle: (key) => key,
      isObjective: (key) => has(DP_OBJECTIVES, key),
      angleObjective: { ...DP_ANGLE_OBJECTIVE },
      rungName: (rung) => DP_RUNGS.find((r) => r.rung === rung)?.name ?? "",
      ladderLine: "Five rungs per topic, from one assessment objective to a timed exam-style question.",
      mocksLine: hl ? "Timed Paper 1, 2 and 3 mocks with the tools each paper allows." : "Timed Paper 1 and Paper 2 mocks with the tools each paper allows.",
      mocksIntro:
        "A full-screen exam room for each paper: one clock, a question navigator, flags, the tools the paper allows (a graphing calculator, or none on AA Paper 1) and a review screen before you hand in. The clock runs on our server, so a refresh never resets it.",
      eliteIntro:
        "Level Up papers are harder than the real exam: more linked ideas, less guidance and unfamiliar settings, for students who want more than a 7. Sit them once the regular mocks feel comfortable.",
      levels: bankLevels(true, hl),
      levelOf: (difficulty) => bankLevelOf(true, difficulty),
      levelRange: hl ? "Tutorial to Final Boss" : "Tutorial to Main Character",
      papers,
      intents: INTENTS.map((i) => ({ key: i.key, name: i.name })),
      tutorProgramme: "dp",
      allYears: "DP 1–2",
      tiers: { standard: "SL", extended: "HL", badge: "HL" },
      examWindow: "the May exams",
      weakestWhy: (key, name) =>
        `Assessment objective ${key} (${name}) is your weakest so far. Ladder questions train every assessment objective step by step.`,
      startWhy: "Start the ladder: five rungs from one assessment objective to a full exam-style question.",
    };
  }
  const criteria = profileFor(options.subject).criteria;
  return {
    dp: false,
    objectives: Object.entries(criteria)
      .filter(([key]) => /^[A-D]$/.test(key))
      .map(([key, name]) => ({ key, name })),
    objectiveWord: "criterion",
    objectiveWords: "criteria",
    objectiveTitle: (key) => `Criterion ${key}`,
    isObjective: (key) => /^[A-D]$/.test(key),
    angleObjective: Object.fromEntries(ANGLES.map((a) => [a.key, a.criterion])),
    rungName: (rung) => RUNGS.find((r) => r.rung === rung)?.name ?? "",
    ladderLine: "Five rungs per topic, from one criterion to a timed exam-style task.",
    mocksLine: "Full papers in an exam room like the on-screen eAssessment.",
    mocksIntro:
      "A full-screen exam room built like the on-screen eAssessment: one clock, a question navigator, flags, the on-screen calculator and a review screen before you hand in. The clock runs on our server, so a refresh never resets it.",
    eliteIntro:
      "Five hard papers, each built around a different skill a top student still lacks: linking ideas, deep investigation, real-world modelling, rigorous reasoning and unfamiliar problems. Sit them once the regular mocks feel comfortable.",
    levels: bankLevels(false, hl),
    levelOf: (difficulty) => bankLevelOf(false, difficulty),
    levelRange: "Easy to extra hard",
    papers: [],
    intents: [],
    tutorProgramme: "myp",
    allYears: "MYP 4–5",
    tiers: { standard: "Standard", extended: "Extended", badge: "EXT" },
    examWindow: "the May eAssessment",
    weakestWhy: (key, name) => `Criterion ${key} (${name}) is your weakest so far. Ladder questions train all four criteria step by step.`,
    startWhy: "Start the ladder: five rungs from one criterion to a full exam-style task.",
  };
}

/* ── DP exam papers ────────────────────────────────────────────────── */

/** The two DP maths courses: Analysis and Approaches, Applications and Interpretation. */
export type DpCourse = "AA" | "AI";

/** AA or AI, from the product's code ("AA", "AI SL"), else its slug or title; null when it is neither. */
export function dpCourseOf(product: { code?: string | null; slug?: string | null; title?: string | null } | null | undefined): DpCourse | null {
  if (!product) return null;
  const code = (product.code ?? "").toUpperCase();
  if (/\bAI\b/.test(code)) return "AI";
  if (/\bAA\b/.test(code)) return "AA";
  const slug = product.slug ?? "";
  if (/(?:^|-)ai(?:-|$)/.test(slug)) return "AI";
  if (/(?:^|-)aa(?:-|$)/.test(slug)) return "AA";
  const title = product.title ?? "";
  if (/applications and interpretation|\bAI\b/i.test(title)) return "AI";
  if (/analysis and approaches|\bAA\b/i.test(title)) return "AA";
  return null;
}

/** The paper a DP mock is, from its key: "hl-mock-1-p3" is P3. */
export function paperOfMock(key: string | null | undefined): PaperKey | null {
  const m = /-p([123])$/i.exec(key ?? "");
  return m ? (`P${m[1]}` as PaperKey) : null;
}

export type PaperRules = {
  paper: PaperKey;
  /** "Paper 1". */
  name: string;
  /** Graphing calculator allowed (every DP maths paper but AA Paper 1). */
  calculator: boolean;
  /** Section A short questions, then Section B long ones (Papers 1 and 2). */
  sections: boolean;
  /** One line on how the paper is built. */
  about: string;
};

/** How one DP maths paper is sat. An unknown course is treated as AA, so Paper 1 never gets a calculator by mistake. */
export function paperRules(course: DpCourse | null, paper: PaperKey): PaperRules {
  const name = `Paper ${paper.slice(1)}`;
  const calculator = !(paper === "P1" && course !== "AI");
  if (paper === "P3") {
    return {
      paper,
      name,
      calculator,
      sections: false,
      about: "Paper 3 is HL only: two extended problem-solving questions, 55 marks in 1 hour. Each one builds from familiar steps to an unfamiliar result.",
    };
  }
  return {
    paper,
    name,
    calculator,
    sections: true,
    about: `${name} has two sections: Section A is short questions, Section B is long questions. Answer every question in both sections.`,
  };
}

/** One line for the Paper 3 studio. */
export const PAPER3_LINE = "Paper 3 is HL only: 1 hour, 55 marks, two extended problem-solving questions that start from familiar steps and end somewhere new.";

/** Section A or B, from a DP paper question's section ("Section A", "section-b"); null when it names neither. */
export function sectionOf(section: string | null | undefined): "A" | "B" | null {
  const m = /section[\s-]*([ab])\b/i.exec(section ?? "");
  return m ? (m[1].toUpperCase() as "A" | "B") : null;
}

/** The exam room's start page for a DP paper, one line per bullet. */
export function dpExamIntro(rules: PaperRules, minutes: number): string[] {
  return [
    `You have ${minutes} minutes. The clock starts when you press Begin and does not stop, even if you close the page.`,
    rules.about,
    rules.calculator
      ? "A graphing calculator is allowed on this paper: use the on-screen graph tool and calculator."
      : "This is a no-calculator paper: there is no calculator and no graph tool. Show every step of your working.",
    "The formula booklet for your course is open to you, as in the real exam: press Formulae or Alt+B.",
    "Type every answer and all your working on screen. The keys under each box give fractions, powers and roots.",
    "Give exact answers or answers correct to three significant figures unless a question says otherwise. A correct answer with no working may not earn full marks. Flag any question to come back to it.",
    "Your work saves itself every few seconds. When time runs out, what you have saved is marked, and your results come back by assessment objective.",
  ];
}
