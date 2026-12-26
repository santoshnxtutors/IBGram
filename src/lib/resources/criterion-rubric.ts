import type { SubjectProfile } from "./subjects";

/**
 * What an MYP criterion level looks like in a student's work, and what to do to reach the next band.
 * Our own plain summary, for students: the IB's descriptors are its own text and are never quoted here.
 * Pure (no database, no "server-only"): the hub and the exam room both read it.
 */

export const RUBRIC_BANDS = ["1–2", "3–4", "5–6", "7–8"] as const;
export type RubricBand = (typeof RUBRIC_BANDS)[number];
export type AnyBand = "0" | RubricBand;

export type CriterionRubric = {
  /** One line: what the criterion is about. */
  about: string;
  bands: Record<RubricBand, string>;
  /** The next step from each band; from 7–8, how to stay there. */
  next: Record<AnyBand, string>;
};

const MATHS: Record<string, CriterionRubric> = {
  A: {
    about: "Choosing the right maths and getting it right.",
    bands: {
      "1–2": "Starts short questions of a kind already practised. The right rule is there, with slips or gaps.",
      "3–4": "Gets most practised kinds of question right, including some with several steps.",
      "5–6": "Also gets harder questions right when they mix topics, with only a few slips.",
      "7–8": "Works out new kinds of question too, and is nearly always correct.",
    },
    next: {
      "0": "Open a topic you have been taught and start with the Easy questions. Write the rule down before you use it.",
      "1–2": "Learn the rule behind each Easy question, then do Medium ones without looking at your notes.",
      "3–4": "Move to Hard questions that mix two topics. Check each answer by putting it back into the question.",
      "5–6": "Try Extra hard questions from a topic you have not revised that day, so that you must choose the method yourself.",
      "7–8": "Stay sharp with Extra hard questions and a full timed paper every few weeks.",
    },
  },
  B: {
    about: "Finding a pattern, turning it into a rule, and showing why it works.",
    bands: {
      "1–2": "Follows the steps given and notices a simple pattern in the numbers.",
      "3–4": "Finds the pattern without much help and says what comes next.",
      "5–6": "Writes the pattern as a general rule and tries it on a new case.",
      "7–8": "Finds the rule in a harder investigation, tests it, and explains or proves why it always works.",
    },
    next: {
      "0": "Make a table of the first few cases and write one sentence about what changes each time.",
      "1–2": "Before reading on, say what the next two cases will be, then check them.",
      "3–4": "Write every pattern as a rule with a letter in it, such as 3n + 1, and test it on a case you have not used.",
      "5–6": "After testing a rule, add the reason: use algebra or the shape of the pattern to show that it works for every case.",
      "7–8": "Look for where a rule stops working, and practise writing short, complete proofs.",
    },
  },
  C: {
    about: "Working that somebody else can follow: words, symbols, graphs and layout.",
    bands: {
      "1–2": "Some words and symbols are right, but the steps are hard to follow.",
      "3–4": "The working can be followed. Most of the notation is right.",
      "5–6": "Steps are in a clear order with good notation, and words, tables, graphs and algebra are used where they help.",
      "7–8": "Working is complete and short, the symbols are right throughout, and the clearest way of showing it is chosen.",
    },
    next: {
      "0": "Write down every step, even in questions you can do in your head.",
      "1–2": "Put one step on each line and keep the equals signs under each other.",
      "3–4": "Label graphs and diagrams, give units, and finish with a sentence that answers the question.",
      "5–6": "Compare your working with the worked solution: remove what is not needed and add any missing reason.",
      "7–8": "Read your answer as if you had never seen the question. Every line should follow from the one before.",
    },
  },
  D: {
    about: "Using maths on a real situation and judging whether the answer makes sense.",
    bands: {
      "1–2": "Picks out some of the useful facts from the situation.",
      "3–4": "Chooses a method that can work, reaches an answer, and begins to say whether it is sensible.",
      "5–6": "Chooses a good method, gets a sound answer, and explains how accurate and how realistic it is.",
      "7–8": "Handles an unfamiliar situation from start to finish and gives clear reasons for the method, the accuracy and the conclusion.",
    },
    next: {
      "0": "Underline the numbers and the question in the text, then write down what you need to find.",
      "1–2": "Write your plan in one line before you calculate: what you know, what you need, which rule links them.",
      "3–4": "End every real-life answer with two sentences: is the size believable, and how far should it be rounded?",
      "5–6": "Say what your method assumes, and what would change if that were not true.",
      "7–8": "Compare two possible methods for the same situation and argue for the better one.",
    },
  },
};

