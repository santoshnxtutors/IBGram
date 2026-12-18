import { MYP_CRITERIA } from "./types";

/**
 * What changes between MYP subjects in a suite: the names of criteria A–D,
 * the three tasks of the on-screen exam and how a question falls into one,
 * the tutor search the "Ask a tutor" link opens, and the answer keys a
 * student reaches for first. Everything else (banks, ladder, mastery, mocks)
 * is the same machine for every subject.
 */

export type ExamTask = 1 | 2 | 3;
export type TaskInfo = { name: string; criteria: string };

export type SubjectProfile = {
  subject: string;
  /** The tutor search's subject value. */
  tutorSubject: string;
  criteria: Record<string, string>;
  tasks: Record<ExamTask, TaskInfo>;
  /** Which task a question belongs to when its paper does not say: from its criteria. */
  taskFromCriteria: (criteria: Set<string | null>) => ExamTask;
  science: boolean;
  /** The maths keys' extra set to open first, if any. */
  keysTab: "Chemistry" | "Science" | null;
  /** One line for the exam room's start page about how marks are earned. */
  examTip: string;
};

const MATHS: SubjectProfile = {
  subject: "Mathematics",
  tutorSubject: "mathematics",
  criteria: MYP_CRITERIA,
  tasks: {
    1: { name: "Knowing and understanding", criteria: "A and C" },
    2: { name: "Investigating patterns", criteria: "B and C" },
    3: { name: "Applying mathematics in real-life contexts", criteria: "C and D" },
  },
  // Criterion C is marked in every task, so it never decides one.
  taskFromCriteria: (c) => (c.has("B") ? 2 : c.has("D") ? 3 : 1),
  science: false,
  keysTab: null,
  examTip: "Communicating (criterion C) is marked in every task, so show your method and use correct notation.",
};

const SCIENCE_CRITERIA: Record<string, string> = {
  A: "Knowing and understanding",
  B: "Inquiring and designing",
  C: "Processing and evaluating",
  D: "Reflecting on the impacts of science",
};

const science = (subject: string, keysTab: SubjectProfile["keysTab"]): SubjectProfile => ({
  subject,
  tutorSubject: subject.toLowerCase(),
  criteria: SCIENCE_CRITERIA,
  tasks: {
    1: { name: "Knowing and understanding", criteria: "A" },
    2: { name: "Investigation", criteria: "B and C" },
    3: { name: "Applying science", criteria: "D" },
  },
  // Science papers name their task in each question's section; without one, B or C is the investigation.
  taskFromCriteria: (c) => (c.has("D") ? 3 : c.has("B") || (c.has("C") && !c.has("A")) ? 2 : 1),
  science: true,
  keysTab,
  examTip: "Use scientific terms, give units, and show every step of a calculation. The investigation task carries the most marks.",
});

const PROFILES: Record<string, SubjectProfile> = {
  Mathematics: MATHS,
  Biology: science("Biology", "Science"),
  Chemistry: science("Chemistry", "Chemistry"),
  Physics: science("Physics", "Science"),
  "Integrated sciences": science("Integrated sciences", "Science"),
};

/** The profile for a product's subject; maths when there is none (the first suites were maths). */
export function profileFor(subject: string | null | undefined): SubjectProfile {
  return (subject && PROFILES[subject]) || MATHS;
}

/** A paper question's task: its section ("Task 2", "task-2") when it names one, else from its criteria. */
export function taskOf(question: { section?: string | null; parts: { criterion: string | null }[] }, profile: SubjectProfile = MATHS): ExamTask {
  const named = /task[\s-]*([123])/i.exec(question.section ?? "");
  if (named) return Number(named[1]) as ExamTask;
  return profile.taskFromCriteria(new Set(question.parts.map((p) => p.criterion)));
}