const SCIENCE: Record<string, CriterionRubric> = {
  A: {
    about: "Knowing the science, explaining it and using it to solve problems.",
    bands: {
      "1–2": "Remembers some facts and uses them in short questions of a kind already practised.",
      "3–4": "Describes the science correctly and solves most practised kinds of problem.",
      "5–6": "Explains how and why, solves some new problems, and draws sensible conclusions from information.",
      "7–8": "Explains fully with the right terms, solves unfamiliar problems, and backs each judgement with evidence.",
    },
    next: {
      "0": "Learn the key words of one topic, then try its Easy questions.",
      "1–2": "Turn each fact into a full sentence that uses the scientific word.",
      "3–4": "Add \u201cbecause\u201d to every answer, so that a description becomes an explanation.",
      "5–6": "Practise Hard questions with data or a diagram, and name the evidence you used.",
      "7–8": "Keep going with Extra hard questions that join two topics.",
    },
  },
  B: {
    about: "Planning an investigation: the question, the prediction, the variables and the method.",
    bands: {
      "1–2": "Names something to test and gives part of a method.",
      "3–4": "Writes a question that can be tested, a prediction, and a method that could mostly be followed.",
      "5–6": "Gives a reason for the prediction, handles the variables properly, and plans enough data.",
      "7–8": "Uses science to justify the prediction, and writes a complete, safe method that another student could repeat exactly.",
    },
    next: {
      "0": "For any experiment, name the one thing you change and the one thing you measure.",
      "1–2": "Write the question as \u201cHow does \u2026 affect \u2026?\u201d and add a prediction.",
      "3–4": "List what must stay the same and how you will keep it the same. Plan at least five values and three repeats.",
      "5–6": "Explain the prediction with the science behind it, and give the amounts, the equipment and the safety steps.",
      "7–8": "Read the method as another student would. Could they repeat it without asking you anything?",
    },
  },
  C: {
    about: "Showing data clearly, reading what it says, and judging the investigation.",
    bands: {
      "1–2": "Records some data and says something true about it.",
      "3–4": "Puts data in a table or graph correctly and describes the pattern.",
      "5–6": "Processes data correctly, explains the pattern with science, and names a weakness and a way to improve.",
      "7–8": "Presents and processes data without errors, judges the prediction and the method against the evidence, and suggests realistic improvements.",
    },
    next: {
      "0": "Practise reading single values from tables and graphs, with their units.",
      "1–2": "Check every table and graph for headings, units and an even scale.",
      "3–4": "After describing a pattern, quote two values that show it and give the scientific reason.",
      "5–6": "For each weakness, say how it changed the results and exactly what you would do instead.",
      "7–8": "Decide how strongly the data supports the conclusion: look at the spread, odd values and the range tested.",
    },
  },
  D: {
    about: "How science is used in the world, and what follows from using it.",
    bands: {
      "1–2": "Names a use of science and says something about its effect.",
      "3–4": "Describes how science helps with a problem and gives one effect on people, money or the environment.",
      "5–6": "Explains how the science solves the problem, and discusses effects on more than one side.",
      "7–8": "Weighs benefits against drawbacks with evidence, reaches a justified view, and uses scientific language throughout.",
    },
    next: {
      "0": "Pick one everyday technology and write a sentence on the science that makes it work.",
      "1–2": "For each use of science, write who gains from it and who may lose.",
      "3–4": "Give one advantage and one disadvantage each time, and explain both with science.",
      "5–6": "Use figures or facts from the question to support each side, then finish with a clear decision.",
      "7–8": "Test your decision: what new evidence would change your mind?",
    },
  },
};

/** The rubric for one criterion (A–D) in this subject, or null for any other key. */
export function rubricFor(profile: Pick<SubjectProfile, "science">, key: string): CriterionRubric | null {
  const set = profile.science ? SCIENCE : MATHS;
  return Object.prototype.hasOwnProperty.call(set, key) ? set[key] : null;
}

/** The band after this one, or null at the top. */
export function nextBand(band: AnyBand): RubricBand | null {
  if (band === "0") return "1–2";
  return RUBRIC_BANDS[RUBRIC_BANDS.indexOf(band) + 1] ?? null;
}
